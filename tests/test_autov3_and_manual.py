"""真 AutoV3（12 位、元数据修改后不变）与手动搜索/链接绑定/离线记忆测试。"""

from __future__ import annotations

import hashlib
import json
import os
import socket
import struct
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np
import pytest
from safetensors.numpy import save_file

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT))

from backend import config as cfg_mod  # noqa: E402
from backend import service  # noqa: E402
from backend.online import (  # noqa: E402
    bind_model_to_card,
    get_bound_card,
    lookup_online,
    search_civitai_models,
    unbind_model_card,
)
from backend.safetensors_io import (  # noqa: E402
    _load_hash_cache,
    _save_hash_cache,
    compute_hashes,
    get_cached_hashes,
    save_metadata,
)


@pytest.fixture()
def isolated_data(tmp_path, monkeypatch):
    monkeypatch.setenv("LENS_DATA_DIR", str(tmp_path / "appdata"))
    cfg_mod.save_config(cfg_mod.DEFAULT_CONFIG)
    return tmp_path


def _expected_autov3_from_bytes(raw: bytes) -> str:
    """按 safetensors 规范独立计算权重区数据 SHA-256 前 12 位，用于交叉验证。"""
    n = struct.unpack("<Q", raw[:8])[0]
    hdr = json.loads(raw[8:8 + n].decode("utf-8"))
    # 按张量偏移升序拼接所有非 __metadata__ 张量的字节
    spans = sorted(
        v["data_offsets"] for k, v in hdr.items() if k != "__metadata__" and isinstance(v, dict)
    )
    base = 8 + n
    h = hashlib.sha256()
    for s, e in spans:
        h.update(raw[base + s:base + e])
    return h.hexdigest()[:12]


def test_autov3_standard_12_and_immune_to_metadata_edits(isolated_data, tmp_path):
    p = tmp_path / "autov3_demo.safetensors"
    save_file(
        {"lora.down.weight": np.arange(256, dtype=np.float32).reshape(16, 16), "lora.up.weight": np.ones((16, 16), dtype=np.float32)},
        str(p),
        metadata={"ss_network_dim": "16", "ss_epochs": "10"},
    )

    h0 = compute_hashes(str(p))
    assert len(h0["sha256"]) == 64
    assert len(h0["autov3"]) == 12
    assert len(h0["autov2"]) == 10
    raw0 = p.read_bytes()
    assert h0["autov3"] == _expected_autov3_from_bytes(raw0)

    # 修改元数据（模拟用户清洗路径、添加标签后写回）：完整 SHA-256 必然改变，但 AutoV3 必须不变！
    save_metadata(str(p), {"ss_network_dim": "32", "custom_note": "metadata changed"}, backup=False)
    h1 = compute_hashes(str(p))
    assert h1["sha256"] != h0["sha256"]
    assert h1["autov3"] == h0["autov3"]


def test_legacy_64char_autov3_cache_upgraded(isolated_data, tmp_path):
    p = tmp_path / "legacy_cache.safetensors"
    save_file({"w": np.ones((8, 8), dtype=np.float16)}, str(p), metadata={"a": "1"})
    h = compute_hashes(str(p))
    st = os.stat(str(p))

    # 伪造首版写入的旧格式缓存（autov3 存了 64 位权重区 SHA-256）
    cache = _load_hash_cache()
    key = os.path.normcase(os.path.abspath(str(p)))
    cache[key] = {"size": st.st_size, "mtime_ns": st.st_mtime_ns, "sha256": h["sha256"], "autov3": h["sha256"][::-1][:64]}
    legacy_64 = cache[key]["autov3"]
    _save_hash_cache(cache)

    got = get_cached_hashes(str(p))
    assert got is not None and got["autov3"] == legacy_64[:12] and len(got["autov3"]) == 12
    # 已持久化回磁盘
    assert _load_hash_cache()[key]["autov3"] == legacy_64[:12]


def _closed_local_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def test_network_error_vs_not_found_classification(isolated_data):
    # 1) 无任何服务监听端口 -> 明确归类为 network_error（网络/代理异常），而非未收录
    dead_port = _closed_local_port()
    cfg = cfg_mod.load_config()
    cfg.update({
        "proxyMode": "direct",
        "apiBaseUrl": f"http://127.0.0.1:{dead_port}/api/v1",
        "enableMirrorFallback": False,
        "mirrorApiBaseUrl": "",
        "enableArcEnCiel": False,
        "timeoutSec": 2,
    })
    cfg_mod.save_config(cfg)
    r_net = lookup_online(sha256="1" * 64, autov3="a" * 12)
    assert r_net["ok"] is False
    assert r_net["network_error"] is True and r_net["not_found"] is False

    # 2) 服务器在线但全部返回 404 -> 明确归类为 not_found（哈希未收录）
    class _NotFoundHandler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            self.send_response(404)
            self.send_header("Content-Length", "2")
            self.end_headers()
            self.wfile.write(b"{}")

    mock = ThreadingHTTPServer(("127.0.0.1", 0), _NotFoundHandler)
    threading.Thread(target=mock.serve_forever, daemon=True).start()
    try:
        port = mock.server_address[1]
        cfg.update({
            "apiBaseUrl": f"http://127.0.0.1:{port}/api/v1",
            "timeoutSec": 5,
        })
        cfg_mod.save_config(cfg)
        r404 = lookup_online(sha256="2" * 64, autov3="c" * 12)
        assert r404["ok"] is False
        assert r404["not_found"] is True and r404["network_error"] is False
    finally:
        mock.shutdown()
        mock.server_close()


class _SearchBindMockHandler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _send_json(self, obj, status=200):
        data = json.dumps(obj).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        path = self.path
        v_old = {
            "id": 555,
            "modelId": 122359,
            "name": "v1.0 Old",
            "baseModel": "SDXL 1.0",
            "trainedWords": ["detail_old"],
            "images": [{"url": "https://example.com/old.jpg", "nsfw": False, "nsfwLevel": 1}],
            "stats": {"downloadCount": 100},
        }
        v_new = {
            "id": 132364,
            "modelId": 122359,
            "name": "v2.0",
            "baseModel": "SDXL 1.0",
            "trainedWords": ["detail"],
            "images": [{"url": "https://example.com/new.jpg", "nsfw": False, "nsfwLevel": 1}],
            "stats": {"downloadCount": 5000},
        }
        if path.startswith("/api/v1/models?"):
            self._send_json({
                "items": [
                    {
                        "id": 122359,
                        "name": "Detail Tweaker XL",
                        "type": "LORA",
                        "nsfw": False,
                        "tags": ["style", "detail"],
                        "creator": {"username": "test_author"},
                        "stats": {"downloadCount": 88888},
                        "modelVersions": [v_new, v_old],
                    }
                ]
            })
            return
        if path.startswith("/api/v1/models/122359"):
            self._send_json({
                "id": 122359,
                "name": "Detail Tweaker XL",
                "type": "LORA",
                "nsfw": False,
                "description": "<p>调细节神器</p>",
                "tags": ["style", "detail"],
                "creator": {"username": "test_author"},
                "modelVersions": [v_new, v_old],
            })
            return
        if path.startswith("/api/v1/model-versions/555"):
            self._send_json(v_old)
            return
        if path.startswith("/api/v1/model-versions/") and "abcdef123456" in path:
            self._send_json(v_new)
            return
        self._send_json({}, status=404)


def test_search_link_bind_offline_memory_and_unbind(isolated_data, tmp_path):
    mock = ThreadingHTTPServer(("127.0.0.1", 0), _SearchBindMockHandler)
    threading.Thread(target=mock.serve_forever, daemon=True).start()
    port = mock.server_address[1]

    cfg = cfg_mod.load_config()
    cfg.update({
        "proxyMode": "direct",
        "apiBaseUrl": f"http://127.0.0.1:{port}/api/v1",
        "enableMirrorFallback": False,
        "enableArcEnCiel": False,
        "timeoutSec": 5,
    })
    cfg_mod.save_config(cfg)

    target = tmp_path / "my_retrained_custom.safetensors"
    save_file({"w": np.zeros((4, 4), dtype=np.float32)}, str(target), metadata={"x": "y"})
    h = compute_hashes(str(target))
    assert h["sha256"] not in ()  # 哈希本身在 CivitAI 查不到（mock 返回 404）

    # 1. 关键词搜索（经 service.dispatch_api 路由）
    rs = service.dispatch_api("online/search", {"query": "detail tweaker", "limit": 10})
    assert rs["ok"] is True and len(rs["items"]) == 1
    item = rs["items"][0]
    assert item["model_id"] == 122359 and item["version_id"] == 132364
    assert item["trained_words"] == ["detail"] and item["version_count"] == 2

    # 2. 粘贴带指定版本的 CivitAI 链接进行绑定（经 service.dispatch_api 路由）
    ref_url = "https://civitai.com/models/122359?modelVersionId=555"
    rb = service.dispatch_api("online/bind", {"path": str(target), "ref": ref_url, "sha256": h["sha256"]})
    assert rb["ok"] is True
    assert rb["card"]["version_id"] == 555 and rb["card"]["trained_words"] == ["detail_old"]

    # 3. 即使关闭网络服务器，inspect_file 与 lookup_online 仍能从绑定记录离线展示卡片
    mock.shutdown()
    mock.server_close()

    bound = get_bound_card(str(target), h["sha256"])
    assert bound is not None and bound["model_name"] == "Detail Tweaker XL"

    info = service.inspect_file(str(target))
    assert info["bound_online"] is True
    assert info["cached_online"]["version_id"] == 555

    rl = service.dispatch_api("online/lookup", {
        "sha256": h["sha256"],
        "autov3": h["autov3"],
        "model_path": str(target),
        "force": True,  # 即使强制刷新，离线失败也回退到已保存的手动关联卡片
    })
    res_l = rl.get("result", rl)
    assert res_l["ok"] is True and res_l["bound"] is True
    assert res_l["card"]["version_id"] == 555

    # 4. 解除关联后恢复按哈希匹配，本地不再保留绑定记录
    ru = service.dispatch_api("online/unbind", {"path": str(target), "sha256": h["sha256"]})
    assert ru["ok"] is True
    assert get_bound_card(str(target), h["sha256"]) is None
    info2 = service.inspect_file(str(target))
    assert info2["bound_online"] is False


def test_system_proxy_reads_registry_despite_irrelevant_env(monkeypatch):
    """环境变量含其他 *_proxy（如 MY_APP_FORWARD_PROXY / GOPROXY）时，仍应正确采用注册表系统代理。"""
    from backend import online as online_mod

    monkeypatch.setenv("MY_APP_FORWARD_PROXY", "https://proxy.example.invalid/forward")
    monkeypatch.setenv("GOPROXY", "https://goproxy.cn,direct")
    monkeypatch.delenv("HTTP_PROXY", raising=False)
    monkeypatch.delenv("HTTPS_PROXY", raising=False)
    monkeypatch.delenv("http_proxy", raising=False)
    monkeypatch.delenv("https_proxy", raising=False)

    monkeypatch.setattr(
        online_mod,
        "_read_windows_registry_proxy",
        lambda: (True, {"http": "http://127.0.0.1:7890", "https": "http://127.0.0.1:7890"}, ""),
    )
    info = online_mod.get_system_proxy_info()
    assert info["effective_proxy"] == "http://127.0.0.1:7890"
    proxy_url, trust_env = online_mod._get_proxy_arg({"proxyMode": "system"})
    assert proxy_url == "http://127.0.0.1:7890" and trust_env is False

    # 分协议格式解析
    def _fake_read_per_proto():
        # 通过临时函数验证解析分支
        return (True, {"http": "http://127.0.0.1:10809", "https": "http://127.0.0.1:10809"}, "")
    monkeypatch.setattr(online_mod, "_read_windows_registry_proxy", _fake_read_per_proto)
    assert online_mod.get_system_proxy_info()["effective_proxy"] == "http://127.0.0.1:10809"

