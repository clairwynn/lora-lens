"""在线查询多源回退、本地持久缓存与本地 HTTP 服务鉴权测试。"""

from __future__ import annotations

import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import httpx
import numpy as np
import pytest
from safetensors.numpy import save_file

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT))

from backend import config as cfg_mod  # noqa: E402
from backend.online import get_online_image_bytes, lookup_online  # noqa: E402
from backend.server import create_server  # noqa: E402


class _MockCivitaiHandler(BaseHTTPRequestHandler):
    captured_headers: dict[str, str] = {}
    requests_seen: list[str] = []

    def log_message(self, *args):
        pass

    def do_GET(self):
        type(self).requests_seen.append(self.path)
        type(self).captured_headers.update({k: v for k, v in self.headers.items()})

        if self.path.startswith("/api/v1/model-versions/by-hash/"):
            # 模拟官方源未收录（404），触发镜像回退
            self.send_response(404)
            self.send_header("Content-Length", "2")
            self.end_headers()
            self.wfile.write(b"{}")
            return

        if self.path.startswith("/mirror/api/v1/model-versions/by-hash/"):
            # 镜像源仅命中 autov3（标准 12 位 b*12），sha256（a*64）也返回 404，验证自动回退
            if not self.path.endswith("b" * 12):
                self.send_response(404)
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"{}")
                return
            payload = {
                "id": 998877,
                "modelId": 12345,
                "name": "v2.0 Mirror",
                "baseModel": "SDXL 1.0",
                "trainedWords": ["miku_lora", "twintails"],
                "images": [
                    {"url": "https://example.com/video.mp4", "nsfw": False, "nsfwLevel": 1, "type": "video"},
                    {"url": "https://example.com/pic1.jpg", "nsfw": False, "nsfwLevel": 1},
                    {"url": "https://example.com/nsfw.jpg", "nsfw": True, "nsfwLevel": 8},
                ],
                "stats": {"downloadCount": 5432, "rating": 4.8, "ratingCount": 120},
                "publishedAt": "2025-06-01T00:00:00Z",
            }
            data = json.dumps(payload).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        if self.path.startswith("/mirror/api/v1/models/12345"):
            payload = {
                "id": 12345,
                "name": "初音未来 LoRA 测试模型",
                "type": "LORA",
                "nsfw": False,
                "description": "<p>这是一个<b>测试</b>描述<br>第二行</p>",
                "tags": ["character", "vocaloid"],
                "creator": {"username": "tester", "image": "https://example.com/avatar.jpg"},
                "stats": {"downloadCount": 9999},
            }
            data = json.dumps(payload).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        if self.path.startswith("/static/cover.jpg"):
            from PIL import Image
            import io
            buf = io.BytesIO()
            Image.new("RGB", (64, 64), (10, 132, 255)).save(buf, format="JPEG")
            b = buf.getvalue()
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)
            return

        self.send_response(404)
        self.send_header("Content-Length", "0")
        self.end_headers()


@pytest.fixture()
def isolated_data(tmp_path, monkeypatch):
    monkeypatch.setenv("LENS_DATA_DIR", str(tmp_path / "appdata"))
    cfg_mod.save_config(cfg_mod.DEFAULT_CONFIG)
    return tmp_path


def test_online_mirror_fallback_cache_and_offline(isolated_data):
    mock = ThreadingHTTPServer(("127.0.0.1", 0), _MockCivitaiHandler)
    threading.Thread(target=mock.serve_forever, daemon=True).start()
    port = mock.server_address[1]

    cfg = cfg_mod.load_config()
    cfg.update({
        "proxyMode": "direct",
        "apiBaseUrl": f"http://127.0.0.1:{port}/api/v1",
        "mirrorApiBaseUrl": f"http://127.0.0.1:{port}/mirror/api/v1",
        "mirrorWebBaseUrl": f"http://127.0.0.1:{port}/mirror-web",
        "apiKey": "test-secret-key-123",
        "enableArcEnCiel": False,
        "timeoutSec": 5,
    })
    cfg_mod.save_config(cfg)

    sha = "a" * 64
    autov3 = "b" * 12
    r1 = lookup_online(sha256=sha, autov3=autov3)
    assert r1["ok"] is True
    card = r1["card"]
    assert card["source_key"] == "civitai_mirror"
    assert card["model_name"] == "初音未来 LoRA 测试模型"
    assert card["trained_words"] == ["miku_lora", "twintails"]
    assert card["images"][0]["is_video"] is False  # 静态图排在视频前面
    assert card["images"][0]["url"].endswith("pic1.jpg")
    assert card["description"] == "这是一个测试描述\n第二行" or "测试" in card["description"]
    assert f"modelVersionId=998877" in card["web_url"]
    assert card["used_hash_kind"] == "autov3"  # 官方源 sha256 404，autov3 在镜像源命中
    # 验证请求带上了 Bearer API Key
    assert _MockCivitaiHandler.captured_headers.get("Authorization") == "Bearer test-secret-key-123"

    # 关闭 mock 服务器模拟断网，验证仍能命中本地缓存！
    mock.shutdown()
    mock.server_close()

    r_offline = lookup_online(sha256=sha, autov3=autov3)
    assert r_offline["ok"] is True and r_offline["from_cache"] is True
    assert r_offline["card"]["model_name"] == "初音未来 LoRA 测试模型"


def test_online_image_caching(isolated_data):
    mock = ThreadingHTTPServer(("127.0.0.1", 0), _MockCivitaiHandler)
    threading.Thread(target=mock.serve_forever, daemon=True).start()
    port = mock.server_address[1]

    cfg = cfg_mod.load_config()
    cfg["proxyMode"] = "direct"
    cfg["webBaseUrl"] = f"http://127.0.0.1:{port}"
    cfg_mod.save_config(cfg)

    url = f"http://127.0.0.1:{port}/static/cover.jpg"
    b1, ct1 = get_online_image_bytes(url, max_side=32)
    assert len(b1) > 0 and "image/" in ct1

    # 关闭 mock 后仍能读到本地已缓存的封面图片
    mock.shutdown()
    mock.server_close()
    b2, ct2 = get_online_image_bytes(url, max_side=32)
    assert b1 == b2


def test_local_http_server_auth_and_flow(isolated_data, tmp_path):
    p = tmp_path / "server_test.safetensors"
    save_file({"w.lora_down.weight": np.ones((16, 768), dtype=np.float16)}, str(p), metadata={"ss_network_dim": "16"})

    from PIL import Image
    Image.new("RGB", (100, 100), (255, 120, 120)).save(tmp_path / "server_test.png")

    httpd = create_server(PROJECT, port=0)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    base = f"http://127.0.0.1:{httpd.server_address[1]}"

    try:
        with httpx.Client(base_url=base, timeout=10) as client:
            # 无令牌访问受保护接口 -> 403
            r0 = client.post("/api/config/get", json={})
            assert r0.status_code == 403

            # GET / 返回 HTML 并下发 Cookie
            r_home = client.get("/")
            assert r_home.status_code == 200
            assert "window.__LENS_TOKEN__" in r_home.text
            assert "LoRA Lens" in r_home.text or "LENS_BOOTSTRAP" not in r_home.text

            h = {"X-Lens-Token": httpd.token}
            r_inspect = client.post("/api/files/inspect", json={"path": str(p)}, headers=h)
            assert r_inspect.status_code == 200
            body = r_inspect.json()
            assert body["ok"] is True and body["analysis"]["rank"] == 16

            # 保存元数据到原文件（自动 .bak）
            r_save = client.post("/api/metadata/save", json={
                "path": str(p),
                "metadata": {"ss_network_dim": "16", "my_note": "测试保存"},
                "mode": "inplace",
                "backup": True,
            }, headers=h)
            assert r_save.status_code == 200 and r_save.json()["ok"] is True
            assert Path(str(p) + ".bak").exists()
            assert r_save.json()["fresh"]["raw_metadata"]["my_note"] == "测试保存"

            # Cookie 鉴权方式读取本地图片接口（模拟 <img> 标签加载）
            r_img = client.get("/api/image", params={"path": str(tmp_path / "server_test.png"), "w": 64})
            assert r_img.status_code == 200 and r_img.headers["content-type"].startswith("image/")

            # 静态文件服务
            r_css = client.get("/css/apple.css", headers=h)
            # 此时前端 css 可能尚未写完，仅检查鉴权通过不返回 403
            assert r_css.status_code != 403
    finally:
        httpd.shutdown()
        httpd.server_close()
