"""图床缓存并发安全回归测试：并发拉取同一图片的不同尺寸不得竞争临时文件或重复下载。"""

from __future__ import annotations

import concurrent.futures
import io
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from PIL import Image

from backend import online


@pytest.fixture()
def isolated_image_env(tmp_path, monkeypatch):
    monkeypatch.setenv("LENS_DATA_DIR", str(tmp_path))
    from backend.config import update_config
    update_config({"proxyMode": "direct", "apiKey": ""})
    return tmp_path


def test_concurrent_image_cache_no_race_and_single_download(isolated_image_env):
    buf = io.BytesIO()
    Image.new("RGB", (320, 480), (64, 128, 220)).save(buf, format="PNG")
    png_bytes = buf.getvalue()

    hits = []
    hits_lock = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            with hits_lock:
                hits.append(self.path)
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(png_bytes)))
            self.end_headers()
            self.wfile.write(png_bytes)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    from backend.config import update_config
    update_config({"webBaseUrl": f"http://127.0.0.1:{srv.server_address[1]}"})
    url = f"http://127.0.0.1:{srv.server_address[1]}/img/cover_test.png"

    try:
        def worker(i):
            data, ctype = online.get_online_image_bytes(url, max_side=120 if i % 2 == 0 else 960)
            assert ctype in ("image/png", "image/jpeg", "image/webp") and len(data) > 50

        with concurrent.futures.ThreadPoolExecutor(max_workers=16) as pool:
            futs = [pool.submit(worker, i) for i in range(32)]
            for f in futs:
                f.result(timeout=30)

        # 锁内二次检查保证 32 个并发请求只向源站下载 1 次原图
        assert len(hits) == 1
        from backend.config import get_cache_dir
        cache_imgs = get_cache_dir() / "images"
        assert cache_imgs.is_dir()
        leftovers = [p.name for p in cache_imgs.glob("*.tmp")]
        assert leftovers == []
    finally:
        srv.shutdown()
