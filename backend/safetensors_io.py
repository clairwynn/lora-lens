"""safetensors 头部安全读取与流式无损写回。

严格遵循官方 safetensors 规范：
- 前 8 字节为 uint64 小端 header 长度 N；
- 随后 N 字节为 UTF-8 JSON 文本（用空格 0x20 填充使 N 为 8 的倍数）；
- JSON 中 __metadata__ 为 dict[str, str]，所有值必须是字符串；
- 张量 data_offsets 相对于权重区起点（即 8 + N），权重区内容逐字节保持不变。
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import struct
import tempfile
import threading
import time
from collections import OrderedDict
from pathlib import Path
from typing import Any, Callable

from .config import get_cache_dir

MAX_HEADER_SIZE = 128 * 1024 * 1024  # 128MB 上限保护，防止损坏文件声明超大头部
CHUNK_SIZE = 8 * 1024 * 1024         # 8MB 流式分块

_HASH_CACHE_LOCK = threading.RLock()
_HEADER_LOCK = threading.RLock()
_HEADER_CACHE: OrderedDict[tuple[str, int, int], dict[str, Any]] = OrderedDict()
_HEADER_CACHE_MAX = 64


def invalidate_header_cache(path: str | None = None) -> None:
    with _HEADER_LOCK:
        if not path:
            _HEADER_CACHE.clear()
            return
        target = os.path.normcase(os.path.abspath(path))
        for k in [k for k in _HEADER_CACHE.keys() if k[0] == target]:
            _HEADER_CACHE.pop(k, None)


def _hash_cache_file() -> Path:
    return get_cache_dir() / "hash_cache.json"


def _load_hash_cache() -> dict[str, Any]:
    p = _hash_cache_file()
    if not p.exists():
        return {}
    try:
        with open(p, "r", encoding="utf-8") as f:
            data = json.load(f)
            return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _save_hash_cache(cache: dict[str, Any]) -> None:
    p = _hash_cache_file()
    # 控制缓存条数上限，避免无限膨胀
    if len(cache) > 20000:
        items = list(cache.items())[-15000:]
        cache = dict(items)
    tmp = str(p) + f".{os.getpid()}.tmp"
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(cache, f, ensure_ascii=False)
        os.replace(tmp, str(p))
    finally:
        if os.path.exists(tmp):
            try:
                os.remove(tmp)
            except OSError:
                pass


def invalidate_hash_cache(path: str) -> None:
    with _HASH_CACHE_LOCK:
        cache = _load_hash_cache()
        key = os.path.normcase(os.path.abspath(path))
        if key in cache:
            del cache[key]
            _save_hash_cache(cache)


def get_cached_hashes(path: str) -> dict[str, Any] | None:
    st = os.stat(path)
    key = os.path.normcase(os.path.abspath(path))
    upgraded = False
    with _HASH_CACHE_LOCK:
        full_cache = _load_hash_cache()
        entry = full_cache.get(key)
        if not (isinstance(entry, dict) and entry.get("size") == st.st_size and entry.get("mtime_ns") == st.st_mtime_ns):
            return None
        sha = str(entry.get("sha256", "") or "").lower()
        autov3 = str(entry.get("autov3", "") or "").lower()
        # 旧版缓存存的是完整 64 位权重区 SHA-256；CivitAI 官方 AutoV3 正是它的前 12 位，
        # 因此直接从缓存截取前 12 位即可无损升级，无需重新读取数 GB 文件。
        if len(autov3) > 12:
            autov3 = autov3[:12]
            full_cache[key]["autov3"] = autov3
            upgraded = True
        if upgraded:
            _save_hash_cache(full_cache)
        return {
            "sha256": sha,
            "autov3": autov3,
            "autov2": sha[:10] if len(sha) >= 10 else "",
            "from_cache": True,
        }


def compute_hashes(path: str, force: bool = False, progress_cb: Callable[[int], None] | None = None) -> dict[str, Any]:
    """单趟流式同时计算完整 SHA-256 与 CivitAI 标准 AutoV3 / AutoV2。

    AutoV3 = 跳过 JSON 头的张量数据区 SHA-256 的前 12 位十六进制字符（与 CivitAI 官方完全一致，
    修改元数据不会改变 AutoV3）；AutoV2 = 完整文件 SHA-256 的前 10 位。
    结果按 (路径, 大小, mtime_ns) 缓存在本地磁盘。
    """
    st = os.stat(path)
    key = os.path.normcase(os.path.abspath(path))
    if not force:
        cached = get_cached_hashes(path)
        if cached:
            if progress_cb:
                progress_cb(100)
            return cached

    with open(path, "rb") as f:
        len_bytes = f.read(8)
        if len(len_bytes) != 8:
            raise ValueError("文件太小，不是有效的 safetensors 文件")
        (header_len,) = struct.unpack("<Q", len_bytes)
        weights_start = 8 + header_len
        if weights_start > st.st_size:
            raise ValueError("文件头声明长度超出文件实际大小")

        h_full = hashlib.sha256()
        h_weights = hashlib.sha256()
        h_full.update(len_bytes)

        total = st.st_size
        read_pos = 0
        f.seek(0)
        last_report = -1
        while True:
            chunk = f.read(CHUNK_SIZE)
            if not chunk:
                break
            chunk_start = read_pos
            chunk_end = read_pos + len(chunk)
            h_full.update(chunk)
            if chunk_end > weights_start:
                sub = chunk[max(0, weights_start - chunk_start):]
                if sub:
                    h_weights.update(sub)
            read_pos = chunk_end
            if progress_cb and total > 0:
                pct = min(99, int(read_pos * 100 / total))
                if pct != last_report:
                    last_report = pct
                    progress_cb(pct)

    full_hex = h_full.hexdigest()
    w_hex = h_weights.hexdigest() if header_len < st.st_size else full_hex
    result = {
        "sha256": full_hex,
        "autov3": w_hex[:12],
        "autov2": full_hex[:10],
        "from_cache": False,
    }
    if progress_cb:
        progress_cb(100)

    with _HASH_CACHE_LOCK:
        cache = _load_hash_cache()
        cache[key] = {
            "size": st.st_size,
            "mtime_ns": st.st_mtime_ns,
            "sha256": result["sha256"],
            "autov3": result["autov3"],
            "ts": time.time(),
        }
        _save_hash_cache(cache)
    return result


def read_header(path: str) -> dict[str, Any]:
    """只读文件头，毫秒级返回，不加载权重数据（内置按大小+mtime 键控的 LRU 缓存）。"""
    abs_path = os.path.abspath(path)
    norm_key = os.path.normcase(abs_path)
    try:
        st = os.stat(abs_path)
    except OSError as e:
        raise ValueError(f"无法读取文件属性：{e}") from e
    ck = (norm_key, st.st_size, st.st_mtime_ns)
    with _HEADER_LOCK:
        hit = _HEADER_CACHE.get(ck)
        if hit is not None:
            _HEADER_CACHE.move_to_end(ck)
            return dict(hit)

    file_size = st.st_size
    if file_size < 10:
        raise ValueError("文件过小，不是有效的 safetensors 文件")

    with open(path, "rb") as f:
        raw_len = f.read(8)
        if len(raw_len) != 8:
            raise ValueError("无法读取文件头长度")
        (header_len,) = struct.unpack("<Q", raw_len)
        if header_len == 0 or header_len > MAX_HEADER_SIZE or (8 + header_len) > file_size:
            raise ValueError(f"非法的 safetensors 头部长度: {header_len}")
        header_bytes = f.read(header_len)

    try:
        header = json.loads(header_bytes.decode("utf-8"))
    except UnicodeDecodeError as e:
        raise ValueError(f"头部不是有效的 UTF-8 编码: {e}") from e
    except json.JSONDecodeError as e:
        raise ValueError(f"头部 JSON 解析失败: {e}") from e

    if not isinstance(header, dict):
        raise ValueError("头部 JSON 不是对象结构")

    raw_meta = header.get("__metadata__")
    if raw_meta is None or not isinstance(raw_meta, dict):
        raw_meta = {}

    # 为展示层生成解析后的友好预览（不改变 raw_meta 中的字符串原值）
    parsed_meta: dict[str, Any] = {}
    for k, v in raw_meta.items():
        if isinstance(v, str):
            s = v.strip()
            if s and s[0] in "{[\"" or s in ("true", "false", "null"):
                try:
                    parsed_meta[k] = json.loads(v)
                    continue
                except Exception:
                    pass
            parsed_meta[k] = v
        else:
            parsed_meta[k] = v

    tensor_entries = {k: v for k, v in header.items() if k != "__metadata__"}
    non_str_meta_values = sum(1 for v in raw_meta.values() if not isinstance(v, str))

    result = {
        "file_size": file_size,
        "header_len": header_len,
        "header": header,
        "tensor_entries": tensor_entries,
        "tensor_count": len(tensor_entries),
        "raw_metadata": raw_meta,
        "parsed_metadata": parsed_meta,
        "has_metadata": len(raw_meta) > 0,
        "non_str_meta_values": non_str_meta_values,
        "weights_offset": 8 + header_len,
        "weights_size": file_size - (8 + header_len),
    }
    with _HEADER_LOCK:
        _HEADER_CACHE[ck] = result
        _HEADER_CACHE.move_to_end(ck)
        while len(_HEADER_CACHE) > _HEADER_CACHE_MAX:
            _HEADER_CACHE.popitem(last=False)
    return dict(result)


def normalize_metadata_for_write(metadata: dict[str, Any] | None) -> dict[str, str]:
    """将所有元数据值规范化为字符串（遵循 safetensors HashMap<String, String> 规范）。"""
    if not metadata or not isinstance(metadata, dict):
        return {}
    out: dict[str, str] = {}
    for k, v in metadata.items():
        ks = str(k)
        if not ks:
            continue
        if isinstance(v, str):
            out[ks] = v
        elif isinstance(v, bool):
            out[ks] = "true" if v else "false"
        elif v is None:
            out[ks] = ""
        elif isinstance(v, (int, float)):
            out[ks] = repr(v) if isinstance(v, float) else str(v)
        elif isinstance(v, (dict, list)):
            out[ks] = json.dumps(v, ensure_ascii=False, separators=(",", ":"))
        else:
            out[ks] = str(v)
    return out


def encode_safetensors_prefix(header: dict[str, Any], new_metadata: dict[str, Any]) -> bytes:
    """构建新的 8 字节 uint64 长度头 + 8 字节空格对齐的 JSON 头字节。"""
    new_header: dict[str, Any] = {}
    for k, v in header.items():
        if k != "__metadata__":
            new_header[k] = v
    norm = normalize_metadata_for_write(new_metadata)
    if norm:
        new_header["__metadata__"] = norm

    raw = json.dumps(new_header, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    pad = (-len(raw)) % 8
    if pad:
        raw += b" " * pad
    return struct.pack("<Q", len(raw)) + raw


def _validate_tensor_offsets(tensor_entries: dict[str, Any], weights_size: int) -> None:
    for name, info in tensor_entries.items():
        if not isinstance(info, dict) or "data_offsets" not in info:
            raise ValueError(f"张量 {name} 缺少有效的 data_offsets")
        offsets = info["data_offsets"]
        if (
            not isinstance(offsets, (list, tuple)) or len(offsets) != 2
            or not all(isinstance(x, int) and x >= 0 for x in offsets)
            or offsets[0] > offsets[1] > weights_size
        ):
            raise ValueError(f"张量 {name} 的 data_offsets 越界或格式非法")


def _is_valid_safetensors_file(file_path: str) -> bool:
    """轻量校验备份文件是可读的合法 safetensors（用于保留首次原始 .bak）。"""
    try:
        read_header(file_path)
        return True
    except Exception:
        return False


def _backup_original(path: str, backup: bool) -> str | None:
    if not backup:
        return None
    bak_path = path + ".bak"  # xxx.safetensors.bak，不会被 WebUI/ComfyUI 当模型扫描
    # 已存在且有效的 .bak 视为最早的出厂原始备份，永不因后续保存而覆盖丢失
    if os.path.isfile(bak_path) and _is_valid_safetensors_file(bak_path):
        return bak_path
    # 不存在或已损坏：先写临时备份再原子替换为 .bak，绝不先删旧备份再冒险写
    tmp_bak = f"{bak_path}.tmp_{os.getpid()}_{threading.get_ident()}"
    try:
        if os.path.exists(tmp_bak):
            try:
                os.remove(tmp_bak)
            except OSError:
                pass
        try:
            os.link(path, tmp_bak)
        except OSError:
            shutil.copy2(path, tmp_bak)
        os.replace(tmp_bak, bak_path)
        return bak_path
    finally:
        if os.path.exists(tmp_bak):
            try:
                os.remove(tmp_bak)
            except OSError:
                pass


def save_metadata(
    path: str,
    new_metadata: dict[str, Any],
    mode: str = "inplace",
    dest_path: str | None = None,
    backup: bool | None = None,
    overwrite: bool = False,
) -> dict[str, Any]:
    """安全写回 safetensors 元数据。

    - mode='inplace': 同目录写临时文件 → 校验 → 备份(.bak) → 原子替换原文件；
    - mode='save_as': 流式写入新路径，不改动原文件；目标已存在时返回明确错误，绝不静默覆盖他人文件。
    """
    info = read_header(path)
    src_path = os.path.abspath(path)
    if os.path.splitext(src_path)[1].lower() != ".safetensors":
        raise ValueError("元数据写回仅支持 .safetensors 文件")

    prefix = encode_safetensors_prefix(info["header"], new_metadata)
    weights_size = info["weights_size"]
    _validate_tensor_offsets(info["tensor_entries"], weights_size)

    if backup is None:
        from .config import load_config
        backup = bool(load_config().get("autoBackup", True))

    if mode == "inplace":
        target_path = src_path
    else:
        if dest_path:
            target_path = os.path.abspath(dest_path)
        else:
            stem = Path(src_path).stem
            target_path = os.path.join(os.path.dirname(src_path), f"{stem}_edited.safetensors")
        if os.path.normcase(target_path) == os.path.normcase(src_path):
            mode = "inplace"
            target_path = src_path

    target_dir = os.path.dirname(target_path)
    if not os.path.isdir(target_dir):
        os.makedirs(target_dir, exist_ok=True)

    # 检查磁盘剩余空间（临时完整副本所需空间 + 64MB 安全余量）
    needed = weights_size + len(prefix) + 64 * 1024 * 1024
    free_bytes = shutil.disk_usage(target_dir).free
    if free_bytes < needed:
        raise OSError(
            f"磁盘剩余空间不足：写入临时副本约需 {(weights_size + len(prefix)) / (1024**2):.0f} MB，"
            f"当前分区仅剩 {free_bytes / (1024**3):.2f} GB。为保护原文件已取消保存。"
        )

    bak_path = None
    # 若另存的目标已存在且不是源文件本身，默认不静默覆盖（除非用户在原生保存对话框中明确确认）
    if mode == "save_as" and os.path.exists(target_path) and not overwrite:
        raise FileExistsError(f"目标文件已存在：{target_path}\n如需覆盖请先删除或换一个文件名。")

    tmp_fd, tmp_path = tempfile.mkstemp(
        dir=target_dir, prefix=".lens_write_", suffix=".tmp"
    )
    try:
        with os.fdopen(tmp_fd, "wb") as out_f:
            out_f.write(prefix)
            with open(src_path, "rb") as in_f:
                in_f.seek(info["weights_offset"])
                remaining = weights_size
                while remaining > 0:
                    chunk = in_f.read(min(CHUNK_SIZE, remaining))
                    if not chunk:
                        raise IOError("读取原模型权重时意外到达文件末尾")
                    out_f.write(chunk)
                    remaining -= len(chunk)
            out_f.flush()
            os.fsync(out_f.fileno())

        expected_size = len(prefix) + weights_size
        actual_size = os.path.getsize(tmp_path)
        if actual_size != expected_size:
            raise IOError(f"写入后文件大小校验失败：期望 {expected_size}，实际 {actual_size}")

        if mode == "inplace":
            bak_path = _backup_original(src_path, bool(backup))
            try:
                os.replace(tmp_path, target_path)
            except Exception:
                # 替换失败时确保备份文件不干扰，且原文件仍在
                raise
            invalidate_hash_cache(src_path)
        else:
            os.replace(tmp_path, target_path)

        return {
            "ok": True,
            "path": target_path,
            "mode": mode,
            "backup_path": bak_path,
            "file_size": os.path.getsize(target_path),
            "header_size": len(prefix) - 8,
        }
    finally:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass
        # 写回结束后无论原地覆盖还是另存新路径，清除相关路径的文件头缓存，确保下次读到最新值
        try:
            invalidate_header_cache(path)
            invalidate_header_cache(target_path)
        except Exception:
            pass


def restore_backup(backup_path: str) -> dict[str, Any]:
    """从 .safetensors.bak 一键还原原模型。"""
    if not backup_path.endswith(".safetensors.bak") or not os.path.isfile(backup_path):
        raise ValueError("无效的备份文件路径")
    original_path = backup_path[:-4]  # 去掉 .bak
    # 先验证备份本身是可读的有效 safetensors，并核对备份大小
    read_header(backup_path)
    bak_size = os.path.getsize(backup_path)
    tmp_path = original_path + f".lens_restore_tmp_{os.getpid()}"
    try:
        shutil.copyfile(backup_path, tmp_path)
        with open(tmp_path, "rb+") as tf:
            tf.flush()
            os.fsync(tf.fileno())
        if os.path.getsize(tmp_path) != bak_size:
            raise OSError("备份还原临时文件大小校验不一致，已中止替换")
        os.replace(tmp_path, original_path)
    finally:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass
    invalidate_hash_cache(original_path)
    invalidate_header_cache(original_path)
    return {"ok": True, "path": original_path}
