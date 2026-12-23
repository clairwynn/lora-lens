"""本地 HTTP 服务：绑定 127.0.0.1 随机端口，基于会话令牌鉴权，提供 API 与静态前端。"""

from __future__ import annotations

import json
import mimetypes
import os
import secrets
import threading
import urllib.parse
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from . import APP_NAME_CN, __version__
from .config import load_config
from .local_files import IMAGE_EXTS, get_local_image_bytes
from .online import get_online_image_bytes
from .service import dispatch_api


class LensHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, server_address, handler_cls, base_dir: Path, token: str):
        super().__init__(server_address, handler_cls)
        self.base_dir = base_dir
        self.frontend_dir = (base_dir / "frontend").resolve()
        self.assets_dir = (base_dir / "assets").resolve()
        self.token = token
        self.shutdown_event = threading.Event()

    def shutdown(self):
        self.shutdown_event.set()
        super().shutdown()


class LensHandler(BaseHTTPRequestHandler):
    server: LensHTTPServer
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        # 静默常规请求日志，避免污染控制台；异常仍在接口中返回
        pass

    def _send_json(self, obj: Any, status: int = 200, extra_headers: dict[str, str] | None = None) -> None:
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _send_bytes(self, data: bytes, content_type: str, status: int = 200, cache: str = "no-cache", extra_headers: dict[str, str] | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "DENY")
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _authorized(self, query: dict[str, list[str]]) -> bool:
        # 1) 请求头 X-Lens-Token
        if self.headers.get("X-Lens-Token") == self.server.token:
            return True
        # 2) 查询参数 token
        qtoken = (query.get("token") or [""])[0]
        if qtoken and secrets.compare_digest(qtoken, self.server.token):
            return True
        # 3) Cookie lens_token（供 <img> / <video> 自动携带）
        cookie_header = self.headers.get("Cookie", "")
        if cookie_header:
            try:
                c = SimpleCookie()
                c.load(cookie_header)
                if "lens_token" in c and secrets.compare_digest(c["lens_token"].value, self.server.token):
                    return True
            except Exception:
                pass
        return False

    def _origin_host_port_ok(self, url_str: str) -> bool:
        try:
            u = urllib.parse.urlsplit(url_str)
            if u.scheme != "http":
                return False
            host = (u.hostname or "").lower()
            if host not in ("127.0.0.1", "localhost", "::1"):
                return False
            port = u.port if u.port is not None else 80
            return port == int(self.server.server_address[1])
        except Exception:
            return False

    def _is_same_origin_api_request(self) -> bool:
        """校验浏览器请求来源（存在时严格核对），阻止跨站与同机跨端口网页蹭 Cookie 调用。"""
        sfs = (self.headers.get("Sec-Fetch-Site") or "").strip().lower()
        if sfs == "cross-site":
            return False
        origin = (self.headers.get("Origin") or "").strip()
        if origin and origin.lower() != "null" and not self._origin_host_port_ok(origin):
            return False
        referer = (self.headers.get("Referer") or "").strip()
        if referer and not self._origin_host_port_ok(referer):
            return False
        return True

    def _reject_forbidden(self, msg: str = "请求来源校验失败，已拒绝", status: int = 403) -> None:
        self._send_json({"ok": False, "error": msg}, status=status, extra_headers={"Connection": "close"})
        self.close_connection = True

    def _safe_serve_file(self, root: Path, rel: str) -> bool:
        try:
            target = (root / rel).resolve()
            if not str(target).startswith(str(root.resolve()) + os.sep) and target != root.resolve():
                return False
            if not target.is_file():
                return False
            ctype, _ = mimetypes.guess_type(str(target))
            if not ctype:
                ext = target.suffix.lower()
                ctype = {".js": "application/javascript", ".mjs": "application/javascript", ".css": "text/css", ".svg": "image/svg+xml"}.get(ext, "application/octet-stream")
            if target.suffix.lower() in (".js", ".mjs"):
                ctype = "application/javascript; charset=utf-8"
            elif target.suffix.lower() == ".css":
                ctype = "text/css; charset=utf-8"
            self._send_bytes(target.read_bytes(), ctype, cache="no-cache")
            return True
        except Exception:
            return False

    def do_GET(self):
        try:
            self._do_GET_inner()
        except (ConnectionAbortedError, BrokenPipeError, ConnectionResetError):
            pass

    def _do_GET_inner(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)

        if path in ("/", "/index.html"):
            idx = self.server.frontend_dir / "index.html"
            if not idx.is_file():
                self._send_json({"error": "前端文件不存在"}, 404)
                return
            html = idx.read_text(encoding="utf-8")
            boot = f'<script>window.__LENS_TOKEN__={json.dumps(self.server.token)};window.__APP_VERSION__={json.dumps(__version__)};</script>'
            html = html.replace("<!--LENS_BOOTSTRAP-->", boot)
            self._send_bytes(
                html.encode("utf-8"),
                "text/html; charset=utf-8",
                cache="no-cache",
                extra_headers={"Set-Cookie": f"lens_token={self.server.token}; Path=/; SameSite=Strict; HttpOnly"},
            )
            return

        if path.startswith("/api/") and not self._is_same_origin_api_request():
            self._reject_forbidden("已拒绝跨站或跨端口的接口请求")
            return

        if not self._authorized(query):
            self._send_json({"ok": False, "error": "未授权的请求"}, status=403, extra_headers={"Connection": "close"})
            return

        if path == "/api/ping":
            self._send_json({"ok": True, "name": APP_NAME_CN, "version": __version__})
            return

        if path == "/api/image":
            p = (query.get("path") or [""])[0]
            try:
                w = int((query.get("w") or ["0"])[0] or 0)
            except ValueError:
                w = 0
            try:
                data, ctype = get_local_image_bytes(p, max_side=w)
                self._send_bytes(data, ctype, cache="private, max-age=86400")
            except ValueError as e:
                self._send_json({"ok": False, "error": str(e)}, status=400)
            except Exception as e:
                self._send_json({"ok": False, "error": str(e)}, status=502)
            return

        if path == "/api/online-image":
            u = (query.get("url") or [""])[0]
            try:
                w = int((query.get("w") or ["0"])[0] or 0)
            except ValueError:
                w = 0
            try:
                data, ctype = get_online_image_bytes(u, max_side=w)
                self._send_bytes(data, ctype, cache="private, max-age=86400, immutable")
            except Exception as e:
                self._send_json({"ok": False, "error": str(e)}, status=404)
            return

        if path.startswith("/assets/"):
            if self._safe_serve_file(self.server.assets_dir, path[len("/assets/"):]):
                return
            self._send_json({"error": "Not found"}, 404)
            return

        # 其他路径尝试 frontend 静态目录
        if self._safe_serve_file(self.server.frontend_dir, path.lstrip("/")):
            return
        self._send_json({"error": "Not found"}, 404)

    def do_POST(self):
        try:
            self._do_POST_inner()
        except (ConnectionAbortedError, BrokenPipeError, ConnectionResetError):
            pass

    def _do_POST_inner(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)

        # 先检查请求来源与声明长度（超限直接拒绝并关闭连接，不接收超大包）
        if path.startswith("/api/") and not self._is_same_origin_api_request():
            self._reject_forbidden("已拒绝跨站或跨端口的接口请求")
            return
        max_body = 32 * 1024 * 1024
        try:
            length = max(0, int(self.headers.get("Content-Length") or 0))
        except ValueError:
            length = 0
        if length > max_body:
            self._reject_forbidden("请求体超过 32MB 上限", status=413)
            return

        if length > 0 and path not in ("/api/shutdown",):
            ctype = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
            if ctype and ctype != "application/json":
                self._reject_forbidden("接口仅接受 application/json 请求体", status=415)
                return

        # 无论鉴权成功与否，先按声明长度读完请求体，避免长连接残留字节污染下一个请求
        raw = self.rfile.read(length) if length > 0 else b"{}"

        if not self._authorized(query):
            self._send_json({"ok": False, "error": "未授权的请求"}, status=403, extra_headers={"Connection": "close"})
            self.close_connection = True
            return

        if path == "/api/shutdown":
            self._send_json({"ok": True, "message": "正在关闭服务"})

            def _do_shutdown():
                import time
                time.sleep(0.2)
                self.server.shutdown()

            threading.Thread(target=_do_shutdown, daemon=True).start()
            return

        if not path.startswith("/api/"):
            self._send_json({"ok": False, "error": "未知的接口路径"}, status=404)
            return

        action = path[len("/api/"):]
        try:
            body = json.loads(raw.decode("utf-8")) if raw.strip() else {}
            if not isinstance(body, dict):
                raise ValueError("请求体必须是 JSON 对象")
        except Exception as e:
            self._send_json({"ok": False, "error": f"请求 JSON 解析失败：{e}"}, status=400)
            return

        try:
            result = dispatch_api(action, body)
            self._send_json(result)
        except Exception as e:
            self._send_json({"ok": False, "error": str(e), "error_type": type(e).__name__})


def create_server(base_dir: Path, port: int = 0) -> LensHTTPServer:
    token = secrets.token_hex(24)
    httpd = LensHTTPServer(("127.0.0.1", port), LensHandler, Path(base_dir), token)
    return httpd
