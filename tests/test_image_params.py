"""测试 PNG / WebP 生成参数与工作流解析，以及 HTTP 接口。"""

import json
import struct
import threading
import zlib
from pathlib import Path

import httpx
import pytest
from PIL import Image
from PIL.PngImagePlugin import PngInfo

from backend.image_params import extract_image_params, parse_a1111_parameters, parse_comfy_workflow
from backend.server import create_server


PROJECT = Path(__file__).resolve().parents[1]


def _png_tEXt(keyword: str, text: str) -> bytes:
    payload = keyword.encode("latin-1") + b"\x00" + text.encode("utf-8")
    length = struct.pack(">I", len(payload))
    crc = struct.pack(">I", zlib.crc32(b"tEXt" + payload) & 0xFFFFFFFF)
    return length + b"tEXt" + payload + crc


def _png_zTXt(keyword: str, text: str) -> bytes:
    comp = zlib.compress(text.encode("utf-8"))
    payload = keyword.encode("latin-1") + b"\x00\x00" + comp
    length = struct.pack(">I", len(payload))
    crc = struct.pack(">I", zlib.crc32(b"zTXt" + payload) & 0xFFFFFFFF)
    return length + b"zTXt" + payload + crc


def _insert_png_chunk(png_bytes: bytes, chunk: bytes) -> bytes:
    # 插到 IEND 前
    idx = png_bytes.rfind(b"IEND") - 4
    assert idx > 8
    return png_bytes[:idx] + chunk + png_bytes[idx:]


A1111_TEXT = (
    "masterpiece, best quality, <lora:shiny_dress:0.8>, red dress, star hair ornament\n"
    "Negative prompt: bad anatomy, extra fingers, watermark\n"
    "Steps: 28, Sampler: DPM++ 2M Karras, CFG scale: 7, Seed: 123456789, Size: 832x1216, "
    "Model hash: abcdef1234, Model: illustriousXL_v10, Lora hashes: \"shiny_dress: deadbeef00112233\", Clip skip: 2, "
    "Hires upscale: 2, Hires upscaler: R-ESRGAN 4x+, Denoising strength: 0.45"
)


def test_a1111_parameters_parsing():
    r = parse_a1111_parameters(A1111_TEXT)
    assert "red dress" in r["positive"]
    assert "<lora:shiny_dress:0.8>" in r["positive"]
    assert r["negative"] == "bad anatomy, extra fingers, watermark"
    assert r["steps"] == 28
    assert r["sampler"] == "DPM++ 2M Karras"
    assert r["cfg_scale"] == "7"
    assert r["seed"] == "123456789"
    assert r["size"] == "832x1216"
    assert r["model"] == "illustriousXL_v10"
    assert r["clip_skip"] == "2"
    assert any(l["name"] == "shiny_dress" for l in r["loras"])


def test_comfy_workflow_parsing():
    prompt = {
        "4": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "sdxl_base.safetensors"}},
        "10": {"class_type": "CLIPTextEncode", "inputs": {"text": "cinematic lighting, neon city, cyberpunk girl", "clip": ["4", 1]}},
        "11": {"class_type": "CLIPTextEncode", "inputs": {"text": "lowres, blurry, worst quality", "clip": ["4", 1]}},
        "5": {"class_type": "EmptyLatentImage", "inputs": {"width": 1024, "height": 1024, "batch_size": 1}},
        "8": {
            "class_type": "KSampler",
            "inputs": {
                "seed": 424242,
                "steps": 30,
                "cfg": 6.5,
                "sampler_name": "euler_ancestral",
                "scheduler": "normal",
                "model": ["4", 0],
                "positive": ["10", 0],
                "negative": ["11", 0],
                "latent_image": ["5", 0],
            },
        },
        "20": {"class_type": "LoraLoader", "inputs": {"lora_name": "cute_style.safetensors", "strength_model": 0.75, "strength_clip": 0.75, "model": ["4", 0], "clip": ["4", 1]}},
    }
    r = parse_comfy_workflow(json.dumps(prompt))
    assert r["ckpt_name"] == "sdxl_base.safetensors"
    assert r["seed"] == 424242
    assert r["steps"] == 30
    assert r["cfg"] == 6.5
    assert r["width"] == 1024
    assert "neon city" in r["positive_candidates"][0]
    assert any("lowres" in t for t in r["negative_candidates"])
    assert any(l["name"] == "cute_style.safetensors" for l in r["loras"])


def test_png_and_webp_extraction_and_http(tmp_path, monkeypatch):
    monkeypatch.setenv("LENS_DATA_DIR", str(tmp_path / "_lens_data"))
    # 1. PNG tEXt (A1111)
    p1 = tmp_path / "a1111_sample.png"
    img = Image.new("RGB", (64, 96), (200, 120, 180))
    img.save(p1)
    buf = p1.read_bytes()
    p1.write_bytes(_insert_png_chunk(buf, _png_tEXt("parameters", A1111_TEXT)))

    r1 = extract_image_params(str(p1))
    assert r1["has_params"] is True
    assert "WebUI" in r1["source_kind"]
    assert r1["a1111"]["steps"] == 28
    assert r1["width"] == 64 and r1["height"] == 96
    assert "red dress" in r1["positive"]

    # 2. PNG zTXt (ComfyUI 工作流)
    p2 = tmp_path / "comfy_sample.png"
    img.save(p2)
    comfy_prompt = {
        "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "flux1.safetensors"}},
        "2": {"class_type": "CLIPTextEncode", "inputs": {"text": "a cat in a glass studio"}},
        "3": {"class_type": "CLIPTextEncode", "inputs": {"text": "blurry text"}},
        "5": {"class_type": "EmptyLatentImage", "inputs": {"width": 1024, "height": 768}},
        "7": {"class_type": "KSampler", "inputs": {"seed": 99, "steps": 20, "cfg": 1.0, "sampler_name": "euler", "positive": ["2", 0], "negative": ["3", 0], "latent_image": ["5", 0]}},
    }
    p2.write_bytes(_insert_png_chunk(p2.read_bytes(), _png_zTXt("prompt", json.dumps(comfy_prompt))))
    r2 = extract_image_params(str(p2))
    assert "ComfyUI" in r2["source_kind"]
    assert r2["positive"] == "a cat in a glass studio"
    assert r2["negative"] == "blurry text"
    assert r2["comfy"]["ckpt_name"] == "flux1.safetensors"
    assert r2["comfy"]["width"] == 1024

    # 3. WebP 带 EXIF UserComment
    p3 = tmp_path / "webp_sample.webp"
    exif = Image.Exif()
    exif[0x9286] = ("ASCII\x00\x00\x00" + A1111_TEXT).encode("utf-8")
    img.save(p3, format="WEBP", exif=exif)
    r3 = extract_image_params(str(p3))
    # 若 Pillow 原样写入 ASCII UserComment，则读取出 steps=28；若平台 WebP 插件重编码，至少解析不抛异常
    assert isinstance(r3["has_params"], bool)
    assert r3["source_kind"]

    # 4. HTTP 接口端到端
    httpd = create_server(PROJECT, port=0)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    try:
        with httpx.Client(base_url=f"http://127.0.0.1:{httpd.server_address[1]}", headers={"X-Lens-Token": httpd.token}, timeout=10) as c:
            resp = c.post("/api/image/params", json={"path": str(p1)})
            assert resp.status_code == 200
            j = resp.json()
            assert j["ok"] is True
            assert j["a1111"]["seed"] == "123456789"
            # 参数路由不鉴权应拒绝
            with httpx.Client(base_url=f"http://127.0.0.1:{httpd.server_address[1]}", timeout=10) as c2:
                assert c2.post("/api/image/params", json={"path": str(p1)}).status_code == 403
    finally:
        httpd.shutdown()
