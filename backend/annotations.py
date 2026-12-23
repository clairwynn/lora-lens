"""本地个人标注记忆：LoRA 用途分类、手动指定底模家族、手动关联的训练配置文件。

只保存在应用数据目录 annotations.json，绝不修改模型文件本身。
"""

from __future__ import annotations

import json
import os
import threading
import time
from typing import Any

from .config import get_data_dir

_LOCK = threading.RLock()
_UNSET = object()


def _norm_key(path: str) -> str:
    return os.path.normcase(os.path.abspath(os.path.expanduser(path)))


def _file_path() -> str:
    return str(get_data_dir() / "annotations.json")


_MEM_CACHE: dict[str, Any] = {"path": None, "mtime_ns": None, "data": None}


def _load_all() -> dict[str, Any]:
    fp = os.path.normcase(os.path.abspath(_file_path()))
    try:
        st = os.stat(fp)
        mtime_ns = st.st_mtime_ns
    except OSError:
        mtime_ns = None
    if _MEM_CACHE["data"] is not None and _MEM_CACHE.get("path") == fp and _MEM_CACHE["mtime_ns"] == mtime_ns:
        return _MEM_CACHE["data"]
    if mtime_ns is None or not os.path.isfile(fp):
        _MEM_CACHE["path"] = fp
        _MEM_CACHE["mtime_ns"] = None
        _MEM_CACHE["data"] = {"items": {}}
        return _MEM_CACHE["data"]
    try:
        with open(fp, "r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, dict) and isinstance(data.get("items"), dict):
            _MEM_CACHE["path"] = fp
            _MEM_CACHE["mtime_ns"] = mtime_ns
            _MEM_CACHE["data"] = data
            return data
    except Exception:
        pass
    _MEM_CACHE["path"] = fp
    _MEM_CACHE["mtime_ns"] = None
    _MEM_CACHE["data"] = {"items": {}}
    return _MEM_CACHE["data"]


def _save_all(data: dict[str, Any]) -> None:
    fp_norm = os.path.normcase(os.path.abspath(_file_path()))
    os.makedirs(os.path.dirname(fp_norm), exist_ok=True)
    tmp = fp_norm + f".tmp_{os.getpid()}_{threading.get_ident()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, fp_norm)
    try:
        _MEM_CACHE["mtime_ns"] = os.stat(fp_norm).st_mtime_ns
    except OSError:
        _MEM_CACHE["mtime_ns"] = None
    _MEM_CACHE["path"] = fp_norm
    _MEM_CACHE["data"] = data


def get_annotation(path: str) -> dict[str, Any]:
    if not path:
        return {}
    with _LOCK:
        data = _load_all()
        item = data.get("items", {}).get(_norm_key(path), {})
        return dict(item) if isinstance(item, dict) else {}


def get_all_annotations() -> dict[str, dict[str, Any]]:
    with _LOCK:
        data = _load_all()
        items = data.get("items", {})
        return {k: dict(v) for k, v in items.items() if isinstance(v, dict)}


def update_annotation(
    path: str,
    category: Any = _UNSET,
    base_family: Any = _UNSET,
    config_file: Any = _UNSET,
    train_base: Any = _UNSET,
) -> dict[str, Any]:
    """更新指定模型的本地标注；未传入的字段保持不变，传入空字符串/None 表示清除该项覆盖。"""
    if not path:
        raise ValueError("缺少文件路径")
    key = _norm_key(path)
    with _LOCK:
        data = _load_all()
        items = data.setdefault("items", {})
        cur = dict(items.get(key) or {})

        if category is not _UNSET:
            val = str(category or "").strip()
            if val and val != "未分类":
                cur["category"] = val
            else:
                # 显式传「未分类」代表用户手动指定为未分类（区别于从未分类覆盖）
                if val == "未分类":
                    cur["category"] = val
                else:
                    cur.pop("category", None)

        if base_family is not _UNSET:
            val = str(base_family or "").strip()
            if val:
                cur["base_family"] = val
            else:
                cur.pop("base_family", None)

        if train_base is not _UNSET:
            val = str(train_base or "").strip()
            if val:
                cur["train_base"] = val[:160]
            else:
                cur.pop("train_base", None)

        if config_file is not _UNSET:
            val = str(config_file or "").strip()
            if val == "none":
                cur["config_file"] = "none"
            elif val:
                val = os.path.abspath(os.path.expanduser(val))
                cur["config_file"] = val
            else:
                cur.pop("config_file", None)

        if cur.get("category") or cur.get("base_family") or cur.get("config_file") or cur.get("train_base"):
            cur["updated_at"] = time.time()
            items[key] = cur
        else:
            items.pop(key, None)
        _save_all(data)
        return dict(cur)
