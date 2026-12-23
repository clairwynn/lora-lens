"""PNG / WebP 图片内嵌生成参数与 ComfyUI 工作流解析。

纯本地只读解析，不调用外部 exiftool，不执行任何工作流代码：
- PNG：直接读取 tEXt / zTXt / iTXt 文本块（A1111 parameters、ComfyUI prompt / workflow 等）
- WebP：解析 RIFF EXIF 块（UserComment / ExifImageWidth 等）与 XMP 数据包
- 自动提取正向/负向提示词、采样器参数、模型/LoRA 列表、尺寸与种子
"""

from __future__ import annotations

import json
import os
import re
import struct
import zlib
from typing import Any


def _decode_png_text_chunks(data: bytes) -> tuple[dict[str, str], tuple[int, int] | None]:
    out: dict[str, str] = {}
    size: tuple[int, int] | None = None
    if len(data) < 8 or data[:8] != b"\x89PNG\r\n\x1a\n":
        return out, size
    pos = 8
    n = len(data)
    while pos + 8 <= n:
        length = struct.unpack(">I", data[pos : pos + 4])[0]
        ctype = data[pos + 4 : pos + 8]
        cstart = pos + 8
        cend = cstart + length
        if cend + 4 > n:
            break
        chunk = data[cstart:cend]
        try:
            if ctype == b"IHDR" and length >= 8:
                w, h = struct.unpack(">II", chunk[:8])
                size = (w, h)
            elif ctype == b"tEXt":
                idx = chunk.find(b"\x00")
                if idx != -1:
                    k = chunk[:idx].decode("latin-1", errors="replace")
                    v = chunk[idx + 1 :].decode("utf-8", errors="replace")
                    # PNG tEXt 规范为 latin-1，但 A1111 常写 utf-8；若 latin-1 出现乱码特征用 utf-8
                    out.setdefault(k, v)
                    out[k.lower()] = v
            elif ctype == b"zTXt":
                idx = chunk.find(b"\x00")
                if idx != -1 and idx + 2 <= len(chunk):
                    k = chunk[:idx].decode("latin-1", errors="replace")
                    comp_method = chunk[idx + 1]
                    if comp_method == 0:
                        raw = zlib.decompress(chunk[idx + 2 :])
                        v = raw.decode("utf-8", errors="replace")
                        out.setdefault(k, v)
                        out[k.lower()] = v
            elif ctype == b"iTXt":
                # keyword \0 compression_flag(1) compression_method(1) languageTag \0 translatedKeyword \0 text
                idx = chunk.find(b"\x00")
                if idx != -1 and idx + 3 <= len(chunk):
                    k = chunk[:idx].decode("utf-8", errors="replace")
                    comp_flag = chunk[idx + 1]
                    rest = chunk[idx + 3 :]
                    s1 = rest.find(b"\x00")
                    if s1 != -1:
                        rest2 = rest[s1 + 1 :]
                        s2 = rest2.find(b"\x00")
                        if s2 != -1:
                            text_bytes = rest2[s2 + 1 :]
                            if comp_flag == 1:
                                try:
                                    text_bytes = zlib.decompress(text_bytes)
                                except Exception:
                                    pass
                            v = text_bytes.decode("utf-8", errors="replace")
                            out.setdefault(k, v)
                            out[k.lower()] = v
        except Exception:
            pass
        pos = cend + 4
        if ctype == b"IEND":
            break
    return out, size


def _extract_exif_usercomment(exif_bytes: bytes) -> str:
    """从 EXIF TIFF 字节中提取 UserComment (tag 0x9286) 的 ASCII/Unicode 文本。"""
    try:
        if exif_bytes.startswith(b"Exif\x00\x00"):
            exif_bytes = exif_bytes[6:]
        if len(exif_bytes) < 8:
            return ""
        bo = exif_bytes[:2]
        endian = "<" if bo == b"II" else (">" if bo == b"MM" else None)
        if not endian:
            return ""

        def u16(off: int) -> int:
            return struct.unpack(endian + "H", exif_bytes[off : off + 2])[0]

        def u32(off: int) -> int:
            return struct.unpack(endian + "I", exif_bytes[off : off + 4])[0]

        found: list[str] = []

        def scan_ifd(ifd_off: int, depth: int = 0) -> None:
            if depth > 3 or ifd_off + 2 > len(exif_bytes):
                return
            count = u16(ifd_off)
            for i in range(min(count, 256)):
                e = ifd_off + 2 + i * 12
                if e + 12 > len(exif_bytes):
                    break
                tag = u16(e)
                typ = u16(e + 2)
                cnt = u32(e + 4)
                val_off = e + 8 if cnt <= 4 else u32(e + 8)
                if tag == 0x9286 and 0 < cnt < 64 * 1024 and val_off + cnt <= len(exif_bytes):
                    raw = exif_bytes[val_off : val_off + cnt]
                    if raw.startswith(b"ASCII"):
                        found.append(raw[8:].decode("utf-8", errors="replace").strip("\x00 "))
                    elif raw.startswith(b"UNICODE"):
                        found.append(raw[8:].decode("utf-16", errors="replace").strip("\x00"))
                    else:
                        found.append(raw.decode("utf-8", errors="replace").strip("\x00 "))
                elif tag in (0x8769, 0xA005) and val_off + 4 <= len(exif_bytes):  # ExifIFD / InteropIFD 指针
                    scan_ifd(u32(e + 8), depth + 1)

        ifd0 = u32(4)
        scan_ifd(ifd0)
        # 有些编码器把文本放在 ExifIFD 里的 tag 0x010e (ImageDescription) 或直接 ASCII 字符串里
        return "\n".join(t for t in found if t)
    except Exception:
        return ""


def _extract_exif_string_by_tag(exif_bytes: bytes, want_tag: int) -> str:
    try:
        if exif_bytes.startswith(b"Exif\x00\x00"):
            exif_bytes = exif_bytes[6:]
        if len(exif_bytes) < 8:
            return ""
        bo = exif_bytes[:2]
        endian = "<" if bo == b"II" else (">" if bo == b"MM" else None)
        if not endian:
            return ""
        u16 = lambda o: struct.unpack(endian + "H", exif_bytes[o : o + 2])[0]
        u32 = lambda o: struct.unpack(endian + "I", exif_bytes[o : o + 4])[0]

        results: list[str] = []

        def scan(ifd_off: int, depth: int = 0) -> None:
            if depth > 3 or ifd_off + 2 > len(exif_bytes):
                return
            cnt = u16(ifd_off)
            for i in range(min(cnt, 256)):
                e = ifd_off + 2 + i * 12
                if e + 12 > len(exif_bytes):
                    break
                tag = u16(e)
                cnt_v = u32(e + 4)
                val_off = e + 8 if cnt_v <= 4 else u32(e + 8)
                if tag == want_tag and 0 < cnt_v < 128 * 1024 and val_off + cnt_v <= len(exif_bytes):
                    results.append(exif_bytes[val_off : val_off + cnt_v].decode("utf-8", errors="replace").strip("\x00 "))
                elif tag in (0x8769, 0xA005):
                    scan(u32(e + 8), depth + 1)

        scan(u32(4))
        return "\n".join(x for x in results if x)
    except Exception:
        return ""


def _read_webp_meta(data: bytes) -> tuple[dict[str, str], tuple[int, int] | None]:
    texts: dict[str, str] = {}
    size: tuple[int, int] | None = None
    if len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WEBP":
        return texts, size
    pos = 12
    n = len(data)
    while pos + 8 <= n:
        fourcc = data[pos : pos + 4]
        csize = struct.unpack("<I", data[pos + 4 : pos + 8])[0]
        payload = data[pos + 8 : pos + 8 + csize]
        pos += 8 + csize + (csize % 2)
        if fourcc == b"VP8X" and len(payload) >= 10:
            w = 1 + int.from_bytes(payload[4:7], "little")
            h = 1 + int.from_bytes(payload[7:10], "little")
            size = (w, h)
        elif fourcc in (b"VP8 ", b"VP8L") and size is None:
            # 兜底粗略尺寸
            try:
                if fourcc == b"VP8 " and len(payload) >= 10 and payload[3:6] == b"\x9d\x01\x2a":
                    w, h = struct.unpack("<HH", payload[6:10])
                    size = (w & 0x3FFF, h & 0x3FFF)
                elif fourcc == b"VP8L" and len(payload) >= 5 and payload[0] == 0x2F:
                    b0, b1, b2, b3 = payload[1:5]
                    w = 1 + (((b1 & 0x3F) << 8) | b0)
                    h = 1 + (((b3 & 0xF) << 10) | (b2 << 2) | ((b1 & 0xC0) >> 6))
                    size = (w, h)
            except Exception:
                pass
        elif fourcc == b"EXIF":
            uc = _extract_exif_usercomment(payload)
            if uc:
                texts["parameters"] = uc
            desc = _extract_exif_string_by_tag(payload, 0x010E)
            if desc and "parameters" not in texts:
                texts["ImageDescription"] = desc
        elif fourcc == b"XMP ":
            xmp = payload.decode("utf-8", errors="replace")
            texts["_xmp_raw"] = xmp
            # 尝试从 XMP XML 中提取常见属性/子元素
            for m in re.finditer(r'(?:exif:UserComment|UserComment|dc:description|Parameters|parameters)="([^"]+)"', xmp):
                val = m.group(1).replace("&quot;", '"').replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&#10;", "\n")
                texts.setdefault("parameters", val)
            for key in ("prompt", "workflow", "parameters"):
                m = re.search(rf"<[^>]*:{key}[^>]*>([\s\S]*?)</[^>]*:{key}>", xmp)
                if m and m.group(1).strip():
                    texts[key] = m.group(1).strip()
    return texts, size


def parse_a1111_parameters(raw: str) -> dict[str, Any]:
    """解析 WebUI (A1111 / Forge / SD.Next) 的 parameters 字符串。"""
    res: dict[str, Any] = {
        "positive": "",
        "negative": "",
        "steps": None,
        "sampler": None,
        "cfg_scale": None,
        "seed": None,
        "size": None,
        "model": None,
        "model_hash": None,
        "lora_hashes": "",
        "clip_skip": None,
        "hires": None,
        "other_fields": {},
        "loras": [],
    }
    text = raw.strip()
    if not text:
        return res

    # 负向提示词段
    neg_idx = text.find("Negative prompt:")
    if neg_idx != -1:
        res["positive"] = text[:neg_idx].strip()
        tail = text[neg_idx + len("Negative prompt:") :]
        # 最后一行通常是 Steps: ..., Sampler: ...
        lines = tail.splitlines()
        param_start = len(lines)
        for i in range(len(lines) - 1, -1, -1):
            if re.search(r"(Steps:\s*\d+)", lines[i]):
                param_start = i
                break
        res["negative"] = "\n".join(lines[:param_start]).strip()
        param_line = " ".join(l.strip() for l in lines[param_start:] if l.strip())
    else:
        lines = text.splitlines()
        # 找出参数行（包含 Steps: 或 Sampler:）
        idx_p = -1
        for i in range(len(lines) - 1, -1, -1):
            if "Steps:" in lines[i] or ("Sampler:" in lines[i] and i > 0):
                idx_p = i
                break
        if idx_p != -1:
            res["positive"] = "\n".join(lines[:idx_p]).strip()
            param_line = " ".join(l.strip() for l in lines[idx_p:] if l.strip())
        else:
            res["positive"] = text
            param_line = ""

    # 键值拆分：顶层以 ", Key: value" 分割（键名不含引号且通常首字母大写或是已知键）
    known_keys = (
        "Steps", "Sampler", "Schedule type", "CFG scale", "Seed", "Size", "Model hash",
        "Model", "Denoising strength", "Clip skip", "Hires upscale", "Hires upscaler",
        "Hires steps", "Hires resize", "First pass size", "ENSD", "Eta", "Sigma", "Lora hashes",
        "Version", "ControlNet", "Dynamic thresholding", "TI hashes", "AddNet Enabled",
    )
    parts: list[tuple[str, str]] = []
    key_pattern = re.compile(r"(?:^|,\s+)([A-Za-z][A-Za-z0-9 \-_\/()]{0,42}?):\s+(?=\S)")
    # 键值按分隔符起点切分：m.start() 位于下一项前的逗号，因此切片下标与 param_line 严格对齐
    matches = list(key_pattern.finditer(param_line))
    for i, m in enumerate(matches):
        k = m.group(1).strip()
        start = m.end()
        end = matches[i + 1].start() if i + 1 < len(matches) else len(param_line)
        val = param_line[start:end].strip().rstrip(",")
        parts.append((k, val))

    for k, val in parts:
        lk = k.lower()
        if lk == "steps":
            try: res["steps"] = int(val.split()[0])
            except Exception: res["steps"] = val
        elif lk == "sampler":
            res["sampler"] = val
        elif lk == "cfg scale":
            res["cfg_scale"] = val
        elif lk == "seed":
            res["seed"] = val
        elif lk == "size":
            res["size"] = val
        elif lk == "model":
            res["model"] = val
        elif lk == "model hash":
            res["model_hash"] = val
        elif lk == "lora hashes":
            res["lora_hashes"] = val
            # 解析 "name: hash" 配对
            for m in re.finditer(r'"?([^",:]+?)"?\s*:\s*([0-9a-fA-F]{8,64})', val):
                res["loras"].append({"name": m.group(1).strip(), "hash": m.group(2), "strength": None})
        elif lk == "clip skip":
            res["clip_skip"] = val
        elif lk.startswith("hires") or lk == "denoising strength":
            res["other_fields"][k] = val
            if lk == "hires upscaler" or lk == "hires upscale":
                res["hires"] = val
        else:
            res["other_fields"][k] = val

    # 从正向提示词里解析 <lora:名字:权重>
    res["prompt_loras"] = []
    for m in re.finditer(r"<lora:([^:<>]+):([0-9.]+)(?::[0-9.]+)?>", res["positive"]):
        item = {"name": m.group(1).strip(), "strength": float(m.group(2))}
        res["prompt_loras"].append(item)
        if not any(x["name"] == item["name"] for x in res["loras"]):
            res["loras"].append({"name": item["name"], "hash": "", "strength": item["strength"]})

    return res


def parse_comfy_workflow(prompt_raw: str, workflow_raw: str = "") -> dict[str, Any]:
    """从 ComfyUI prompt JSON（API 格式）中提取提示词、采样参数、底模与 LoRA。"""
    info: dict[str, Any] = {
        "positive_candidates": [],
        "negative_candidates": [],
        "steps": None,
        "cfg": None,
        "sampler": None,
        "scheduler": None,
        "seed": None,
        "width": None,
        "height": None,
        "ckpt_name": None,
        "loras": [],
        "node_count": 0,
    }
    try:
        data = json.loads(prompt_raw)
        if not isinstance(data, dict):
            return info
        info["node_count"] = len(data)

        # 识别被采样器 positive/negative 输入引用的 CLIPTextEncode 节点
        positive_ids: set[str] = set()
        negative_ids: set[str] = set()
        for nid, node in data.items():
            if not isinstance(node, dict):
                continue
            ctype = str(node.get("class_type") or "")
            inp = node.get("inputs") or {}
            if ctype in ("KSampler", "KSamplerAdvanced", "SamplerCustom", "SamplerCustomAdvanced"):
                info["steps"] = inp.get("steps", info["steps"])
                info["cfg"] = inp.get("cfg", info["cfg"])
                info["sampler"] = inp.get("sampler_name", info["sampler"])
                info["scheduler"] = inp.get("scheduler", info["scheduler"])
                info["seed"] = inp.get("seed", inp.get("noise_seed", info["seed"]))
                for ref in (inp.get("positive"),):
                    if isinstance(ref, list) and ref:
                        positive_ids.add(str(ref[0]))
                for ref in (inp.get("negative"),):
                    if isinstance(ref, list) and ref:
                        negative_ids.add(str(ref[0]))
            elif ctype in ("CheckpointLoaderSimple", "CheckpointLoader", "unCLIPCheckpointLoader"):
                if inp.get("ckpt_name"):
                    info["ckpt_name"] = info["ckpt_name"] or inp.get("ckpt_name")
            elif ctype in ("LoraLoader", "LoraLoaderModelOnly", "Power Lora Loader (rgthree)"):
                if ctype.startswith("LoraLoader"):
                    ln = inp.get("lora_name")
                    if ln:
                        info["loras"].append({"name": str(ln), "strength": inp.get("strength_model", inp.get("strength_clip")), "hash": ""})
            elif ctype in ("EmptyLatentImage", "EmptySD3LatentImage", "EmptyHunyuanLatentVideo", "EmptyFlux2LatentImage"):
                if inp.get("width") and inp.get("height"):
                    info["width"] = inp.get("width")
                    info["height"] = inp.get("height")

        # 回溯上游 CLIPTextEncode 以拿真实 text（处理 反向文本经过 LoraLoader 不常见，主要处理串联 TextEncode 原节点）
        def find_upstream_text(ref_id: str, depth: int = 0) -> str | None:
            if depth > 5:
                return None
            nd = data.get(ref_id) or data.get(int(ref_id) if str(ref_id).isdigit() else ref_id)
            if not isinstance(nd, dict):
                return None
            inp = nd.get("inputs") or {}
            t = inp.get("text")
            if isinstance(t, str) and t.strip():
                return t.strip()
            # 有些节点 text 是上游字符串拼接节点
            for v in inp.values():
                if isinstance(v, list) and v:
                    up = find_upstream_text(str(v[0]), depth + 1)
                    if up:
                        return up
            return None

        # 收集全部文本编码节点并按是否被 negative 引用分类
        neg_texts: list[str] = []
        pos_texts: list[str] = []
        for nid in negative_ids:
            t = find_upstream_text(nid)
            if t:
                neg_texts.append(t)
        for nid, nd in data.items():
            if not isinstance(nd, dict):
                continue
            if "CLIPTextEncode" in str(nd.get("class_type", "")):
                t = (nd.get("inputs") or {}).get("text")
                if isinstance(t, str) and t.strip():
                    if nid in negative_ids or any(t == nt for nt in neg_texts):
                        if t not in neg_texts:
                            neg_texts.append(t)
                    else:
                        pos_texts.append(t)

        info["positive_candidates"] = pos_texts
        info["negative_candidates"] = neg_texts
    except Exception:
        pass
    return info


def extract_image_params(path: str) -> dict[str, Any]:
    path = os.path.abspath(os.path.expanduser(path))
    if not os.path.isfile(path):
        raise ValueError(f"图片文件不存在：{path}")
    ext = os.path.splitext(path)[1].lower()
    with open(path, "rb") as f:
        data = f.read()

    meta_texts: dict[str, str] = {}
    size: tuple[int, int] | None = None
    source_kind = ""

    if ext == ".png" or data[:8] == b"\x89PNG\r\n\x1a\n":
        meta_texts, size = _decode_png_text_chunks(data)
        source_kind = "PNG 文本块"
    elif ext == ".webp" or (data[:4] == b"RIFF" and data[8:12] == b"WEBP"):
        meta_texts, size = _read_webp_meta(data)
        source_kind = "WebP EXIF/XMP"
    else:
        raise ValueError("仅支持解析 .png 与 .webp 图片的生成参数")

    lower_map = {k.lower(): v for k, v in meta_texts.items() if not k.startswith("_")}

    # 1. 尝试 A1111 / Forge parameters
    a1111_raw = lower_map.get("parameters") or lower_map.get("comment") or ""
    parsed_a1111 = None
    if a1111_raw and ("Steps:" in a1111_raw or "Sampler" in a1111_raw or "CFG" in a1111_raw):
        parsed_a1111 = parse_a1111_parameters(a1111_raw)
        source_kind = "WebUI (A1111 / Forge) 生成参数"
    elif a1111_raw and not lower_map.get("prompt") and not lower_map.get("workflow"):
        # 仅有 UserComment 文本时，尝试宽松解析
        parsed_a1111 = parse_a1111_parameters(a1111_raw)
        if parsed_a1111["steps"] or parsed_a1111["cfg_scale"]:
            source_kind = "图片参数文本"

    # 2. 尝试 ComfyUI prompt / workflow
    comfy_prompt_raw = lower_map.get("prompt") or ""
    comfy_wf_raw = lower_map.get("workflow") or ""
    comfy_info = None
    if comfy_prompt_raw.strip().startswith("{"):
        comfy_info = parse_comfy_workflow(comfy_prompt_raw, comfy_wf_raw)
        source_kind = "ComfyUI 工作流（内嵌）" if not source_kind.startswith("WebUI") else source_kind + " + ComfyUI 双格式"
    elif comfy_wf_raw.strip().startswith("{") and not comfy_info:
        # UI workflow JSON（nodes 数组格式）：简单扫描提取 LoRA / 模型 / 文本
        try:
            wf = json.loads(comfy_wf_raw)
            nodes = wf.get("nodes", []) if isinstance(wf, dict) else []
            loras = []
            ckpt = None
            pos_t, neg_t = [], []
            for nd in nodes:
                if not isinstance(nd, dict):
                    continue
                typ = str(nd.get("type") or "")
                wvals = nd.get("widgets_values") or []
                if typ in ("LoraLoader", "LoraLoaderModelOnly") and wvals:
                    loras.append({"name": str(wvals[0]), "strength": wvals[1] if len(wvals) > 1 and isinstance(wvals[1], (int, float)) else None, "hash": ""})
                if typ in ("CheckpointLoaderSimple", "CheckpointLoader") and wvals:
                    ckpt = ckpt or str(wvals[0])
                if "CLIPTextEncode" in typ and wvals and isinstance(wvals[0], str):
                    neg_t.append(wvals[0])
            comfy_info = {
                "positive_candidates": [], "negative_candidates": pos_t, "steps": None, "cfg": None,
                "sampler": None, "scheduler": None, "seed": None, "width": None, "height": None,
                "ckpt_name": ckpt, "loras": loras, "node_count": len(nodes),
            }
            source_kind = "ComfyUI UI 工作流文件内嵌"
        except Exception:
            pass

    pos_text = ""
    neg_text = ""
    if parsed_a1111 and parsed_a1111["positive"]:
        pos_text = parsed_a1111["positive"]
        neg_text = parsed_a1111["negative"]
    elif comfy_info:
        if comfy_info["positive_candidates"]:
            pos_text = comfy_info["positive_candidates"][0]
        if comfy_info["negative_candidates"]:
            neg_text = comfy_info["negative_candidates"][0]

    has_any_params = bool(parsed_a1111 or comfy_info or meta_texts)
    file_size = len(data)
    st = os.stat(path)

    return {
        "ok": True,
        "path": path,
        "name": os.path.basename(path),
        "size_bytes": file_size,
        "width": size[0] if size else None,
        "height": size[1] if size else None,
        "source_kind": source_kind if has_any_params else "未找到生成参数",
        "has_params": has_any_params,
        "positive": pos_text,
        "negative": neg_text,
        "a1111": parsed_a1111,
        "comfy": comfy_info,
        "loras": (parsed_a1111["loras"] if parsed_a1111 and parsed_a1111["loras"] else (comfy_info["loras"] if comfy_info else [])),
        "raw_fields": {k: v for k, v in meta_texts.items() if not k.startswith("_")},
        "mtime": st.st_mtime,
    }
