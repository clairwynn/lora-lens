import hashlib
import io

import httpx
import pytest
from PIL import Image

from backend import online
from backend.config import get_cache_dir, update_config


def _png_bytes(size=(80, 100), color=(200, 50, 50)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color).save(buf, format="PNG")
    return buf.getvalue()


class _FakeResp:
    def __init__(self, content: bytes, status_code: int = 200, ctype: str = "image/png"):
        self.content = content
        self.status_code = status_code
        self.headers = {"content-type": ctype}

    def raise_for_status(self):
        if self.status_code >= 400:
            raise httpx.HTTPStatusError(f"HTTP {self.status_code}", request=httpx.Request("GET", "http://x"), response=httpx.Response(self.status_code))


class _FakeClient:
    def __init__(self, behavior):
        self.headers = {"Authorization": "Bearer secret-token"}
        self._behavior = behavior
        self.seen_headers = None

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def get(self, url, headers=None):
        self.seen_headers = headers
        return self._behavior(url)


def test_thumb_cdn_variant_and_proxy_to_direct_fallback(tmp_path, monkeypatch):
    monkeypatch.setenv("LENS_DATA_DIR", str(tmp_path))
    update_config({"proxyMode": "system", "apiKey": "secret-token"})

    orig_url = "https://image.civitai.com/abc/uuid/original=true/12345.jpeg"
    expected_w450 = "https://image.civitai.com/abc/uuid/width=450/12345.jpeg"
    assert online._cdn_variant_url(orig_url, 150) == expected_w450
    assert online._cdn_variant_url(orig_url, 960) == orig_url

    calls = {"proxy": 0, "direct": 0, "direct_url": None}

    def proxy_maker(cfg, timeout_override=None):
        def _fail(u):
            calls["proxy"] += 1
            raise httpx.ConnectTimeout("proxy ssl timeout")
        c = _FakeClient(_fail)
        orig_get = c.get
        def _g(url, headers=None):
            orig_get(url, headers=headers)
            assert "authorization" not in {k.lower() for k in c.headers.keys()}
            return _fail(url)
        c.get = _g
        return c

    def direct_maker(cfg, timeout_override=None):
        def _ok(u):
            calls["direct"] += 1
            calls["direct_url"] = u
            return _FakeResp(_png_bytes())
        return _FakeClient(_ok)

    monkeypatch.setattr(online, "_make_client", proxy_maker)
    monkeypatch.setattr(online, "_make_direct_client", direct_maker)

    data, ctype = online.get_online_image_bytes(orig_url, max_side=120)
    assert len(data) > 100 and "image" in ctype
    assert calls["proxy"] == 1 and calls["direct"] == 1
    assert calls["direct_url"] == expected_w450  # 直连兜底请求的也是 width=450 小图

    # 第二次应从本地缓存秒出，不再发起任何网络请求
    data2, _ = online.get_online_image_bytes(orig_url, max_side=120)
    assert data2 == data
    assert calls["direct"] == 1


def test_html_error_page_never_cached(tmp_path, monkeypatch):
    monkeypatch.setenv("LENS_DATA_DIR", str(tmp_path))
    update_config({"proxyMode": "direct"})

    html_err = b"<html>502 Bad Gateway nginx</html>" + b" " * 200
    monkeypatch.setattr(online, "_make_direct_client", lambda cfg, timeout_override=None: _FakeClient(lambda u: _FakeResp(html_err, status_code=200, ctype="text/html")))

    with pytest.raises(Exception):
        online.get_online_image_bytes("https://image.civitai.com/abc/uuid/width=450/err.jpeg", max_side=150)
    cache_dir = get_cache_dir() / "images"
    leftovers = [p for p in cache_dir.glob("*") if p.suffix != ".tmp"] if cache_dir.exists() else []
    assert not leftovers, f"Invalid HTML response must NOT be cached: {leftovers}"


def test_corrupt_cached_file_self_heals(tmp_path, monkeypatch):
    monkeypatch.setenv("LENS_DATA_DIR", str(tmp_path))
    update_config({"proxyMode": "direct"})

    url = "https://image.civitai.com/abc/uuid/width=450/heal.jpeg"
    key_hash = hashlib.md5(url.encode("utf-8")).hexdigest()
    cache_dir = get_cache_dir() / "images"
    cache_dir.mkdir(parents=True, exist_ok=True)
    bad_file = cache_dir / f"{key_hash}.jpg"
    bad_file.write_bytes(b"not-an-image-corrupted-bytes")

    monkeypatch.setattr(online, "_make_direct_client", lambda cfg, timeout_override=None: _FakeClient(lambda u: _FakeResp(_png_bytes(), ctype="image/png")))
    data, ctype = online.get_online_image_bytes(url, max_side=150)
    assert "image" in ctype and len(data) > 100
    # 坏缓存应已被替换为新的合法缓存
    assert not bad_file.exists()


def test_image_api_key_not_sent(tmp_path, monkeypatch):
    monkeypatch.setenv("LENS_DATA_DIR", str(tmp_path))
    update_config({"proxyMode": "direct", "apiKey": "my-secret-key"})

    captured = {}

    class _C(_FakeClient):
        def get(self, url, headers=None):
            captured["client_headers"] = dict(self.headers)
            return super().get(url, headers)

    monkeypatch.setattr(online, "_make_direct_client", lambda cfg, timeout_override=None: _C(lambda u: _FakeResp(_png_bytes())))
    online.get_online_image_bytes("https://image.civitai.com/abc/uuid/width=450/keytest.png", max_side=150)
    assert "authorization" not in {k.lower() for k in captured["client_headers"].keys()}
