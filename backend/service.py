"""业务逻辑调度层：供 HTTP 接口与单元测试直接调用（与 UI 解耦）。"""

from __future__ import annotations

import atexit
import hashlib
import json
import os
import re
import subprocess
import sys
import threading
import time
import webbrowser
from collections import OrderedDict
from typing import Any, Callable

from . import __version__
from .analyzer import (
    analyze_gguf,
    analyze_safetensors,
    analyze_weight_energy,
    build_weight_overview,
    compare_lora_weights,
    read_alpha_from_tensors,
)
from .config import (
    DEFAULT_CONFIG,
    get_data_dir,
    load_config,
    reset_config,
    save_config,
    update_config,
)
from .fields import FIELD_DESCRIPTIONS, FIELD_LABELS
from .gguf_reader import read_gguf
from .local_files import (
    IMAGE_EXTS,
    MODEL_EXTS,
    export_summary,
    find_companion_image,
    read_txt_for_model,
    scan_folder,
    write_txt_for_model,
)
from .online import (
    bind_model_to_card,
    download_cover_to_model,
    fetch_civitai_card_by_ref,
    get_bound_card,
    get_cached_online,
    lookup_generic_hash,
    lookup_online,
    search_civitai_models,
    test_connection,
    unbind_model_card,
)
from .safetensors_io import (
    get_cached_hashes,
    compute_hashes,
    invalidate_hash_cache,
    read_header,
    restore_backup,
    save_metadata,
)
from .tags import analyze_tags
from .annotations import get_annotation, update_annotation
from .profiles import CATEGORY_OPTIONS, FAMILY_PRESETS, guess_lora_category, identify_base_profile
from .train_base import compute_train_base_for_path, lookup_base_model_hash, resolve_train_base
from .training import build_training_panel

_DIALOG_HANDLER: Callable[..., Any] | None = None
_CKPT_HASH_CACHE: dict[tuple[str, int, int], str] = {}
_CKPT_HASH_LOCK = threading.RLock()

# 本地静态解析核心缓存（文件 size/mtime + 手动底模/配置 + 在线标签签名 一致时直接复用张量与标签分析结果）
_CORE_LOCK = threading.RLock()
_CORE_CACHE: OrderedDict[tuple[Any, ...], dict[str, Any]] = OrderedDict()
_CORE_CACHE_MAX = 48

META_SLIM_THRESHOLD = 8000  # 超过 8000 字符的单条元数据（如 ss_tag_frequency）不默认内联给前端，按需拉取

WINDOWED_DIALOG_EXTS = [".safetensors", ".gguf", ".ckpt", ".pt"]


def set_dialog_handler(fn: Callable[..., Any] | None) -> None:
    global _DIALOG_HANDLER
    _DIALOG_HANDLER = fn


def human_size(num: int) -> str:
    if num >= 1 << 30:
        return f"{num / (1 << 30):.2f} GB"
    if num >= 1 << 20:
        return f"{num / (1 << 20):.1f} MB"
    if num >= 1024:
        return f"{num / 1024:.1f} KB"
    return f"{num} B"


def _slim_metadata_dict(meta: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
    """剔除超长值字段用于轻量列表/概览传输，返回 (短字段字典, 被省略键名列表)。"""
    out: dict[str, Any] = {}
    omitted: list[str] = []
    for k, v in (meta or {}).items():
        try:
            slen = len(v) if isinstance(v, str) else len(json.dumps(v, ensure_ascii=False))
        except Exception:
            slen = 0
        if slen > META_SLIM_THRESHOLD:
            omitted.append(str(k))
        else:
            out[k] = v
    return out, omitted


def _slim_for_client(full: dict[str, Any]) -> dict[str, Any]:
    """将内部完整 info 转为前端轻量视图（普通字段全部保留，不修改内部缓存对象）。"""
    slim = dict(full)
    raw_s, raw_om = _slim_metadata_dict(full.get("raw_metadata") or {})
    parsed_s, parsed_om = _slim_metadata_dict(full.get("parsed_metadata") or {})
    slim["raw_metadata"] = raw_s
    slim["parsed_metadata"] = parsed_s
    omitted = list(dict.fromkeys(raw_om + parsed_om))
    slim["meta_key_count"] = int(full.get("meta_key_count") or len(full.get("raw_metadata") or {}))
    slim["metadata_slim"] = bool(omitted)
    slim["omitted_meta_keys"] = omitted
    slim.pop("_cached_tensor_keys", None)
    slim.pop("_core_manual_base", None)
    slim.pop("_core_online_sig", None)
    slim.pop("_cfg_hints", None)
    a = dict(full.get("analysis") or {})
    a.pop("_full_block_stats", None)
    slim["analysis"] = a
    return slim


def _attach_dynamic(full: dict[str, Any], path: str, ann: dict[str, Any], cached_online: dict[str, Any] | None) -> dict[str, Any]:
    """基于静态解析结果挂载实时易变信息（特调训练基底、用途分类、伴随文件、标注）。"""
    analysis = dict(full.get("analysis") or {})
    cfg_hints = full.get("_cfg_hints") or {}
    cached_hashes = full.get("cached_hashes")
    own_sha = (cached_hashes or {}).get("sha256") or ""
    ext = full.get("ext") or ""

    # 特调基底（第四维，独立于底模家族 base_family）
    tb_name, tb_info = resolve_train_base(
        raw_meta=full.get("raw_metadata") or {},
        parsed_meta=(full.get("parsed_metadata") or {}) if ext == ".safetensors" else {},
        config_hints=cfg_hints if ext == ".safetensors" else {},
        file_path=path,
        arch_family=analysis.get("arch_family") or analysis.get("base_arch_family") or "",
        manual_train_base=ann.get("train_base") or "",
        own_sha256=own_sha if ext == ".safetensors" else "",
    )
    analysis["train_base"] = tb_name
    analysis["train_base_info"] = tb_info

    cat_info = guess_lora_category(
        manual_category=ann.get("category"),
        file_path=path,
        parsed_meta=(full.get("parsed_metadata") or {}) if ext == ".safetensors" else {},
        online_card=cached_online,
        patch_kind=analysis.get("patch_kind") or "",
    )

    analysis["category"] = cat_info["category"]
    analysis["category_source"] = cat_info["category_source"]
    analysis["category_reason"] = cat_info["category_reason"]

    image_path = find_companion_image(path)
    txt_info = read_txt_for_model(path)
    image_mtime = 0
    if image_path:
        try:
            image_mtime = int(os.stat(image_path).st_mtime_ns // 1000000)
        except OSError:
            image_mtime = 0

    out = dict(full)
    out["analysis"] = analysis
    out["category"] = cat_info["category"]
    out["category_source"] = cat_info["category_source"]
    out["category_reason"] = cat_info["category_reason"]
    out["companions"] = {
        "image_path": image_path,
        "image_mtime": image_mtime,
        "txt_path": txt_info["txt_path"],
        "txt_exists": txt_info["txt_exists"],
        "txt_content": txt_info["txt_content"],
    }
    out["cached_online"] = cached_online
    out["annotation"] = ann
    out["meta_key_count"] = len(full.get("raw_metadata") or {})
    return out


def _online_sig(card: dict[str, Any] | None) -> tuple[Any, ...]:
    if not card or not isinstance(card, dict):
        return ()
    return (
        card.get("model_id") or card.get("id") or "",
        card.get("version_id") or card.get("version_name") or "",
        card.get("base_model") or "",
        card.get("cached_at_str") or "",
        card.get("is_manual_bound") or card.get("manual_bound") or False,
    )


def _build_full_inspect(path: str) -> dict[str, Any]:
    """内部完整解析（走 _CORE_CACHE，返回含完整 raw_metadata/parsed_metadata 的对象，供训练页与缓存复用）。"""
    if not path:
        raise ValueError("文件路径为空")
    path = os.path.abspath(os.path.expanduser(path))
    if not os.path.isfile(path):
        raise ValueError(f"文件不存在：{path}")

    ext = os.path.splitext(path)[1].lower()
    st = os.stat(path)
    ann = get_annotation(path)
    manual_base = ann.get("base_family") or ""

    cached_hashes = None
    if ext == ".safetensors":
        ch = get_cached_hashes(path)
        if ch:
            cached_hashes = {"sha256": ch["sha256"], "autov3": ch["autov3"]}
    cached_online = None
    bound_online = False
    if cached_hashes:
        cached_online = get_cached_online(cached_hashes["sha256"], cached_hashes["autov3"])
    bound_card = get_bound_card(path, cached_hashes["sha256"] if cached_hashes else "")
    if bound_card is not None:
        cached_online = bound_card
        bound_online = True

    on_sig = _online_sig(cached_online)
    # 单文件原则：不扫描同目录配置文件，缓存键只由 LoRA 自身大小/修改时间/手动家族/在线签名决定
    ck = (os.path.normcase(path), st.st_size, st.st_mtime_ns, manual_base, on_sig)

    with _CORE_LOCK:
        hit = _CORE_CACHE.get(ck)
        if hit is not None:
            _CORE_CACHE.move_to_end(ck)
    if hit is not None:
        base_obj = hit
    else:
        raw_meta: dict[str, str] = {}
        parsed_meta: dict[str, Any] = {}
        tensor_count = 0
        header_len = None
        non_str_count = 0
        read_only = False
        format_note = ""
        cfg_hints: dict[str, Any] = {}

        if ext == ".safetensors":
            h = read_header(path)
            raw_meta = {str(k): (v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)) for k, v in h["raw_metadata"].items()}
            parsed_meta = h["parsed_metadata"]
            tensor_count = h["tensor_count"]
            header_len = h["header_len"]
            non_str_count = h["non_str_meta_values"]
            analysis = analyze_safetensors(
                h["tensor_entries"],
                parsed_meta,
                online_card=cached_online,
                manual_family=manual_base or None,
                file_path=path,
            )
            if analysis.get("alpha") is None:
                a_val = read_alpha_from_tensors(path, h["tensor_entries"], h["weights_offset"])
                if a_val is not None:
                    analysis["alpha"] = a_val
                    analysis["alpha_source"] = "文件内 alpha 张量实测（内嵌未记录）"
            tags_info = analyze_tags(h["raw_metadata"], parsed_meta)
        elif ext == ".gguf":
            g = read_gguf(path)
            for k, v in g["metadata"].items():
                if isinstance(v, (dict, list)):
                    raw_meta[k] = json.dumps(v, ensure_ascii=False)
                    parsed_meta[k] = v
                else:
                    raw_meta[k] = str(v)
                    parsed_meta[k] = v
            tensor_count = g["tensor_count"]
            analysis = analyze_gguf(g)
            tags_info = analyze_tags({}, {}, load_config())
            read_only = True
            format_note = "GGUF 文件已解析头部内嵌元数据与量化信息（只读展示，不改动 GGUF 权重）。"
        elif ext in (".ckpt", ".pt", ".pth"):
            analysis = {
                "base_family": "未知（未解析 ckpt 内部）",
                "base_arch_family": "未知",
                "base_confidence": "low",
                "base_evidence": [
                    ".ckpt/.pt 文件包含 Python pickle 序列化数据，为防范恶意代码执行风险，透镜不反序列化其内容。",
                    "可点击「在线资料」按文件哈希查询该模型的底模、触发词与参数信息。",
                ],
                "stated_base": None, "stated_sd_file": None, "stated_module": None,
                "stated_dim": None, "stated_alpha": None,
                "network_type": "传统 Checkpoint 格式",
                "network_evidence": ["pickle 容器格式（安全策略禁止 unpickle）"],
                "is_adapter": False, "rank": None, "rank_mixed": False, "rank_distribution": [],
                "rank_from_meta": None, "alpha": None, "alpha_source": None,
                "adapter_param_count": 0, "adapter_param_text": "0",
                "total_param_count": 0, "total_param_text": "-", "tensor_count": 0,
                "dtype_counts": {}, "dtype_params": {},
                "module_groups": {"unet": 0, "dit": 0, "te1": 0, "te2": 0, "vae": 0, "llm_adapter": 0, "other": 0},
                "metadata_triggers": [], "training_comment": "", "model_title": None,
            }
            tags_info = analyze_tags({}, {}, load_config())
            read_only = True
            format_note = "出于安全考虑不解析 .ckpt/.pt 内部 pickle 内容；仍支持按哈希查询 CivitAI 信息及同名文件联动。"
        else:
            raise ValueError("不支持的文件格式，请选择 .safetensors、.gguf（或用于哈希查询的 .ckpt）")

        base_obj = {
            "ok": True, "id": path, "path": path,
            "name": os.path.basename(path),
            "stem": os.path.splitext(os.path.basename(path))[0],
            "ext": ext,
            "file_size": st.st_size,
            "file_size_text": human_size(st.st_size),
            "modified_at": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(st.st_mtime)),
            "header_len": header_len,
            "tensor_count": tensor_count,
            "has_metadata": len(raw_meta) > 0,
            "non_str_meta_values": non_str_count,
            "read_only": read_only,
            "format_note": format_note,
            "raw_metadata": raw_meta,
            "parsed_metadata": parsed_meta,
            "analysis": analysis,
            "tags": tags_info,
            "cached_hashes": cached_hashes,
            "bound_online": bound_online,
            "_core_manual_base": manual_base,
            "_core_online_sig": on_sig,
            "_cfg_hints": cfg_hints,
        }
        with _CORE_LOCK:
            _CORE_CACHE[ck] = base_obj
            _CORE_CACHE.move_to_end(ck)
            while len(_CORE_CACHE) > _CORE_CACHE_MAX:
                _CORE_CACHE.popitem(last=False)

    full = _attach_dynamic(base_obj, path, ann, cached_online)
    full["bound_online"] = bound_online
    return full


def inspect_full_metadata(path: str) -> dict[str, Any]:
    """按需返回完整（未省略超长字段）的原始元数据与解析后元数据，优先走缓存秒回。"""
    path = os.path.abspath(os.path.expanduser(path or ""))
    if not path or not os.path.isfile(path):
        raise ValueError(f"文件不存在：{path}")
    full = _build_full_inspect(path)
    return {
        "ok": True,
        "raw_metadata": dict(full.get("raw_metadata") or {}),
        "parsed_metadata": dict(full.get("parsed_metadata") or {}),
        "meta_key_count": len(full.get("raw_metadata") or {}),
    }


def inspect_file(path: str) -> dict[str, Any]:
    """快速本地解析（只读头部，绝不触发全文件哈希或网络请求）；优先命中磁盘摘要缓存秒回。"""
    path = os.path.abspath(os.path.expanduser(path))
    if not path or not os.path.isfile(path):
        raise ValueError(f"文件不存在：{path}")
    st = os.stat(path)
    ann_now = get_annotation(path)
    manual_base_now = ann_now.get("base_family") or ""
    cached_slim = _lookup_inspect_cache_entry(path, st.st_size, st.st_mtime_ns, manual_base=manual_base_now)
    if cached_slim is not None:
        ann = ann_now
        cached_online = None
        bound_online = False
        ch = (cached_slim.get("cached_hashes") or {}) if isinstance(cached_slim.get("cached_hashes"), dict) else {}
        if ch.get("sha256"):
            cached_online = get_cached_online(ch.get("sha256") or "", ch.get("autov3") or "")
        bound_card = get_bound_card(path, ch.get("sha256") or "")
        if bound_card is not None:
            cached_online = bound_card
            bound_online = True
        merged = _attach_dynamic(cached_slim, path, ann, cached_online)
        merged["bound_online"] = bound_online
        return _slim_for_client(merged)

    full = _build_full_inspect(path)
    slim = _slim_for_client(full)
    _store_inspect_cache_entry(path, st.st_size, st.st_mtime_ns, slim, manual_base=manual_base_now)
    return slim


# ---------------- 队列持久化与本地解析摘要缓存（写入应用数据目录，绝不联网/算哈希） ----------------

_QUEUE_LOCK = threading.RLock()
_QUEUE_MEM: dict[str, Any] = {
    "dir": None, "state": None, "cache": None,
    "state_dirty": False, "cache_dirty": False,
    "cache_ops": 0, "last_flush": 0.0,
}
_INSPECT_CACHE_MAX = 3000
_QUEUE_SAVE_DEBOUNCE_SEC = 5.0


def _default_queue_state() -> dict[str, Any]:
    return {"order": [], "sources": [], "active_path": "", "updated_at": 0.0}


def _atomic_write_json_file(target: str, payload: Any) -> None:
    os.makedirs(os.path.dirname(target), exist_ok=True)
    tmp = f"{target}.tmp_{os.getpid()}_{threading.get_ident()}"
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False)
        os.replace(tmp, target)
    finally:
        if os.path.exists(tmp):
            try:
                os.remove(tmp)
            except OSError:
                pass


def _read_json_with_recovery(target: str, default_obj: Any) -> Any:
    if not os.path.isfile(target):
        return default_obj
    try:
        with open(target, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        try:
            os.replace(target, target + ".corrupt.bak")
        except OSError:
            pass
        return default_obj


def _flush_queue_caches_locked(force: bool = False) -> None:
    d = _QUEUE_MEM.get("dir")
    if not d:
        return
    now = time.time()
    should = force or _QUEUE_MEM["cache_ops"] >= 20 or (now - float(_QUEUE_MEM["last_flush"] or 0) >= _QUEUE_SAVE_DEBOUNCE_SEC)
    if not should:
        return
    if _QUEUE_MEM["state_dirty"] and _QUEUE_MEM["state"] is not None:
        _atomic_write_json_file(os.path.join(d, "queue_state.json"), _QUEUE_MEM["state"])
        _QUEUE_MEM["state_dirty"] = False
    if _QUEUE_MEM["cache_dirty"] and _QUEUE_MEM["cache"] is not None:
        _atomic_write_json_file(os.path.join(d, "inspect_cache.json"), {"entries": _QUEUE_MEM["cache"]})
        _QUEUE_MEM["cache_dirty"] = False
        _QUEUE_MEM["cache_ops"] = 0
    _QUEUE_MEM["last_flush"] = now


def _flush_queue_caches_at_exit() -> None:
    # 只写入 _QUEUE_MEM["dir"] 实际绑定的数据目录（不重新读环境变量，避免测试结束时环境变量已恢复导致误写真实目录）
    try:
        with _QUEUE_LOCK:
            _flush_queue_caches_locked(force=True)
    except Exception:
        pass


atexit.register(_flush_queue_caches_at_exit)


def _ensure_queue_loaded_locked() -> None:
    d = str(get_data_dir())
    if _QUEUE_MEM.get("dir") == d and _QUEUE_MEM.get("state") is not None and _QUEUE_MEM.get("cache") is not None:
        return
    if _QUEUE_MEM.get("dir"):
        _flush_queue_caches_locked(force=True)
    raw_state = _read_json_with_recovery(os.path.join(d, "queue_state.json"), _default_queue_state())
    if not isinstance(raw_state, dict):
        raw_state = _default_queue_state()
    order = []
    for p in raw_state.get("order") or []:
        if isinstance(p, str) and p.strip():
            ap = os.path.abspath(os.path.expanduser(p))
            if ap not in order:
                order.append(ap)
    sources = []
    for p in raw_state.get("sources") or []:
        if isinstance(p, str) and p.strip():
            ap = os.path.abspath(os.path.expanduser(p))
            if ap not in sources:
                sources.append(ap)
    active_path = str(raw_state.get("active_path") or "")
    _QUEUE_MEM["state"] = {
        "order": order, "sources": sources,
        "active_path": active_path,
        "updated_at": raw_state.get("updated_at") or 0.0,
    }
    raw_cache = _read_json_with_recovery(os.path.join(d, "inspect_cache.json"), {"entries": {}})
    entries = raw_cache.get("entries") if isinstance(raw_cache, dict) else {}
    _QUEUE_MEM["cache"] = entries if isinstance(entries, dict) else {}
    _QUEUE_MEM["dir"] = d
    _QUEUE_MEM["state_dirty"] = False
    _QUEUE_MEM["cache_dirty"] = False
    _QUEUE_MEM["cache_ops"] = 0
    _QUEUE_MEM["last_flush"] = time.time()


def get_queue_state() -> dict[str, Any]:
    with _QUEUE_LOCK:
        _ensure_queue_loaded_locked()
        st = _QUEUE_MEM["state"]
        return {
            "ok": True,
            "order": list(st["order"]),
            "sources": list(st["sources"]),
            "active_path": st["active_path"],
        }


def save_queue_state(order: Any = None, sources: Any = None, active_path: Any = None) -> dict[str, Any]:
    with _QUEUE_LOCK:
        _ensure_queue_loaded_locked()
        st = _QUEUE_MEM["state"]
        if order is not None and isinstance(order, list):
            clean_order: list[str] = []
            for p in order:
                if isinstance(p, str) and p.strip():
                    ap = os.path.abspath(os.path.expanduser(p))
                    if ap not in clean_order:
                        clean_order.append(ap)
            st["order"] = clean_order
        if sources is not None and isinstance(sources, list):
            clean_sources: list[str] = []
            for p in sources:
                if isinstance(p, str) and p.strip():
                    ap = os.path.abspath(os.path.expanduser(p))
                    if ap not in clean_sources:
                        clean_sources.append(ap)
            st["sources"] = clean_sources
        if active_path is not None:
            st["active_path"] = str(active_path or "")
        st["updated_at"] = time.time()
        _QUEUE_MEM["state_dirty"] = True
        _flush_queue_caches_locked(force=True)
        return get_queue_state()


def _remember_source_folder(folder_path: str) -> None:
    if not folder_path:
        return
    ap = os.path.abspath(os.path.expanduser(folder_path))
    with _QUEUE_LOCK:
        _ensure_queue_loaded_locked()
        st = _QUEUE_MEM["state"]
        if ap not in st["sources"]:
            st["sources"].append(ap)
            st["updated_at"] = time.time()
            _QUEUE_MEM["state_dirty"] = True


def list_source_model_files() -> dict[str, Any]:
    """只列出来源文件夹顶层的 .safetensors / .gguf 模型文件，不递归、不读内容。"""
    with _QUEUE_LOCK:
        _ensure_queue_loaded_locked()
        sources = list(_QUEUE_MEM["state"]["sources"])
    files: list[str] = []
    missing_dirs: list[str] = []
    seen: set[str] = set()
    for src in sources:
        if not os.path.isdir(src):
            missing_dirs.append(src)
            continue
        try:
            with os.scandir(src) as it:
                for entry in it:
                    try:
                        if not entry.is_file():
                            continue
                    except OSError:
                        continue
                    if os.path.splitext(entry.name)[1].lower() in (".safetensors", ".gguf"):
                        ap = os.path.abspath(entry.path)
                        k = os.path.normcase(ap)
                        if k not in seen:
                            seen.add(k)
                            files.append(ap)
        except OSError:
            missing_dirs.append(src)
    return {"ok": True, "files": files, "missing_dirs": missing_dirs, "sources": sources}


def _lookup_inspect_cache_entry(path: str, size: int, mtime_ns: int, manual_base: str = "") -> dict[str, Any] | None:
    with _QUEUE_LOCK:
        _ensure_queue_loaded_locked()
        key = os.path.normcase(os.path.abspath(path))
        entry = _QUEUE_MEM["cache"].get(key)
        if not isinstance(entry, dict):
            return None
        if entry.get("size") != size or entry.get("mtime_ns") != mtime_ns:
            return None
        if (entry.get("manual_base") or "") != (manual_base or ""):
            return None
        info = entry.get("info")
        if not isinstance(info, dict) or "analysis" not in info:
            return None
        return dict(info)


def _store_inspect_cache_entry(path: str, size: int, mtime_ns: int, slim_info: dict[str, Any], manual_base: str = "") -> None:
    with _QUEUE_LOCK:
        _ensure_queue_loaded_locked()
        cache = _QUEUE_MEM["cache"]
        key = os.path.normcase(os.path.abspath(path))
        # 轻量剔除可能含超长数组的字段，其余保留（标签 items 保留确保词频视图完整）
        slim_store = dict(slim_info)
        cache[key] = {"size": size, "mtime_ns": mtime_ns, "manual_base": manual_base or "", "info": slim_store, "ts": time.time()}
        if len(cache) > _INSPECT_CACHE_MAX:
            oldest_keys = sorted(cache.keys(), key=lambda k: cache[k].get("ts") or 0)[: len(cache) - _INSPECT_CACHE_MAX]
            for k in oldest_keys:
                cache.pop(k, None)
        _QUEUE_MEM["cache_dirty"] = True
        _QUEUE_MEM["cache_ops"] += 1
        _flush_queue_caches_locked(force=False)


def restore_queue_items(paths: list[str]) -> dict[str, Any]:
    """启动恢复队列项：只读本地缓存/文件头，绝不计算哈希、绝不发起网络请求。"""
    results: list[dict[str, Any]] = []
    for p in paths or []:
        if not isinstance(p, str) or not p.strip():
            continue
        ap = os.path.abspath(os.path.expanduser(p))
        if not os.path.isfile(ap):
            results.append({"path": ap, "exists": False})
            continue
        try:
            info = inspect_file(ap)
            results.append({"path": ap, "exists": True, "info": info})
        except Exception as e:
            results.append({"path": ap, "exists": False, "error": str(e)})
    _flush_queue_caches_at_exit()
    return {"ok": True, "items": results}


def compute_file_hashes(path: str, force: bool = False) -> dict[str, Any]:
    path = os.path.abspath(path)
    ext = os.path.splitext(path)[1].lower()
    if ext == ".safetensors":
        r = compute_hashes(path, force=force)
        return {
            "ok": True,
            "path": path,
            "sha256": r["sha256"],
            "autov3": r["autov3"],
            "autov2": r.get("autov2", ""),
            "sha256_autov3": r["autov3"],
            "from_cache": r["from_cache"],
        }

    st = os.stat(path)
    key = (os.path.normcase(path), st.st_size, st.st_mtime_ns)
    if not force:
        with _CKPT_HASH_LOCK:
            if key in _CKPT_HASH_CACHE:
                return {"ok": True, "path": path, "sha256": _CKPT_HASH_CACHE[key], "autov3": "", "from_cache": True}

    h = hashlib.sha256()
    with open(path, "rb") as f:
        while True:
            chunk = f.read(8 * 1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    digest = h.hexdigest()
    with _CKPT_HASH_LOCK:
        _CKPT_HASH_CACHE[key] = digest
    return {"ok": True, "path": path, "sha256": digest, "autov3": "", "from_cache": False}


def get_companions(path: str) -> dict[str, Any]:
    path = os.path.abspath(path)
    image_path = find_companion_image(path)
    txt_info = read_txt_for_model(path)
    image_mtime = 0
    if image_path:
        try:
            image_mtime = int(os.stat(image_path).st_mtime_ns // 1000000)
        except OSError:
            image_mtime = 0
    return {
        "ok": True,
        "image_path": image_path,
        "image_mtime": image_mtime,
        "txt_path": txt_info["txt_path"],
        "txt_exists": txt_info["txt_exists"],
        "txt_content": txt_info["txt_content"],
        "mtime": int(time.time() * 1000),
    }


def _scrub_paths_in_text(s: str) -> str:
    # Windows 盘符路径
    s = re.sub(r"[A-Za-z]:\\(?:[^\s\"'<>|:*?\\]+\\)*[^\s\"'<>|:*?\\]*", "<path>", s)
    # Linux 常见训练路径（/home、/root、/mnt、/workspace、/autodl-tmp）与 macOS /Users
    s = re.sub(r"/(?:home|root|mnt|workspace|Users|autodl-tmp)(?:/[^\s\"'<>|]+)*", "<path>", s)
    return s


def batch_metadata_action(
    paths: list[str],
    action: str,
    extra_fields: dict[str, Any] | None = None,
    backup: bool | None = None,
) -> dict[str, Any]:
    results = []
    ok_count = 0
    for p in paths:
        try:
            if os.path.splitext(p)[1].lower() != ".safetensors":
                raise ValueError("跳过非 .safetensors 文件（GGUF/CKPT 不支持元数据写回）")
            cur = dict(read_header(p)["raw_metadata"])
            if action == "strip_paths":
                cur.pop("ss_dataset_dirs", None)
                for k in list(cur.keys()):
                    cur[k] = _scrub_paths_in_text(cur[k])
            elif action == "purge":
                cur = {}
            elif action == "set_fields" and extra_fields:
                for k, v in extra_fields.items():
                    if k:
                        cur[str(k)] = v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)
            else:
                raise ValueError("未知的批量操作类型")

            res = save_metadata(p, cur, mode="inplace", backup=backup)
            ok_count += 1
            results.append({"path": p, "ok": True, "out_path": res["path"], "backup_path": res.get("backup_path")})
        except Exception as e:
            results.append({"path": p, "ok": False, "error": str(e)})
    return {"ok": ok_count == len(results), "total": len(results), "success": ok_count, "results": results}


def native_dialog(kind: str, opts: dict[str, Any]) -> dict[str, Any]:
    if _DIALOG_HANDLER is None:
        return {"ok": False, "native_unavailable": True, "message": "浏览器模式请粘贴本地路径"}
    try:
        if kind == "pick_files":
            paths = _DIALOG_HANDLER("pick_files", opts)
        elif kind == "pick_folder":
            paths = _DIALOG_HANDLER("pick_folder", opts)
        elif kind == "pick_save":
            paths = _DIALOG_HANDLER("pick_save", opts)
        elif kind == "pick_images":
            paths = _DIALOG_HANDLER("pick_images", opts)
        elif kind == "pick_config":
            paths = _DIALOG_HANDLER("pick_config", opts)
        else:
            raise ValueError("未知的对话框类型")
        return {"ok": True, "paths": list(paths or [])}
    except Exception as e:
        return {"ok": False, "error": f"打开系统对话框失败：{e}"}


def open_external(kind: str, target: str) -> dict[str, Any]:
    if not target:
        raise ValueError("目标为空")
    if kind == "web":
        if not target.startswith(("http://", "https://")):
            raise ValueError("只允许打开 http/https 网页链接")
        webbrowser.open(target)
        return {"ok": True}
    target = os.path.abspath(target)
    if not os.path.exists(target):
        raise ValueError(f"本地路径不存在：{target}")
    if sys.platform.startswith("win"):
        if kind == "reveal":
            subprocess.Popen(["explorer", "/select,", os.path.normpath(target)])
        else:
            os.startfile(target)  # noqa: S606 - Windows 本地打开用户文件
    else:
        webbrowser.open("file://" + target)
    return {"ok": True}


def import_paths(paths: list[str], recursive: bool = True) -> dict[str, Any]:
    """统一导入文件或文件夹混合路径：自动展开文件夹中的模型文件。"""
    files: list[str] = []
    errors: list[str] = []
    for raw_p in paths or []:
        p = os.path.abspath(os.path.expanduser(str(raw_p).strip().strip('"')))
        if not os.path.exists(p):
            errors.append(f"路径不存在：{p}")
            continue
        if os.path.isdir(p):
            try:
                sc = scan_folder(p, recursive=recursive)
                files.extend(sc["files"])
                _remember_source_folder(p)
            except Exception as e:
                errors.append(f"扫描目录失败 {p}：{e}")
        else:
            ext = os.path.splitext(p)[1].lower()
            if ext in (".safetensors", ".gguf", ".ckpt", ".pt"):
                files.append(p)
            else:
                errors.append(f"不支持的文件类型：{os.path.basename(p)}")
    # 去重保持顺序
    seen = set()
    dedup = []
    for f in files:
        k = os.path.normcase(os.path.abspath(f))
        if k not in seen:
            seen.add(k)
            dedup.append(os.path.abspath(f))
    return {"ok": True, "files": dedup, "errors": errors, "sources": get_queue_state()["sources"]}


def get_fields_meta() -> dict[str, Any]:
    return {"ok": True, "labels": FIELD_LABELS, "descriptions": FIELD_DESCRIPTIONS}


def get_config_api() -> dict[str, Any]:
    cfg = load_config()
    cfg["data_dir"] = str(get_data_dir())
    return {"ok": True, "config": cfg, "defaults": DEFAULT_CONFIG}


def export_summary_api(body: dict[str, Any]) -> dict[str, Any]:
    dest = body.get("dest_path")
    if not dest:
        raise ValueError("未指定导出保存路径")
    return export_summary(
        rows=body.get("rows") or [],
        fmt=body.get("format") or "csv",
        dest_path=dest,
        columns=body.get("columns"),
    )


# 汇总给 server.py 的路由映射表
def dispatch_api(action: str, body: dict[str, Any]) -> dict[str, Any]:
    if action == "config/get":
        return get_config_api()
    if action == "config/update":
        return {"ok": True, "config": update_config(body.get("partial") or body or {})}
    if action == "config/save":
        cfg = body.get("config") or {}
        return {"ok": True, "config": save_config(cfg)}
    if action == "config/reset":
        return {"ok": True, "config": reset_config()}
    if action == "fields/meta":
        return get_fields_meta()
    if action == "annotations/options":
        return {"ok": True, "categories": CATEGORY_OPTIONS, "family_presets": FAMILY_PRESETS}
    if action == "annotations/update":
        p = body.get("path") or ""
        if not p:
            raise ValueError("缺少文件路径")
        kwargs: dict[str, Any] = {}
        for fld in ("category", "base_family", "config_file", "train_base"):
            if fld in body:
                kwargs[fld] = body.get(fld)
        if body.get("reset_all"):
            kwargs = {"category": "", "base_family": "", "config_file": "", "train_base": ""}
        ann = update_annotation(p, **kwargs)
        # 快路径：inspect_file 内部走 _CORE_CACHE（category/train_base 不参与 core 键），
        # 仅改分类或特调基底时直接内存重组 train_base 与 category，不重读文件头与 YAML。
        fresh = inspect_file(p)
        return {"ok": True, "annotation": ann, "fresh": fresh}

    if action == "training/get":
        p = body.get("path") or ""
        if not p:
            raise ValueError("缺少文件路径")
        # 训练页只读当前 LoRA 自身内嵌与结构分析（内部完整对象含大字段），不读取旁车配置
        info = _build_full_inspect(p)
        return build_training_panel(info["path"], info["parsed_metadata"], info["analysis"], info["tags"])

    if action == "queue/state/get":
        return get_queue_state()
    if action == "queue/state/save":
        return save_queue_state(
            order=body.get("order") if "order" in body else None,
            sources=body.get("sources") if "sources" in body else None,
            active_path=body.get("active_path") if "active_path" in body else None,
        )
    if action == "queue/restore":
        return restore_queue_items(body.get("paths") or [])
    if action == "sources/scan_new":
        return list_source_model_files()
    if action == "sources/save":
        st_now = get_queue_state()
        return save_queue_state(order=None, sources=body.get("sources") or [], active_path=st_now.get("active_path"))

    if action == "weights/overview":
        p = body.get("path") or ""
        if not p or not os.path.isfile(p):
            raise ValueError(f"文件不存在：{p}")
        return build_weight_overview(p)
    if action == "weights/energy":
        p = body.get("path") or ""
        if not p or not os.path.isfile(p):
            raise ValueError(f"文件不存在：{p}")
        return analyze_weight_energy(p)
    if action == "weights/compare":
        pa = body.get("path_a") or ""
        pb = body.get("path_b") or ""
        if not pa or not pb or not os.path.isfile(pa) or not os.path.isfile(pb):
            raise ValueError("对比的两个文件路径无效")
        return compare_lora_weights(pa, pb)

    if action == "files/metadata":
        return inspect_full_metadata(body.get("path") or "")

    if action == "base/lookup-hash":
        p = body.get("path") or ""
        h = body.get("hash") or ""
        if not h and p:
            # 允许前端只传模型路径，后端自动提取元数据中的训练底模哈希
            try:
                h = compute_train_base_for_path(p)[1].get("model_hash") or ""
            except Exception:
                h = ""
        if not h:
            raise ValueError("未提供底模哈希，且该模型内嵌元数据中未找到 sshs_model_hash")
        return lookup_base_model_hash(h, model_path=p, force=bool(body.get("force")))


    if action == "files/inspect":
        return inspect_file(body.get("path") or "")
    if action == "files/import":
        return import_paths(body.get("paths") or [], recursive=bool(body.get("recursive", True)))
    if action == "files/scan":
        return {
            "ok": True,
            **scan_folder(body.get("folder") or "", recursive=bool(body.get("recursive", True))),
        }
    if action == "files/companions":
        return get_companions(body.get("path") or "")
    if action == "files/hash":
        return compute_file_hashes(body.get("path") or "", force=bool(body.get("force")))

    if action == "metadata/save":
        res = save_metadata(
            path=body.get("path") or "",
            new_metadata=body.get("metadata") or {},
            mode=body.get("mode") or "inplace",
            dest_path=body.get("dest_path"),
            backup=body.get("backup"),
            overwrite=bool(body.get("overwrite", False)),
        )
        # 返回保存后的最新本地解析结果，便于前端无缝刷新
        fresh = inspect_file(res["path"])
        return {"ok": True, "saved": res, "fresh": fresh}
    if action == "metadata/batch":
        return batch_metadata_action(
            paths=body.get("paths") or [],
            action=body.get("batch_action") or "",
            extra_fields=body.get("extra_fields"),
            backup=body.get("backup"),
        )
    if action == "metadata/restore-bak":
        bak = body.get("backup_path") or (str(body.get("path") or "") + ".bak")
        res = restore_backup(bak)
        fresh = inspect_file(res["path"])
        return {"ok": True, **res, "fresh": fresh}

    if action == "online/lookup":
        res = lookup_online(
            sha256=body.get("sha256") or "",
            autov3=body.get("autov3") or "",
            force=bool(body.get("force")),
            only_cache=bool(body.get("only_cache")),
            model_path=body.get("model_path") or "",
        )
        return {"ok": True, "result": res}
    if action == "online/search":
        return search_civitai_models(body.get("query") or "", int(body.get("limit") or 12))
    if action == "online/fetch-ref":
        return fetch_civitai_card_by_ref(body.get("ref") or "", version_id=str(body.get("version_id") or ""))
    if action == "online/bind":
        return bind_model_to_card(
            model_path=body.get("path") or "",
            model_id=body.get("model_id"),
            version_id=body.get("version_id"),
            ref=body.get("ref") or "",
            sha256=body.get("sha256") or "",
        )
    if action == "online/unbind":
        return unbind_model_card(body.get("path") or "", sha256=body.get("sha256") or "")
    if action == "online/hash-info":
        return lookup_generic_hash(body.get("hash") or "")
    if action == "online/test":
        return test_connection(body.get("config") or {})

    if action == "companions/save-txt":
        return write_txt_for_model(body.get("path") or "", body.get("content") or "")
    if action == "companions/download-cover":
        res = download_cover_to_model(body.get("path") or "", body.get("image_url") or "")
        comps = get_companions(body.get("path") or "")
        return {**res, "companions": comps}

    if action == "image/params":
        from .image_params import extract_image_params
        return extract_image_params(body.get("path") or "")

    if action == "export/summary":
        return export_summary_api(body)

    if action == "dialog":
        return native_dialog(body.get("kind") or "", body.get("options") or {})
    if action == "fs/open":
        return open_external(body.get("kind") or "web", body.get("target") or "")
    if action == "health":
        return {"ok": True, "version": __version__, "data_dir": str(get_data_dir()), "time": time.time()}

    raise ValueError(f"未知的接口动作：{action}")
