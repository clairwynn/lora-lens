"""本地文件操作：目录扫描、同名预览图与同名 .txt 联动、缩略图缓存、汇总导出。"""

from __future__ import annotations

import csv
import io
import json
import os
import re
from collections import OrderedDict
from pathlib import Path
from typing import Any

from PIL import Image, ImageOps

MODEL_EXTS = {".safetensors", ".gguf"}
IMAGE_EXTS = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"]
MIME_MAP = {
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".webp": "image/webp", ".gif": "image/gif", ".bmp": "image/bmp",
}

_THUMB_CACHE: OrderedDict[Any, tuple[bytes, str]] = OrderedDict()
_THUMB_CACHE_MAX = 300


def _natural_key(s: str):
    parts = re.split(r"(\d+)", s.lower())
    return [int(p) if p.isdigit() else p for p in parts]


def scan_folder(folder: str, recursive: bool = True, max_files: int = 5000) -> dict[str, Any]:
    folder = os.path.abspath(os.path.expanduser(folder))
    if not os.path.exists(folder):
        raise ValueError(f"路径不存在：{folder}")
    if os.path.isfile(folder):
        if os.path.splitext(folder)[1].lower() in MODEL_EXTS:
            return {"files": [folder], "truncated": False, "count": 1}
        raise ValueError("所选文件不是 .safetensors 或 .gguf 模型文件")

    found: list[str] = []
    truncated = False
    if recursive:
        for root, dirs, files in os.walk(folder):
            # 跳过隐藏目录和常见缓存/临时目录
            dirs[:] = sorted(
                [d for d in dirs if not d.startswith(".") and d not in ("node_modules", "__pycache__")],
                key=_natural_key,
            )
            for fn in sorted(files, key=_natural_key):
                if fn.startswith(".") or fn.endswith(".bak"):
                    continue
                ext = os.path.splitext(fn)[1].lower()
                if ext in MODEL_EXTS:
                    found.append(os.path.join(root, fn))
                    if len(found) >= max_files:
                        truncated = True
                        break
            if truncated:
                break
    else:
        for fn in sorted(os.listdir(folder), key=_natural_key):
            fp = os.path.join(folder, fn)
            if os.path.isfile(fp) and not fn.startswith(".") and os.path.splitext(fn)[1].lower() in MODEL_EXTS:
                found.append(fp)
                if len(found) >= max_files:
                    truncated = True
                    break

    return {"files": found, "truncated": truncated, "count": len(found)}


def find_companion_image(model_path: str) -> str | None:
    stem, _ = os.path.splitext(model_path)
    dirname = os.path.dirname(stem)
    if not os.path.isdir(dirname):
        return None
    base_lower = os.path.basename(stem).lower()
    try:
        entries = os.listdir(dirname)
    except OSError:
        return None
    # 映射 (小写主文件名, 扩展名) -> 完整路径，优先同大小写 stem
    by_key: dict[tuple[str, str], str] = {}
    for fn in entries:
        ext = os.path.splitext(fn)[1].lower()
        if ext in IMAGE_EXTS:
            key = (os.path.splitext(fn)[0].lower(), ext)
            if key not in by_key or os.path.splitext(fn)[0] == os.path.basename(stem):
                by_key[key] = os.path.join(dirname, fn)
    for ext in IMAGE_EXTS:
        p = by_key.get((base_lower, ext))
        if p and os.path.isfile(p):
            return p
    return None


def txt_path_for_model(model_path: str) -> str:
    return os.path.splitext(model_path)[0] + ".txt"


def read_txt_for_model(model_path: str) -> dict[str, Any]:
    tp = txt_path_for_model(model_path)
    if not os.path.isfile(tp):
        return {"txt_exists": False, "txt_path": tp, "txt_content": "", "encoding": None}
    with open(tp, "rb") as f:
        raw = f.read()
    for enc in ("utf-8-sig", "utf-8", "gbk"):
        try:
            text = raw.decode(enc)
            return {
                "txt_exists": True,
                "txt_path": tp,
                "txt_content": text.replace("\r\n", "\n"),
                "encoding": enc,
            }
        except UnicodeDecodeError:
            continue
    return {
        "txt_exists": True,
        "txt_path": tp,
        "txt_content": raw.decode("utf-8", errors="replace").replace("\r\n", "\n"),
        "encoding": "replace",
    }


def write_txt_for_model(model_path: str, content: str) -> dict[str, Any]:
    tp = txt_path_for_model(model_path)
    data = (content or "").replace("\r\n", "\n").encode("utf-8")
    tmp = tp + f".lens_tmp_{os.getpid()}"
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, tp)
    return {"ok": True, "txt_path": tp, "txt_exists": True, "size": len(data)}


def get_local_image_bytes(image_path: str, max_side: int = 0) -> tuple[bytes, str]:
    """读取本地图片，按需生成缩略图（带内存 LRU 缓存）。"""
    ext = os.path.splitext(image_path)[1].lower()
    if ext not in MIME_MAP:
        raise ValueError("不支持的图片格式")
    if not os.path.isfile(image_path):
        raise FileNotFoundError("图片不存在")
    # 原图与动图 GIF 不写入内存 LRU：避免多张数 MB~数十 MB 原图常驻内存（数百 MB~GB 级）并挤掉高频缩略图；
    # 浏览器端已通过 URL 上的图片 mtime 参数与 HTTP 缓存头缓存原图，本地读取开销极小。
    cacheable = max_side > 0 and ext != ".gif"
    st = os.stat(image_path)
    cache_key = (os.path.normcase(image_path), st.st_mtime_ns, st.st_size, max_side)
    if cacheable and cache_key in _THUMB_CACHE:
        _THUMB_CACHE.move_to_end(cache_key)
        return _THUMB_CACHE[cache_key]

    if max_side <= 0 or ext == ".gif":
        with open(image_path, "rb") as f:
            result = (f.read(), MIME_MAP[ext])
        return result
    else:
        with Image.open(image_path) as im:
            im = ImageOps.exif_transpose(im)
            im.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
            if im.mode not in ("RGB", "RGBA"):
                im = im.convert("RGB")
            buf = io.BytesIO()
            if im.mode == "RGBA":
                # 检查是否真的带透明像素，否则用 JPEG 大幅减小体积
                extrema = im.getchannel("A").getextrema()
                if extrema[0] < 255:
                    im.save(buf, format="PNG", optimize=True)
                    result = (buf.getvalue(), "image/png")
                else:
                    im.convert("RGB").save(buf, format="JPEG", quality=86)
                    result = (buf.getvalue(), "image/jpeg")
            else:
                im.save(buf, format="JPEG", quality=86)
                result = (buf.getvalue(), "image/jpeg")

    _THUMB_CACHE[cache_key] = result
    while len(_THUMB_CACHE) > _THUMB_CACHE_MAX:
        _THUMB_CACHE.popitem(last=False)
    return result


SUMMARY_COLUMNS: dict[str, str] = {
    "file_name": "文件名",
    "file_path": "文件路径",
    "format": "格式",
    "file_size_mb": "文件大小(MB)",
    "base_family": "底模标签",
    "train_base": "训练基底（特调）",
    "stated_base": "元数据底模字段",
    "network_type": "网络类型",
    "rank": "Rank (张量推断)",
    "rank_from_meta": "Dim (元数据)",
    "alpha": "Alpha",
    "model_name": "模型名称",
    "resolution": "训练分辨率",
    "learning_rate": "学习率",
    "unet_lr": "UNet 学习率",
    "text_encoder_lr": "文本编码器学习率",
    "optimizer": "优化器",
    "lr_scheduler": "LR 调度器",
    "num_epochs": "训练轮数",
    "max_train_steps": "最大训练步数",
    "batch_size": "Batch Size",
    "metadata_triggers": "作者记录触发词",
    "top_tags": "高频标签 Top 10",
    "civitai_name": "CivitAI 模型名称",
    "civitai_trained_words": "CivitAI 官方触发词",
    "civitai_url": "CivitAI 链接",
    "sha256": "SHA-256",
}


def export_summary(rows: list[dict[str, Any]], fmt: str, dest_path: str, columns: list[str] | None = None) -> dict[str, Any]:
    cols = [c for c in (columns or list(SUMMARY_COLUMNS.keys())) if c in SUMMARY_COLUMNS]
    if not cols:
        raise ValueError("未选择导出列")

    fmt = (fmt or "csv").lower()
    if fmt in ("csv", "json", "md"):
        pass
    else:
        raise ValueError("导出格式仅支持 csv / json / markdown(md)")

    # 防止覆盖任意非导出目标：如果是已存在的模型文件则拒绝
    if os.path.exists(dest_path) and os.path.splitext(dest_path)[1].lower() in (".safetensors", ".gguf"):
        raise ValueError("不能将汇总表覆盖到模型文件上")

    if fmt == "csv":
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow([SUMMARY_COLUMNS[c] for c in cols])
        for r in rows:
            writer.writerow([_csv_cell(r.get(c, "")) for c in cols])
        data = buf.getvalue().encode("utf-8-sig")  # BOM 确保 Excel 打开中文不乱码
        with open(dest_path, "wb") as f:
            f.write(data)
    elif fmt == "json":
        clean_rows = [{SUMMARY_COLUMNS[c]: r.get(c, "") for c in cols} for r in rows]
        with open(dest_path, "w", encoding="utf-8") as f:
            json.dump(clean_rows, f, ensure_ascii=False, indent=2)
    else:
        lines = [
            "| " + " | ".join(SUMMARY_COLUMNS[c] for c in cols) + " |",
            "| " + " | ".join("---" for _ in cols) + " |",
        ]
        for r in rows:
            cells = []
            for c in cols:
                val = str(r.get(c, "") or "")
                val = val.replace("|", "\\|").replace("\n", " ")
                cells.append(val)
            lines.append("| " + " | ".join(cells) + " |")
        with open(dest_path, "w", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")

    return {"ok": True, "dest_path": dest_path, "rows": len(rows), "format": fmt}


def _csv_cell(val: Any) -> Any:
    if isinstance(val, list):
        return ", ".join(str(x) for x in val)
    if isinstance(val, dict):
        return json.dumps(val, ensure_ascii=False)
    if val is None:
        return ""
    return val
