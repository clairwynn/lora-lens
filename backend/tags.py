"""训练标签频率与覆盖率聚合、触发词候选推断、黑白名单过滤。"""

from __future__ import annotations

import json
import os
import re
from typing import Any

from .config import load_config


def _parse_maybe_json(val: Any) -> Any:
    if isinstance(val, str):
        s = val.strip()
        if s and s[0] in "{[":
            try:
                return json.loads(s)
            except Exception:
                # 某些工具会把 JSON 字符串再次转义编码
                try:
                    twice = json.loads(f'"{s}"') if not s.startswith('"') else None
                    if isinstance(twice, str):
                        return json.loads(twice)
                except Exception:
                    pass
    return val


def parse_tag_frequency(raw_meta: dict[str, Any], parsed_meta: dict[str, Any]) -> dict[str, dict[str, int]]:
    raw_val = raw_meta.get("ss_tag_frequency")
    data = _parse_maybe_json(raw_val)
    if not isinstance(data, dict):
        data = _parse_maybe_json(parsed_meta.get("ss_tag_frequency"))
    if not isinstance(data, dict):
        return {}

    # 判断是 {folder: {tag: count}} 还是扁平 {tag: count}
    out: dict[str, dict[str, int]] = {}
    sample_vals = [v for v in list(data.values())[:10]]
    if sample_vals and all(isinstance(v, dict) for v in sample_vals):
        for folder, tag_map in data.items():
            if isinstance(tag_map, dict):
                clean: dict[str, int] = {}
                for t, c in tag_map.items():
                    try:
                        ci = int(c)
                    except Exception:
                        continue
                    ts = str(t).strip()
                    if ts and ci > 0:
                        clean[ts] = ci
                if clean:
                    out[str(folder)] = clean
    else:
        flat: dict[str, int] = {}
        for t, c in data.items():
            try:
                ci = int(c)
            except Exception:
                continue
            ts = str(t).strip()
            if ts and ci > 0:
                flat[ts] = ci
        if flat:
            out["(训练标签汇总)"] = flat
    return out


_SEP_SPLIT_RE = re.compile(r"[,，、;；|。\r\n]+")
_CJK_CHAR_RE = re.compile(r"[\u3400-\u9fff]")
_VALID_TOKEN_CHAR_RE = re.compile(r"[0-9A-Za-z\u3400-\u9fff]")


def _clean_tag_piece(s: str) -> str:
    s = str(s or "").strip()
    if len(s) >= 2 and s[0] == '"' and s[-1] == '"':
        s = s[1:-1].strip()
    return " ".join(s.split())


def _split_tag_tokens(tag: str) -> list[str]:
    """把复合标签词频 key 拆分为独立词元：
    - 先按中英文逗号、顿号、分号、竖线、换行、中文句号切分（不切英文句点，保护小数与版本号）；
    - 含汉字的片段再按空格拆分短词，无空格中文短语保留整体；
    - 纯英文自然语言短语不按空格硬拆单词（保留完整短语），下划线保留在词元内供原格式复制；
    - 同一原始 key 内按词元去重，并过滤纯符号碎片。
    """
    raw = str(tag or "").strip()
    if not raw:
        return []
    out: list[str] = []
    for piece in _SEP_SPLIT_RE.split(raw):
        cleaned = _clean_tag_piece(piece)
        if not cleaned or not _VALID_TOKEN_CHAR_RE.search(cleaned):
            continue
        if _CJK_CHAR_RE.search(cleaned):
            for sub in re.split(r"\s+", cleaned):
                sub = sub.strip()
                if sub and _VALID_TOKEN_CHAR_RE.search(sub):
                    out.append(sub)
        else:
            out.append(cleaned)
    return list(dict.fromkeys(out))


def _basename(p: str) -> str:
    p = p.replace("\\", "/").rstrip("/")
    return p.split("/")[-1]


def _to_int_safe(v: Any, default: int = 1) -> int:
    try:
        if v is None or v == "":
            return default
        return int(float(v))
    except (TypeError, ValueError):
        return default


def get_folder_repeats(raw_meta: dict[str, Any], parsed_meta: dict[str, Any]) -> dict[str, int]:
    """从 ss_dataset_dirs / ss_datasets 提取各训练文件夹的 repeat 重复次数，键包含原名与 basename。"""
    result: dict[str, int] = {}

    def put(key: str, rep: int) -> None:
        rep = max(1, rep)
        result[key] = rep
        result[_basename(key)] = rep

    data = _parse_maybe_json(raw_meta.get("ss_dataset_dirs")) or _parse_maybe_json(parsed_meta.get("ss_dataset_dirs"))
    if isinstance(data, dict):
        for folder, info in data.items():
            if isinstance(info, dict):
                rep = _to_int_safe(info.get("n_repeats", info.get("repeat", info.get("num_repeats", 1))), 1)
                put(str(folder), rep)
    elif isinstance(data, list):
        for item in data:
            if isinstance(item, dict):
                p = str(item.get("path") or item.get("dir") or item.get("folder") or "")
                if p:
                    rep = _to_int_safe(item.get("n_repeats", item.get("repeat", item.get("num_repeats", 1))), 1)
                    put(p, rep)

    ds_list = _parse_maybe_json(raw_meta.get("ss_datasets")) or _parse_maybe_json(parsed_meta.get("ss_datasets"))
    if isinstance(ds_list, list):
        for d in ds_list:
            if isinstance(d, dict):
                p = str(d.get("dir") or d.get("path") or "")
                if p:
                    rep = _to_int_safe(d.get("num_repeats", d.get("n_repeats", d.get("repeat", 1))), 1)
                    put(p, rep)
    return result


def get_folder_img_counts(raw_meta: dict[str, Any], parsed_meta: dict[str, Any]) -> dict[str, int]:
    """从 ss_dataset_dirs / ss_datasets 提取各训练文件夹的图片数，键包含原名与文件夹 basename 便于匹配。"""
    result: dict[str, int] = {}
    data = _parse_maybe_json(raw_meta.get("ss_dataset_dirs")) or _parse_maybe_json(parsed_meta.get("ss_dataset_dirs"))
    if isinstance(data, dict):
        for folder, info in data.items():
            if isinstance(info, dict) and "img_count" in info:
                try:
                    cnt = int(info["img_count"])
                except Exception:
                    continue
                if cnt > 0:
                    result[str(folder)] = cnt
                    result[_basename(str(folder))] = cnt

    ds_list = _parse_maybe_json(raw_meta.get("ss_datasets")) or _parse_maybe_json(parsed_meta.get("ss_datasets"))
    if isinstance(ds_list, list):
        for d in ds_list:
            if isinstance(d, dict) and "img_count" in d:
                try:
                    cnt = int(d["img_count"])
                except Exception:
                    continue
                if cnt > 0:
                    key = str(d.get("dir", d.get("path", len(result))))
                    result[key] = cnt
                    result[_basename(key)] = cnt
    return result


def build_blacklist_matcher(patterns_str: str, method: str, enabled: bool):
    terms = [t.strip().lower() for t in re.split(r"[,，\n]+", patterns_str or "") if t.strip()]
    warnings: list[str] = []
    regexes = []
    if enabled and method == "regex":
        for t in terms:
            try:
                regexes.append(re.compile(t, re.IGNORECASE))
            except re.error as e:
                warnings.append(f"无效正则表达式「{t}」：{e}（已忽略该条）")

    term_set = set(terms)

    def is_blacklisted(tag: str) -> bool:
        if not enabled or not terms:
            return False
        tl = tag.lower()
        if method == "exact":
            return tl in term_set
        if method == "regex":
            return any(r.search(tag) is not None for r in regexes)
        # 默认 partial 部分包含匹配
        return any(t in tl for t in terms)

    return is_blacklisted, warnings


def analyze_tags(
    raw_meta: dict[str, Any],
    parsed_meta: dict[str, Any],
    cfg: dict[str, Any] | None = None,
) -> dict[str, Any]:
    cfg = cfg or load_config()
    tf = parse_tag_frequency(raw_meta, parsed_meta)
    img_counts = get_folder_img_counts(raw_meta, parsed_meta)
    folder_reps = get_folder_repeats(raw_meta, parsed_meta)

    def folder_img_count(folder: str) -> int | None:
        if folder in img_counts:
            return img_counts[folder]
        b = _basename(folder)
        return img_counts.get(b)

    def folder_rep(folder: str) -> int:
        return folder_reps.get(folder, folder_reps.get(_basename(folder), 1))

    # 聚合全部标签
    tag_counts: dict[str, int] = {}
    tag_folder_counts: dict[str, dict[str, int]] = {}
    for folder, tag_map in tf.items():
        for tag, cnt in tag_map.items():
            tag_counts[tag] = tag_counts.get(tag, 0) + cnt
            tag_folder_counts.setdefault(tag, {})[folder] = cnt

    matcher, warnings = build_blacklist_matcher(
        cfg.get("blacklist", ""),
        cfg.get("blacklistMethod", "partial"),
        bool(cfg.get("blacklistEnabled", True)),
    )
    threshold = float(cfg.get("coverageThreshold", 80)) / 100.0

    items: list[dict[str, Any]] = []
    for tag, total_count in tag_counts.items():
        per_folder = tag_folder_counts[tag]
        coverages: list[float] = []
        for f, c in per_folder.items():
            ic = folder_img_count(f)
            if ic and ic > 0:
                # 有些 tag 在同一图被算多次? 一般不会超过 1，截断到 1.0
                coverages.append(min(1.0, c / ic))
        max_cov = max(coverages) if coverages else None
        is_bl = matcher(tag)
        # 触发词候选：非黑名单 + (有覆盖率数据且最高覆盖率 >= 阈值；无覆盖率数据则暂不标候选，由频率排序补充)
        is_candidate = (not is_bl) and (max_cov is not None and max_cov >= threshold)
        items.append({
            "tag": tag,
            "count": total_count,
            "coverage": round(max_cov * 100, 1) if max_cov is not None else None,
            "folders": len(per_folder),
            "blacklisted": is_bl,
            "candidate": is_candidate,
            "per_folder": per_folder,
            "repeat_weighted_count": sum(c * folder_rep(f) for f, c in per_folder.items()),
        })

    # 默认按次数降序返回（前端可即时切换按覆盖率排序）
    items.sort(key=lambda x: (-x["count"], x["tag"]))
    items = items[:6000]

    # 复合标签词频自动拆分聚合（同一原始 key 内词元去重后累加，子集内跨 key 合并）
    has_composite_keys = False
    split_counts: dict[str, int] = {}
    split_pf: dict[str, dict[str, int]] = {}
    for folder, tag_map in tf.items():
        for raw_tag, cnt in tag_map.items():
            toks = _split_tag_tokens(raw_tag)
            if len(toks) > 1 or (toks and toks[0] != raw_tag):
                has_composite_keys = True
            for tok in toks:
                split_counts[tok] = split_counts.get(tok, 0) + cnt
                pf = split_pf.setdefault(tok, {})
                pf[folder] = pf.get(folder, 0) + cnt

    items_split: list[dict[str, Any]] = []
    for tag, total_count in split_counts.items():
        per_folder = split_pf[tag]
        coverages = []
        for f, c in per_folder.items():
            ic = folder_img_count(f)
            if ic and ic > 0:
                coverages.append(min(1.0, c / ic))
        max_cov = max(coverages) if coverages else None
        is_bl = matcher(tag)
        items_split.append({
            "tag": tag,
            "count": total_count,
            "coverage": round(max_cov * 100, 1) if max_cov is not None else None,
            "folders": len(per_folder),
            "blacklisted": is_bl,
            "candidate": (not is_bl) and (max_cov is not None and max_cov >= threshold),
            "per_folder": per_folder,
            "repeat_weighted_count": sum(c * folder_rep(f) for f, c in per_folder.items()),
        })
    items_split.sort(key=lambda x: (-x["count"], x["tag"]))
    items_split = items_split[:6000]

    # 默认建议提示词（Top N 非黑名单标签；优先展示覆盖率高置信候选，其余按频次补足）
    top_n = int(cfg.get("suggestedPromptCount", 20) or 20)
    non_bl = [it for it in items if not it["blacklisted"]]
    candidates_first = [it["tag"] for it in non_bl if it["candidate"]]
    freq_fallback = [it["tag"] for it in non_bl if not it["candidate"]]
    suggested_tags = (candidates_first + freq_fallback)[:top_n]

    # 文件夹列表
    folders_list = []
    for folder, tag_map in tf.items():
        folders_list.append({
            "folder": folder,
            "basename": _basename(folder),
            "img_count": folder_img_count(folder),
            "repeat": folder_rep(folder),
            "unique_tags": len(tag_map),
        })

    bl_count = sum(1 for it in items if it["blacklisted"])
    cand_count = sum(1 for it in items if it["candidate"])

    return {
        "has_tag_frequency": len(items) > 0,
        "total_unique_tags": len(items),
        "blacklisted_count": bl_count,
        "candidate_count": cand_count,
        "threshold": cfg.get("coverageThreshold", 80),
        "blacklist_enabled": bool(cfg.get("blacklistEnabled", True)),
        "suggested_tags": suggested_tags,
        "suggested_prompt": ", ".join(suggested_tags),
        "items": items,
        "items_split": items_split,
        "has_composite_keys": has_composite_keys,
        "total_unique_split_tags": len(items_split),
        "folders": folders_list,
        "warnings": warnings,
    }
