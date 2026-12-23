"""特调基底（训练实际使用的微调 Checkpoint）识别与底模哈希反查。

设计原则：
1. train_base 是独立于底模家族（base_family）的第四维信息，持久化于 annotations.json 的 train_base 字段（绝不改模型文件）。
2. 多证据优先级：手动指定 > 底模哈希反查缓存 > 旁车配置底模路径/名称 > 内嵌 ss_sd_model_name > 内置特调库文件名弱提示。
3. 底模哈希反查结果只写入独立缓存 base_hash_cache.json，绝不写入 LoRA 在线缓存或 bindings.json，避免污染 LoRA 在线卡片。
4. 严格区分「社区特调/微调底座」与「官方原始基础模型」：仅前者标「特调」标记，官方原始底座不贴特调标签以保持界面克制。
"""

from __future__ import annotations

import json
import os
import re
import threading
import time
from typing import Any

from .config import get_data_dir, load_config
from .online import _get_civitai_json

_HASH_RE = re.compile(r"^[0-9a-fA-F]{64}$")
_NEGATIVE_TTL_SEC = 24 * 3600

# 内置社区特调 Checkpoint 库（patterns 均为高特异性正则，避免误伤普通角色名）
# name: 规范展示名；family: 所属底模结构族；based_on: 客观衍生来源说明；patterns: 匹配文件名/文本
TUNED_BASE_CATALOG: list[dict[str, Any]] = [
    {
        "id": "noobai_xl", "name": "NoobAI-XL", "family": "SDXL", "based_on": "Illustrious-XL",
        "patterns": [r"noobai", r"noob[_\- ]?ai"],
        "strong_filename": True,
    },
    {
        "id": "wai_nsfw_illustrious", "name": "WAI-NSFW-illustrious-SDXL", "family": "SDXL", "based_on": "Illustrious-XL",
        "patterns": [r"wai[\s_\-\.]*nsfw[\s_\-\.]*illustrious", r"wainsfw", r"wai[_\-]?nsfw", r"wai[\s_\-\.]*illustrious[\s_\-\.]*nsfw"],
        "strong_filename": True,
    },
    {
        "id": "pony_v6_xl", "name": "Pony Diffusion V6 XL", "family": "SDXL", "based_on": "SDXL",
        "patterns": [r"pony[\s_\-\.]*diffusion[\s_\-\.]*v?6", r"pony[\s_\-\.]*v6[\s_\-\.]*xl", r"\bponyv6\b", r"ponydiffusionv6"],
        "strong_filename": True,
    },
    {
        "id": "pony_v7", "name": "Pony Diffusion V7 (AuraFlow)", "family": "AuraFlow", "based_on": "AuraFlow",
        "patterns": [r"pony[\s_\-\.]*diffusion[\s_\-\.]*v?7", r"\bponyv7\b"],
        "strong_filename": True,
    },
    {
        "id": "autismmix_pony", "name": "AutismMix Pony (SDXL)", "family": "SDXL", "based_on": "Pony Diffusion V6 XL",
        "patterns": [r"autismmix[\s_\-\.]*pony", r"pony[\s_\-\.]*autismmix"],
        "strong_filename": True,
    },
    {
        "id": "autismmix_sdxl", "name": "AutismMix SDXL", "family": "SDXL", "based_on": "Pony Diffusion V6 XL / SDXL",
        "patterns": [r"autismmix"],
        "strong_filename": True,
    },
    {
        "id": "prefect_pony", "name": "Prefect Pony XL", "family": "SDXL", "based_on": "Pony Diffusion V6 XL",
        "patterns": [r"prefect[\s_\-\.]*pony", r"perfect[\s_\-\.]*pony"],
        "strong_filename": True,
    },
    {
        "id": "prefect_illustrious", "name": "Prefect Illustrious", "family": "SDXL", "based_on": "Illustrious-XL",
        "patterns": [r"prefect[\s_\-\.]*illustrious", r"perfect[\s_\-\.]*illustrious"],
        "strong_filename": True,
    },
    {
        "id": "animagine_xl", "name": "Animagine XL", "family": "SDXL", "based_on": "SDXL",
        "patterns": [r"animagine[\s_\-\.]*xl", r"\banimagine\b"],
        "strong_filename": True,
    },
    {
        "id": "illustrious_xl", "name": "Illustrious-XL", "family": "SDXL", "based_on": "SDXL",
        "patterns": [r"illustrious[\s_\-\.]*xl[\s_\-\.]*v0", r"illustrious[\s_\-\.]*xl[\s_\-\.]*base", r"\billustrious-xl\b", r"illustriousxl"],
        "strong_filename": False,
    },
    {
        "id": "hassaku_xl", "name": "Hassaku XL", "family": "SDXL", "based_on": "Illustrious-XL",
        "patterns": [r"hassaku[\s_\-\.]*xl", r"hassaku"],
        "strong_filename": True,
    },
    {
        "id": "rouwei", "name": "RouWei（肉味）", "family": "SDXL", "based_on": "Illustrious-XL",
        "patterns": [r"\brouwei\b", r"rouwei[\s_\-\.]*illustrious"],
        "strong_filename": True,
    },
    {
        "id": "aid_xl", "name": "AnimeIllustDiffusion (AID)", "family": "SDXL", "based_on": "SDXL",
        "patterns": [r"animeillustdiffusion", r"\baid[_\-]?v\d+"],
        "strong_filename": False,
    },
    {
        "id": "anima_pencil", "name": "Anima Pencil (SDXL)", "family": "SDXL", "based_on": "SDXL",
        "patterns": [r"anima[\s_\-]*pencil", r"animapencil"],
        "strong_filename": True,
    },
    {
        "id": "miaomiao_harem", "name": "MiaoMiao Harem", "family": "SDXL", "based_on": "Illustrious-XL / NoobAI",
        "patterns": [r"miaomiao[\s_\-]*harem", r"miaomaoharem"],
        "strong_filename": True,
    },
    {
        "id": "wai_real_cn", "name": "WAI-REAL_CN", "family": "SD1", "based_on": "SD 1.5 写实特调",
        "patterns": [r"wai[\s_\-]*real[_\-]*cn"],
        "strong_filename": True,
    },
    {
        "id": "majicmix_realistic", "name": "MajicMIX realistic", "family": "SD1", "based_on": "SD 1.5 写实特调",
        "patterns": [r"majicmix[\s_\-]*real"],
        "strong_filename": True,
    },
    {
        "id": "chilloutmix", "name": "ChilloutMix", "family": "SD1", "based_on": "SD 1.5 写实特调",
        "patterns": [r"chilloutmix"],
        "strong_filename": True,
    },
    {
        "id": "counterfeit", "name": "Counterfeit", "family": "SD1", "based_on": "SD 1.5 二次元特调",
        "patterns": [r"counterfeit"],
        "strong_filename": False,
    },
    {
        "id": "anything_v5", "name": "Anything V5 / Ink", "family": "SD1", "based_on": "SD 1.5",
        "patterns": [r"anything[\s_\-]*v5"],
        "strong_filename": False,
    },
]

_COMPILED_CATALOG: list[tuple[dict[str, Any], list[re.Pattern]]] = [
    (entry, [re.compile(p, re.IGNORECASE) for p in entry["patterns"]])
    for entry in TUNED_BASE_CATALOG
]

# 官方原始基础模型标识（这类不算「特调」）
_OFFICIAL_BASE_PATTERNS = [
    r"^sd[_\-\s]*xl[_\-\s]*base", r"sdxl[_\-\s]*base[_\-\s]*1", r"^sdxl\s*1\.0",
    r"^sd[_\-\s]*v1[-_]?5", r"^v1-5-pruned", r"^sd1\.5", r"^sd\s*1\.5",
    r"^flux\.?1[\s_\-]*(dev|schnell)", r"flux1-dev", r"flux1-schnell", r"black-forest-labs/flux",
    r"^flux\.?2[\s_\-]*(dev|d)\b", r"flux2[-_]dev",
    r"^flux\.2 klein",
    r"^z[_\-]?image", r"^qwen[_\-\s]?image", r"^qwen\s*2\.1", r"^qwen21",
    r"^anima([_\-\s]*(base|turbo))?", r"anima-base", r"^z_image_turbo", r"^z-image-turbo",
    r"^sd[_\-\s]*3([_\-\s]*(medium|large|5))?$", r"^sd3(\.5)?",
    r"^krea[\s_\-]*2(\s*raw|\s*turbo)?$", r"^moss[\s_\-]*image", r"^illustrious$",
    # NoobAI 视为社区特调底座，不在官方原始豁免列表中
]


def _norm_clean_model_name(val: str) -> str:
    s = str(val or "").strip().strip('"').strip("'")
    if not s:
        return ""
    # 保留 HuggingFace 仓库命名（如 circlestone-labs/Anima-Base-v1.0）的末段可读名
    s = s.replace("\\", "/").rstrip("/")
    base = s.split("/")[-1] if "/" in s else s
    base = re.sub(r"\.(safetensors|ckpt|pt|pth|gguf|bin)$", "", base, flags=re.IGNORECASE)
    return base.strip()


def _match_tuned_catalog(text: str, strong_filename_only: bool = False) -> dict[str, Any] | None:
    if not text:
        return None
    for entry, pats in _COMPILED_CATALOG:
        if strong_filename_only and not entry.get("strong_filename"):
            continue
        for pat in pats:
            if pat.search(text):
                # 特殊排序保护：autismmix_pony 在 autismmix_sdxl 之前已排好；anima_pencil 不会与 Anima 官方冲突
                return entry
    return None


def _is_official_base_text(text: str) -> bool:
    t = (text or "").strip().lower()
    if not t:
        return False
    for p in _OFFICIAL_BASE_PATTERNS:
        if re.search(p, t, re.IGNORECASE):
            return True
    # 官方标签大小写不敏感精确匹配（排除 Pony V7 / Pony 社区特调？Pony 本身也是社区特调 Checkpoint）
    from .profiles import CIVITAI_IMAGE_CATALOG
    for k in CIVITAI_IMAGE_CATALOG:
        if k.lower() == t and k.lower() not in ("pony",):
            return True
    return False


# ---------------- 独立底模哈希缓存（base_hash_cache.json） ----------------

_BHC_LOCK = threading.RLock()
_BHC_MEM: dict[str, Any] = {"path": None, "mtime_ns": None, "data": None}


def _bhc_path() -> str:
    return str(get_data_dir() / "base_hash_cache.json")


def _load_bhc() -> dict[str, Any]:
    fp = os.path.normcase(os.path.abspath(_bhc_path()))
    try:
        mt = os.stat(fp).st_mtime_ns
    except OSError:
        mt = None
    if _BHC_MEM["data"] is not None and _BHC_MEM.get("path") == fp and _BHC_MEM["mtime_ns"] == mt:
        return _BHC_MEM["data"]
    data: dict[str, Any] = {}
    if mt is not None:
        try:
            with open(fp, "r", encoding="utf-8") as f:
                raw = json.load(f)
            if isinstance(raw, dict):
                data = raw.get("items") if isinstance(raw.get("items"), dict) else {}
        except Exception:
            data = {}
    _BHC_MEM["path"] = fp
    _BHC_MEM["mtime_ns"] = mt
    _BHC_MEM["data"] = data
    return data


def _save_bhc(data: dict[str, Any]) -> None:
    fp = os.path.normcase(os.path.abspath(_bhc_path()))
    os.makedirs(os.path.dirname(fp), exist_ok=True)
    tmp = fp + f".tmp_{os.getpid()}_{threading.get_ident()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"version": 1, "items": data}, f, ensure_ascii=False, indent=2)
    os.replace(tmp, fp)
    try:
        _BHC_MEM["mtime_ns"] = os.stat(fp).st_mtime_ns
    except OSError:
        _BHC_MEM["mtime_ns"] = None
    _BHC_MEM["path"] = fp
    _BHC_MEM["data"] = data


def get_cached_base_hash(sha256: str) -> dict[str, Any] | None:
    """读取底模哈希反查缓存（正结果长期有效；未收录负结果有效期 24h，过期返回 None）。"""
    h = (sha256 or "").strip().lower()
    if not _HASH_RE.match(h):
        return None
    with _BHC_LOCK:
        data = _load_bhc()
        ent = data.get(h)
        if not isinstance(ent, dict):
            return None
        out = dict(ent)
        out["hash"] = h
        if out.get("status") == "not_found":
            age = time.time() - float(out.get("checked_at") or 0)
            if age > _NEGATIVE_TTL_SEC:
                return None
        return out


def extract_base_model_hash(raw_meta: dict[str, Any], parsed_meta: dict[str, Any] | None = None) -> str:
    """从内嵌元数据提取训练底模哈希（sshs_model_hash 优先，兼容 ss_base_model_hash）。"""
    pm = parsed_meta or {}
    for src in (raw_meta or {}, pm):
        for k in ("sshs_model_hash", "ss_base_model_hash", "base_model_hash"):
            v = src.get(k)
            if v is None:
                continue
            s = str(v).strip().lower()
            # 有的工具会写 "sha256:xxxx" 前缀
            if s.startswith("sha256:"):
                s = s.split(":", 1)[1].strip()
            if _HASH_RE.match(s):
                return s
    return ""


def lookup_base_model_hash(
    base_hash: str,
    model_path: str = "",
    force: bool = False,
) -> dict[str, Any]:
    """通过 CivitAI `/model-versions/by-hash/{sha}` 反查训练底模的 Checkpoint 全名。

    - 只写独立的 base_hash_cache.json，绝不写 LoRA 的 http 卡片缓存或 bindings.json。
    - 404 未收录写 24h 负缓存（force=True 可强制重试）；网络异常不缓存为未收录。
    - 若提供 model_path，反查写缓存后重算该文件的 train_base 一并返回给前端。
    """
    h = (base_hash or "").strip().lower()
    if h.startswith("sha256:"):
        h = h.split(":", 1)[1].strip()
    if not _HASH_RE.match(h):
        return {"ok": False, "found": False, "error": "底模哈希格式无效：需为 64 位十六进制 SHA-256"}

    # 若与模型自身文件哈希相同（例如误拿 LoRA 自身哈希查询），拒绝当作训练底模反查
    own_sha = ""
    if model_path:
        try:
            from .safetensors_io import get_cached_hashes
            ch = get_cached_hashes(model_path)
            if ch and ch.get("sha256"):
                own_sha = str(ch["sha256"]).lower()
        except Exception:
            pass
        if own_sha and h == own_sha:
            return {
                "ok": False, "found": False, "same_as_lora": True,
                "error": "该哈希与当前 LoRA 文件自身哈希相同（不是训练底模哈希），请检查元数据 sshs_model_hash 是否被误写",
            }

    if not force:
        cached = get_cached_base_hash(h)
        if cached is not None:
            entry = cached
            if entry.get("status") == "found":
                res: dict[str, Any] = {
                    "ok": True, "found": True, "from_cache": True,
                    "entry": entry,
                    "message": "命中本地底模反查缓存",
                }
            else:
                res = {
                    "ok": False, "found": False, "not_found": True, "from_cache": True,
                    "entry": entry,
                    "message": "CivitAI 未收录该底模哈希（24 小时缓存内未重复请求；可能为本地自融/私有底模）",
                }
            if model_path:
                tb_name, tb_info = compute_train_base_for_path(model_path)
                res["train_base"] = tb_name
                res["train_base_info"] = tb_info
            return res

    cfg = load_config()
    try:
        data, meta, errors, any_404 = _get_civitai_json(cfg, f"/model-versions/by-hash/{h}")
    except Exception as e:
        return {"ok": False, "found": False, "network_error": True, "error": f"查询请求异常：{type(e).__name__}（未缓存为未收录，可直接重试）"}

    if not data or not isinstance(data, dict):
        now = time.time()
        if any_404:
            entry = {
                "status": "not_found",
                "checked_at": now,
                "hash_short": h[:12],
            }
            with _BHC_LOCK:
                all_items = dict(_load_bhc())
                all_items[h] = entry
                _save_bhc(all_items)
            res = {
                "ok": False, "found": False, "not_found": True, "from_cache": False,
                "entry": entry,
                "message": "CivitAI 未收录该训练底模哈希（可能为本地自融/合并或未发布的私有底模）",
            }
        else:
            msg = "；".join(errors) if errors else "网络请求未返回有效结果（未缓存，请检查代理或网络后重试）"
            res = {
                "ok": False, "found": False, "network_error": True, "from_cache": False,
                "error": msg,
                "errors": errors,
                "message": "联网反查失败（网络或代理异常），结果未缓存，可直接重试",
            }
        if model_path:
            tb_name, tb_info = compute_train_base_for_path(model_path)
            res["train_base"] = tb_name
            res["train_base_info"] = tb_info
        return res

    # 命中模型版本
    m_info = data.get("model") if isinstance(data.get("model"), dict) else {}
    model_id = data.get("modelId") or m_info.get("id") or 0
    version_id = data.get("id") or 0
    model_name = str(m_info.get("name") or data.get("modelName") or "").strip()
    version_name = str(data.get("name") or "").strip()
    base_label = str(data.get("baseModel") or "").strip()
    model_type = str(m_info.get("type") or "").strip()
    web_base = str((meta or {}).get("web_base") or cfg.get("webBaseUrl") or "https://civitai.com").rstrip("/")
    web_url = f"{web_base}/models/{model_id}?modelVersionId={version_id}" if model_id else ""
    # 若版本名只是简单 "v1.0" 且与 model_name 不同，仍保留完整展示
    full_label = model_name if (not version_name or version_name.lower() in model_name.lower()) else f"{model_name} · {version_name}"

    entry = {
        "status": "found",
        "checked_at": time.time(),
        "model_name": model_name or f"模型 #{model_id}",
        "version_name": version_name,
        "full_label": full_label,
        "base_model": base_label,
        "model_id": model_id,
        "version_id": version_id,
        "model_type": model_type,
        "web_url": web_url,
        "source_label": (meta or {}).get("source_label") or "CivitAI",
    }
    with _BHC_LOCK:
        all_items = dict(_load_bhc())
        all_items[h] = entry
        _save_bhc(all_items)

    note = ""
    if model_type and model_type.lower() != "checkpoint":
        note = f"提示：CivitAI 上该哈希对应类型为 {model_type}（非标准 Checkpoint），请结合训练配置确认"

    res = {
        "ok": True,
        "found": True,
        "from_cache": False,
        "entry": entry,
        "note": note,
        "message": f"已通过训练底模哈希在 CivitAI 反查到：{full_label}",
    }
    if model_path:
        tb_name, tb_info = compute_train_base_for_path(model_path)
        res["train_base"] = tb_name
        res["train_base_info"] = tb_info
    return res


def compute_train_base_for_path(path: str) -> tuple[str, dict[str, Any]]:
    """供反查写缓存后无需全量 inspect 即可快速重算 train_base。"""
    from .annotations import get_annotation
    from .safetensors_io import read_header
    from .training import get_config_hints

    raw_meta: dict[str, Any] = {}
    parsed_meta: dict[str, Any] = {}
    ext = os.path.splitext(path)[1].lower()
    if ext == ".safetensors" and os.path.isfile(path):
        try:
            h = read_header(path)
            raw_meta = h["raw_metadata"]
            parsed_meta = h["parsed_metadata"]
        except Exception:
            pass
    try:
        cfg_hints = get_config_hints(path) if ext == ".safetensors" else {}
    except Exception:
        cfg_hints = {}
    ann = get_annotation(path)
    own_sha = ""
    try:
        from .safetensors_io import get_cached_hashes
        ch = get_cached_hashes(path)
        if ch:
            own_sha = ch.get("sha256") or ""
    except Exception:
        pass
    return resolve_train_base(
        raw_meta=raw_meta,
        parsed_meta=parsed_meta,
        config_hints=cfg_hints,
        file_path=path,
        arch_family="",
        manual_train_base=ann.get("train_base") or "",
        own_sha256=own_sha,
    )


def resolve_train_base(
    raw_meta: dict[str, Any],
    parsed_meta: dict[str, Any],
    config_hints: dict[str, Any],
    file_path: str,
    arch_family: str = "",
    manual_train_base: str = "",
    own_sha256: str = "",
) -> tuple[str, dict[str, Any]]:
    """计算训练基底（train_base）与详细判定依据，返回 (train_base字符串, info字典)。"""
    rm = raw_meta or {}
    pm = parsed_meta or {}

    sd_model_raw = pm.get("ss_sd_model_name") if pm.get("ss_sd_model_name") is not None else rm.get("ss_sd_model_name")
    sd_model_str = str(sd_model_raw).strip() if sd_model_raw is not None else ""
    sd_model_clean = _norm_clean_model_name(sd_model_str)

    cfg_base_raw = (config_hints or {}).get("base_model") or ""
    cfg_base_str = str(cfg_base_raw).strip() if cfg_base_raw else ""
    cfg_base_clean = _norm_clean_model_name(cfg_base_str)

    cand_hash = extract_base_model_hash(rm, pm)
    if cand_hash and own_sha256 and cand_hash == own_sha256.lower():
        cand_hash = ""

    # 组装完整 info 基础字段
    info: dict[str, Any] = {
        "name": "",
        "full_label": "",
        "version_label": "",
        "based_on": "",
        "source": "unknown",
        "source_label": "未识别",
        "confidence": "none",
        "is_special": False,           # 是否特调/微调底座（False 表示官方原始底座或未识别）
        "is_manual": False,
        "evidence": [],
        "raw_sd_model_name": sd_model_str,
        "config_base_model": cfg_base_str,
        "model_hash": cand_hash,       # 可用于反查的 sshs_model_hash（不含 LoRA 自身哈希）
        "hash_short": cand_hash[:12] if cand_hash else "",
        "lookup_cached": None,         # 缓存中的底模反查结果（若有）
        "web_url": "",
        "model_id": 0,
        "version_id": 0,
        "model_type": "",
        "base_model_tag": "",
    }

    # 0. 先看底模哈希反查缓存是否命中（供 info 展示与第 2 优先级使用）
    hash_entry = get_cached_base_hash(cand_hash) if cand_hash else None
    if hash_entry and hash_entry.get("status") == "found":
        info["lookup_cached"] = {
            "model_name": hash_entry.get("model_name", ""),
            "version_name": hash_entry.get("version_name", ""),
            "full_label": hash_entry.get("full_label", ""),
            "web_url": hash_entry.get("web_url", ""),
            "model_id": hash_entry.get("model_id", 0),
            "version_id": hash_entry.get("version_id", 0),
            "model_type": hash_entry.get("model_type", ""),
            "base_model": hash_entry.get("base_model", ""),
        }
    elif hash_entry and hash_entry.get("status") == "not_found":
        info["lookup_cached"] = {"not_found": True, "checked_at": hash_entry.get("checked_at", 0)}

    # 1. 最高优先级：用户手动指定
    mt = (manual_train_base or "").strip()
    if mt:
        cat = _match_tuned_catalog(mt)
        is_off = _is_official_base_text(mt)
        info.update({
            "name": mt,
            "full_label": mt,
            "source": "manual",
            "source_label": "手动指定",
            "confidence": "manual",
            "is_special": bool(cat) or not is_off,
            "is_manual": True,
            "based_on": (cat or {}).get("based_on", ""),
        })
        info["evidence"].append(f"用户手动指定训练基底为「{mt}」（保存在本地标注，不改动模型文件）")
        if sd_model_clean and sd_model_clean.lower() not in mt.lower():
            info["evidence"].append(f"补充参考：内嵌 ss_sd_model_name 记录为「{sd_model_str}」")
        return mt, info

    # 2. 底模哈希反查缓存命中
    if hash_entry and hash_entry.get("status") == "found":
        mn = str(hash_entry.get("model_name") or "").strip()
        vn = str(hash_entry.get("version_name") or "").strip()
        full_lbl = str(hash_entry.get("full_label") or mn)
        cat = _match_tuned_catalog(mn + " " + vn)
        info.update({
            "name": mn or full_lbl,
            "full_label": full_lbl,
            "version_label": vn,
            "based_on": (cat or {}).get("based_on", "") or str(hash_entry.get("base_model") or ""),
            "source": "hash_lookup",
            "source_label": "底模哈希反查确认",
            "confidence": "high",
            "is_special": True,
            "web_url": str(hash_entry.get("web_url") or ""),
            "model_id": int(hash_entry.get("model_id") or 0),
            "version_id": int(hash_entry.get("version_id") or 0),
            "model_type": str(hash_entry.get("model_type") or ""),
            "base_model_tag": str(hash_entry.get("base_model") or ""),
        })
        info["evidence"].append(f"内嵌训练底模哈希（sshs_model_hash: {cand_hash[:16]}…）经 CivitAI 反查确认对应：{full_lbl}")
        if hash_entry.get("base_model"):
            info["evidence"].append(f"CivitAI 标注的底模类型标签：{hash_entry['base_model']}")
        mtype = str(hash_entry.get("model_type") or "")
        if mtype and mtype.lower() != "checkpoint":
            info["evidence"].append(f"注意：CivitAI 上该哈希所属类型为 {mtype}（非标准 Checkpoint），请结合训练配置核对")
        if sd_model_clean and sd_model_clean.lower() not in mn.lower():
            info["evidence"].append(f"旁证：内嵌 ss_sd_model_name = 「{sd_model_str}」")
        return info["name"], info

    # 3. 旁车配置底模路径 / 名称
    if cfg_base_clean:
        cat = _match_tuned_catalog(cfg_base_str) or _match_tuned_catalog(cfg_base_clean)
        if cat:
            name = cat["name"]
            is_special = True
            based_on = cat["based_on"]
            info["evidence"].append(f"旁车训练配置文件声明底模「{cfg_base_clean}」，命中内置特调库：{name}（衍生自 {based_on}）")
        elif _is_official_base_text(cfg_base_clean):
            name = cfg_base_clean
            is_special = False
            based_on = ""
            info["evidence"].append(f"旁车训练配置文件声明的底模为官方原始基础模型：{cfg_base_clean}（非特调底座）")
        else:
            name = cfg_base_clean
            is_special = True
            based_on = ""
            info["evidence"].append(f"旁车训练配置文件声明底模文件/仓库为「{cfg_base_clean}」，非官方原始底模命名，推定为自定义/微调合并特调底模")
        info.update({
            "name": name,
            "full_label": name,
            "based_on": based_on,
            "source": "config",
            "source_label": "旁车训练配置",
            "confidence": "high" if cat else "medium",
            "is_special": is_special,
        })
        if sd_model_clean and sd_model_clean.lower() not in cfg_base_clean.lower() and cfg_base_clean.lower() not in sd_model_clean.lower():
            info["evidence"].append(f"注意：内嵌 ss_sd_model_name 记录为「{sd_model_clean}」，与旁车配置底模名称不同（此处优先展示旁车配置）")
        if cand_hash:
            info["evidence"].append(f"内嵌含训练底模哈希 {cand_hash[:12]}…，可点击「底模哈希反查」在 CivitAI 核实精确版本")
        return name, info

    # 4. 内嵌 ss_sd_model_name
    if sd_model_clean:
        cat = _match_tuned_catalog(sd_model_str) or _match_tuned_catalog(sd_model_clean)
        if cat:
            name = cat["name"]
            # 从原文件名里提取简短版本尾缀（如 v110 / v4.0 / v14），补充展示在完整标签
            vm = re.search(r"[_\-\s](v\d+(?:\.\d+)?)(?:[_\-\s\.]|$)", sd_model_clean, re.IGNORECASE)
            vtag = vm.group(1) if vm else ""
            full_lbl = f"{name}（{vtag}）" if vtag and vtag.lower() not in name.lower() else name
            info.update({
                "name": name,
                "full_label": full_lbl,
                "version_label": vtag,
                "based_on": cat["based_on"],
                "source": "stated_sd_name",
                "source_label": "内嵌底模文件名",
                "confidence": "high",
                "is_special": True,
            })
            info["evidence"].append(f"内嵌 ss_sd_model_name = 「{sd_model_str}」，匹配内置特调库「{name}」（衍生自 {cat['based_on']}）")
        elif _is_official_base_text(sd_model_clean):
            name = sd_model_clean
            info.update({
                "name": name,
                "full_label": name,
                "source": "stated_sd_name",
                "source_label": "内嵌底模文件名",
                "confidence": "medium",
                "is_special": False,
            })
            info["evidence"].append(f"内嵌 ss_sd_model_name = 「{sd_model_str}」，属于官方原始基础底模（未识别为社区特调底座）")
        else:
            # 未命中库但也不是已知官方原始名：如实展示文件名，标注为疑似特调/自定义合并底模
            name = sd_model_clean
            info.update({
                "name": name,
                "full_label": name,
                "source": "stated_sd_name",
                "source_label": "内嵌底模文件名",
                "confidence": "medium",
                "is_special": True,
            })
            info["evidence"].append(f"内嵌 ss_sd_model_name = 「{sd_model_str}」，非官方原始底座命名，为特定微调/合并 Checkpoint（特调基底）")
        if cand_hash:
            info["evidence"].append(f"内嵌含训练底模哈希 sshs_model_hash（{cand_hash[:12]}…），可点击「反查特调全名」确认 CivitAI 精确版本")
        elif info["is_special"]:
            info["evidence"].append("内嵌未记录 sshs_model_hash，无法按哈希精确反查，可手动编辑修正")
        return name, info

    # 5. 内置特调库 + 文件名弱提示（仅高特异性词，且明确标注为低置信推断）
    base_name_only = os.path.basename(file_path or "")
    fn_cat = _match_tuned_catalog(base_name_only, strong_filename_only=True)
    if fn_cat:
        name = fn_cat["name"]
        info.update({
            "name": name,
            "full_label": name,
            "based_on": fn_cat["based_on"],
            "source": "filename_hint",
            "source_label": "文件名弱提示",
            "confidence": "low",
            "is_special": True,
        })
        info["evidence"].append(f"内嵌未写 ss_sd_model_name；仅依据 LoRA 文件名「{base_name_only}」中的特征词弱推测可能训练于 {name}（建议手动确认或哈希反查）")
        if cand_hash:
            info["evidence"].append(f"内嵌存在训练底模哈希（{cand_hash[:12]}…），可点击「底模哈希反查」获得确定结果")
        return name, info

    # 6. 未识别
    if cand_hash:
        info["evidence"].append(f"内嵌未写 ss_sd_model_name，但存在训练底模哈希 sshs_model_hash（{cand_hash[:12]}…），可点击「反查特调全名」查询对应 Checkpoint")
    else:
        info["evidence"].append("内嵌元数据与旁车配置均未记录训练底模名称或哈希，可点击右上角手动填写训练基底名称")
    return "", info
