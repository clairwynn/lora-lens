"""LoRA Lens・透镜 桌面应用入口。

支持三种运行方式：
1. 正常桌面模式：启动本地 HTTP 服务 + pywebview 原生窗口（Edge WebView2）；
2. 浏览器兜底模式：若 WebView2 不可用或加 --browser 参数，自动用系统默认浏览器打开界面；
3. 纯服务模式：--serve-only（仅启动本地接口服务，供自动化端到端测试使用）。
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import time
import webbrowser
from pathlib import Path

if __package__ is None:
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

# 防止从命令行/启动器重定向 stdout/stderr（如 Windows 默认 GBK/cp936）时日志含“・”等字符触发 UnicodeEncodeError 导致启动崩溃
for _sname in ("stdout", "stderr"):
    _s = getattr(sys, _sname, None)
    if _s is not None and hasattr(_s, "reconfigure"):
        try:
            _s.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass


def get_resource_dir() -> Path:
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        return Path(sys._MEIPASS)  # type: ignore[attr-defined]
    return Path(__file__).resolve().parent


from backend import APP_NAME_CN, __version__  # noqa: E402
from backend.server import create_server  # noqa: E402
from backend.service import set_dialog_handler  # noqa: E402


def _native_dialog_handler(kind: str, opts: dict):
    import webview

    wins = webview.windows
    if not wins:
        return []
    win = wins[0]
    initial_dir = opts.get("directory") or opts.get("initial_dir") or ""

    if kind == "pick_files":
        res = win.create_file_dialog(
            webview.OPEN_DIALOG,
            directory=initial_dir,
            allow_multiple=True,
            file_types=(
                "模型文件 (*.safetensors;*.gguf;*.ckpt)",
                "SafeTensors 模型 (*.safetensors)",
                "GGUF 模型 (*.gguf)",
                "所有文件 (*.*)",
            ),
        )
        return list(res or [])

    if kind == "pick_folder":
        res = win.create_file_dialog(
            webview.FOLDER_DIALOG,
            directory=initial_dir,
            allow_multiple=False,
        )
        return list(res or [])

    if kind == "pick_images":
        res = win.create_file_dialog(
            webview.OPEN_DIALOG,
            directory=initial_dir,
            allow_multiple=True,
            file_types=(
                "图片文件 (*.png;*.webp)",
                "PNG 图片 (*.png)",
                "WebP 图片 (*.webp)",
                "所有文件 (*.*)",
            ),
        )
        return list(res or [])

    if kind == "pick_config":
        res = win.create_file_dialog(
            webview.OPEN_DIALOG,
            directory=initial_dir,
            allow_multiple=False,
            file_types=(
                "训练配置文件 (*.yaml;*.yml;*.toml;*.json)",
                "YAML 配置 (*.yaml;*.yml)",
                "TOML 配置 (*.toml)",
                "JSON 配置 (*.json)",
                "所有文件 (*.*)",
            ),
        )
        return list(res or [])

    if kind == "pick_save":
        fmt = (opts.get("format") or "csv").lower()
        default_name = opts.get("default_name") or ("汇总表.csv" if fmt == "csv" else "导出.json")
        if fmt == "csv":
            types = ("CSV 表格 (*.csv)", "所有文件 (*.*)")
        elif fmt == "json":
            types = ("JSON 文件 (*.json)", "所有文件 (*.*)")
        elif fmt in ("md", "markdown"):
            types = ("Markdown 文档 (*.md)", "所有文件 (*.*)")
        elif fmt == "safetensors":
            types = ("SafeTensors 模型 (*.safetensors)", "所有文件 (*.*)")
        else:
            types = ("所有文件 (*.*)",)
        res = win.create_file_dialog(
            webview.SAVE_DIALOG,
            directory=initial_dir,
            save_filename=default_name,
            file_types=types,
        )
        return list(res or [])

    return []


def _bind_native_drop(window) -> None:
    from webview.dom import DOMEventHandler

    def _on_drop(event):
        try:
            # 先立刻让前端收起拖拽蒙层，再导入解析出的本地路径，避免蒙层残留
            window.evaluate_js(
                "document.body.classList.remove('is-dragover','native-dragging');"
                "var _d=document.getElementById('drop-overlay');if(_d){_d.hidden=true;_d.style.display='none';_d.classList.remove('visible','show','active');}"
                "if(window.LensApp&&window.LensApp.hideDropOverlay){window.LensApp.hideDropOverlay();}"
            )
            dt = (event or {}).get("dataTransfer") or {}
            files = dt.get("files") or []
            paths: list[str] = []
            for f in files:
                if isinstance(f, dict):
                    p = f.get("pywebviewFullPath")
                    if p and p not in paths:
                        paths.append(p)
            payload = json.dumps(paths, ensure_ascii=False)
            window.evaluate_js(f"window.LensApp && window.LensApp.onNativeDrop({payload});")
        except Exception as exc:
            print("[LoRALens] drop handler error:", exc)

    try:
        window.dom.body.on(
            "drop",
            DOMEventHandler(_on_drop, prevent_default=True, stop_propagation=True),
        )
    except Exception as exc:
        print("[LoRALens] bind native drop failed:", exc)


# ---------------------------------------------------------------------------
# Windows 无边框窗口（保留边缘缩放 / Aero Snap / 最大化避让任务栏 / 原生拖动）
# ---------------------------------------------------------------------------

_WNDPROC_KEEPALIVE: list = []  # 强引用防 GC 回收回调指针

if sys.platform == "win32":
    import ctypes
    from ctypes import wintypes

    _user32 = ctypes.windll.user32
    _dwmapi = ctypes.windll.dwmapi

    _WNDPROC = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)

    _user32.GetWindowLongPtrW.restype = ctypes.c_ssize_t
    _user32.GetWindowLongPtrW.argtypes = [wintypes.HWND, ctypes.c_int]
    _user32.SetWindowLongPtrW.restype = ctypes.c_ssize_t
    _user32.SetWindowLongPtrW.argtypes = [wintypes.HWND, ctypes.c_int, ctypes.c_ssize_t]
    _user32.CallWindowProcW.restype = ctypes.c_ssize_t
    _user32.CallWindowProcW.argtypes = [ctypes.c_ssize_t, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    _user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
    _user32.IsZoomed.argtypes = [wintypes.HWND]
    _user32.IsWindow.argtypes = [wintypes.HWND]
    _user32.ReleaseCapture.restype = wintypes.BOOL
    _user32.SendMessageW.restype = ctypes.c_ssize_t
    _user32.SendMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    _user32.PostMessageW.restype = wintypes.BOOL
    _user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    _user32.GetCursorPos.argtypes = [ctypes.POINTER(wintypes.POINT)]
    _user32.GetCursorPos.restype = wintypes.BOOL
    _user32.GetParent.restype = wintypes.HWND
    _user32.GetParent.argtypes = [wintypes.HWND]
    _user32.MonitorFromWindow.restype = wintypes.HANDLE
    _user32.MonitorFromWindow.argtypes = [wintypes.HWND, wintypes.DWORD]
    _user32.GetMonitorInfoW.argtypes = [wintypes.HANDLE, ctypes.c_void_p]
    _user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    _ENUMWNDPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    _user32.EnumChildWindows.argtypes = [wintypes.HWND, _ENUMWNDPROC, wintypes.LPARAM]
    _user32.CreateWindowExW.restype = wintypes.HWND
    _user32.CreateWindowExW.argtypes = [
        wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD,
        ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
        wintypes.HWND, wintypes.HMENU, wintypes.HINSTANCE, wintypes.LPVOID,
    ]
    _user32.DestroyWindow.argtypes = [wintypes.HWND]
    _user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    _user32.SetWindowPos.argtypes = [
        wintypes.HWND, wintypes.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.UINT,
    ]
    _user32.SetLayeredWindowAttributes.argtypes = [wintypes.HWND, wintypes.DWORD, ctypes.c_byte, wintypes.DWORD]
    try:
        _user32.GetDpiForWindow.argtypes = [wintypes.HWND]
        _user32.GetDpiForWindow.restype = wintypes.UINT
    except AttributeError:
        pass

    class _MONITORINFO(ctypes.Structure):
        _fields_ = [
            ("cbSize", wintypes.DWORD),
            ("rcMonitor", wintypes.RECT),
            ("rcWork", wintypes.RECT),
            ("dwFlags", wintypes.DWORD),
        ]

    class _MINMAXINFO(ctypes.Structure):
        _fields_ = [
            ("ptReserved", wintypes.POINT),
            ("ptMaxSize", wintypes.POINT),
            ("ptMaxPosition", wintypes.POINT),
            ("ptMinTrackSize", wintypes.POINT),
            ("ptMaxTrackSize", wintypes.POINT),
        ]


def _resolve_hwnd(window) -> int:
    """获取 pywebview WinForms 窗口的原生顶层 HWND（含多层兼容与顶层校验）。"""
    native = getattr(window, "native", None)
    for obj in (native, getattr(native, "form", None), getattr(native, "_form", None)):
        h = getattr(obj, "Handle", None)
        if h is not None:
            try:
                if hasattr(h, "ToInt64"):
                    val = int(h.ToInt64())
                else:
                    val = int(h)
                if val and (sys.platform != "win32" or (_user32.IsWindow(val) and not _user32.GetParent(val))):
                    return val
            except Exception:
                pass
    return 0


def _setup_win32_frameless(window, enabled: bool) -> dict:
    """安装无边框 WndProc 子类化。返回控制上下文供 WindowBridge 调用。"""
    ctx = {"hwnd": 0, "frameless": False, "old_proc": 0, "callback": None, "enabled_flag": bool(enabled)}
    if sys.platform != "win32" or not enabled:
        return ctx

    hwnd = _resolve_hwnd(window)
    if not hwnd:
        print("[LoRALens] 未获取到原生 HWND，无边框缩放增强未启用")
        return ctx

    GWL_STYLE = -16
    GWLP_WNDPROC = -4
    WS_CAPTION = 0x00C00000
    WS_THICKFRAME = 0x00040000
    WS_MINIMIZEBOX = 0x00020000
    WS_MAXIMIZEBOX = 0x00010000
    WS_SYSMENU = 0x00080000
    WS_CLIPCHILDREN = 0x02000000

    WM_NCCALCSIZE = 0x0083
    WM_NCHITTEST = 0x0084
    WM_GETMINMAXINFO = 0x0024
    HTCLIENT = 1

    style = _user32.GetWindowLongPtrW(hwnd, GWL_STYLE)
    # 保留 WS_CAPTION 样式位（Electron/Chromium/VS Code 无边框标准做法：依靠 WM_NCCALCSIZE=0 将标题栏压缩为 0，
    # 既保证视觉零标题栏，又保留窗口非客户区框架身份供 WebView2 app-region 稳定识别、DWM 阴影与 Aero Snap）
    new_style = style | WS_THICKFRAME | WS_MINIMIZEBOX | WS_MAXIMIZEBOX | WS_SYSMENU | WS_CLIPCHILDREN
    _user32.SetWindowLongPtrW(hwnd, GWL_STYLE, new_style)

    # Windows 11 圆角窗口（Win10 不支持该属性时静默忽略）
    try:
        pref = ctypes.c_int(2)  # DWMWCP_ROUND
        _dwmapi.DwmSetWindowAttribute(wintypes.HWND(hwnd), wintypes.DWORD(33), ctypes.byref(pref), ctypes.sizeof(pref))
    except Exception:
        pass

    def _enable_wv2_nonclient():
        """开启 WebView2 原生非客户区支持（识别 CSS app-region: drag / no-drag）。"""
        try:
            native = getattr(window, "native", None)
            wb = getattr(native, "browser", None)
            wv = getattr(wb, "webview", None)
            core = getattr(wv, "CoreWebView2", None)
            if core is not None:
                core.Settings.IsNonClientRegionSupportEnabled = True
                return True
        except Exception as exc:
            print("[LoRALens] enable IsNonClientRegionSupportEnabled failed:", exc, flush=True)
        return False

    def _wnd_proc(h: int, msg: int, wparam: int, lparam: int) -> int:
        try:
            if msg == 0x0082 and ctx.get("old_proc"):  # WM_NCDESTROY：恢复原始 WndProc
                ctx["frameless"] = False
                res = _user32.CallWindowProcW(ctx["old_proc"], h, msg, wparam, lparam)
                if _user32.IsWindow(h):
                    _user32.SetWindowLongPtrW(wintypes.HWND(h), GWLP_WNDPROC, ctx["old_proc"])
                return res
            if msg == 0x0085:  # WM_NCPAINT：不绘制任何非客户区边框/标题栏背景
                return 0
            if msg == 0x0086:  # WM_NCACTIVATE：直接返回 1，禁止绘制非客户区标题栏（消除激活/失活白边闪线）
                return 1
            if msg == WM_NCCALCSIZE and wparam:
                # 客户区覆盖窗口矩形；最大化时精确对齐显示器工作区 rcWork，消除保留 WS_CAPTION 带来的 ±9px 边框外扩，确保绝不遮挡任务栏
                if _user32.IsZoomed(h):
                    try:
                        mon = _user32.MonitorFromWindow(h, 2)
                        mi = _MONITORINFO()
                        mi.cbSize = ctypes.sizeof(_MONITORINFO)
                        if _user32.GetMonitorInfoW(mon, ctypes.byref(mi)):
                            rc_out = wintypes.RECT.from_address(lparam)
                            rc_out.left = mi.rcWork.left
                            rc_out.top = mi.rcWork.top
                            rc_out.right = mi.rcWork.right
                            rc_out.bottom = mi.rcWork.bottom
                    except Exception:
                        pass
                return 0
            if msg == WM_GETMINMAXINFO:
                res = _user32.CallWindowProcW(ctx["old_proc"], h, msg, wparam, lparam)
                try:
                    mon = _user32.MonitorFromWindow(h, 2)  # MONITOR_DEFAULTTONEAREST
                    mi = _MONITORINFO()
                    mi.cbSize = ctypes.sizeof(_MONITORINFO)
                    if _user32.GetMonitorInfoW(mon, ctypes.byref(mi)):
                        mmi = _MINMAXINFO.from_address(lparam)
                        rc_w = mi.rcWork
                        rc_m = mi.rcMonitor
                        mmi.ptMaxPosition.x = rc_w.left - rc_m.left
                        mmi.ptMaxPosition.y = rc_w.top - rc_m.top
                        mmi.ptMaxSize.x = rc_w.right - rc_w.left
                        mmi.ptMaxSize.y = rc_w.bottom - rc_w.top
                except Exception:
                    pass
                return res
            if msg == WM_NCHITTEST:
                # 不提供四边四角隐形拉伸热区：主窗口非客户区一律返回 HTCLIENT；
                # 网页内的顶部拖动/双击最大化由 WebView2 非客户区支持（CSS app-region）原生处理
                return HTCLIENT
        except Exception as exc:
            print("[LoRALens] wnd_proc error:", exc, flush=True)
        return _user32.CallWindowProcW(ctx["old_proc"], h, msg, wparam, lparam)

    cb = _WNDPROC(_wnd_proc)
    old_proc = _user32.GetWindowLongPtrW(hwnd, GWLP_WNDPROC)
    ctx["hwnd"] = hwnd
    ctx["old_proc"] = old_proc
    ctx["callback"] = cb
    ctx["frameless"] = True
    _WNDPROC_KEEPALIVE.append(cb)

    _user32.SetWindowLongPtrW(hwnd, GWLP_WNDPROC, ctypes.cast(cb, ctypes.c_void_p).value)
    # SWP_FRAMECHANGED 让新窗口样式立即生效
    ctypes.windll.user32.SetWindowPos(wintypes.HWND(hwnd), None, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0004 | 0x0020 | 0x0040)
    ctx["enable_wv2_nonclient"] = _enable_wv2_nonclient
    print(f"[LoRALens] 无边框窗口已启用（右上角 Win11 窗控）hwnd={hwnd}", flush=True)
    return ctx


def _teardown_win32(ctx: dict) -> None:
    if not ctx.get("frameless") or sys.platform != "win32":
        return
    try:
        hwnd = ctx.get("hwnd")
        if hwnd and _user32.IsWindow(hwnd) and ctx.get("old_proc"):
            _user32.SetWindowLongPtrW(wintypes.HWND(hwnd), -4, ctx["old_proc"])
    except Exception:
        pass
    ctx["frameless"] = False


class _WindowBridge:
    """暴露给前端右上角窗控按钮的 pywebview JS API（属性均用 _ 前缀，避免 pywebview 递归扫描原生窗口 COM 对象）。"""

    def __init__(self):
        self._window = None
        self._wctx: dict = {"hwnd": 0, "frameless": False, "old_proc": 0}

    def win_control(self, action: str):
        w = self._window
        if w is None:
            return {"ok": False, "error": "window not ready"}
        # 统一切到窗口自身 UI 线程执行，保证 WinForms 状态机与 COM 访问安全
        try:
            native = getattr(w, "native", None)
            if native is not None and hasattr(native, "Invoke") and getattr(native, "InvokeRequired", False):
                from System import Action as _NetAction  # type: ignore
                box = []
                native.Invoke(_NetAction(lambda: box.append(self._win_control_ui(action))))
                return box[0] if box else {"ok": False, "error": "empty result"}
        except Exception:
            pass
        return self._win_control_ui(action)

    def _win_control_ui(self, action: str):
        w = self._window
        act = str(action or "").strip().lower()
        if w is None:
            return {"ok": False, "error": "window not ready"}
        hwnd = _resolve_hwnd(w) or self._wctx.get("hwnd")
        # 若 WinForms 在极端情况下重建了窗口句柄，自动重挂无边框子类
        if (self._wctx.get("frameless") and hwnd and hwnd != self._wctx.get("hwnd")) or (
            self._wctx.get("enabled_flag") and not self._wctx.get("frameless")
        ):
            try:
                self._wctx = _setup_win32_frameless(w, True)
                hwnd = self._wctx.get("hwnd") or hwnd
            except Exception:
                pass
        try:
            if act in ("is_maximized", "state"):
                is_max = bool(_user32.IsZoomed(hwnd)) if (sys.platform == "win32" and hwnd) else bool(getattr(w, "maximized", False))
                if self._wctx.get("enable_wv2_nonclient"):
                    self._wctx["enable_wv2_nonclient"]()
                return {"ok": True, "maximized": is_max, "frameless": bool(self._wctx.get("frameless"))}
            if act == "minimize":
                w.minimize()
                return {"ok": True, "maximized": False}
            if act in ("toggle_max", "maximize", "restore"):
                cur_max = bool(_user32.IsZoomed(hwnd)) if (sys.platform == "win32" and hwnd) else False
                if act == "maximize" or (act == "toggle_max" and not cur_max):
                    w.maximize()
                else:
                    w.restore()
                new_max = bool(_user32.IsZoomed(hwnd)) if (sys.platform == "win32" and hwnd) else (act != "restore")
                return {"ok": True, "maximized": new_max}
            if act == "close":
                w.destroy()
                return {"ok": True}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}
        return {"ok": False, "error": f"unknown action {act}"}


def main() -> int:
    parser = argparse.ArgumentParser(description=APP_NAME_CN)
    parser.add_argument("--browser", action="store_true", help="使用系统默认浏览器打开界面而非内嵌窗口")
    parser.add_argument("--serve-only", action="store_true", help="仅启动本地服务（测试/高级用法）")
    parser.add_argument("--port", type=int, default=0, help="指定本地服务端口（默认 0 随机分配）")
    parser.add_argument("--data-dir", default="", help="覆盖配置与缓存目录（默认 %APPDATA%\\LoRALens）")
    parser.add_argument("--ready-file", default="", help="服务启动后将 {url, token, pid} 写入该文件，便于外部测试")
    args = parser.parse_args()

    if args.data_dir:
        os.environ["LENS_DATA_DIR"] = args.data_dir

    resource_dir = get_resource_dir()
    httpd = create_server(resource_dir, port=args.port)
    host, port = httpd.server_address[0], httpd.server_address[1]
    url = f"http://{host}:{port}/"

    server_thread = threading.Thread(target=httpd.serve_forever, name="LensHTTPServer", daemon=True)
    server_thread.start()

    if args.serve_only or args.browser:
        # 无 pywebview 原生窗口宿主时保持 None，使后端返回 native_unavailable=True，前端回退到页面内输入路径
        set_dialog_handler(None)
    else:
        set_dialog_handler(_native_dialog_handler)

    if args.ready_file:
        try:
            Path(args.ready_file).write_text(
                json.dumps({"url": url, "token": httpd.token, "pid": os.getpid(), "port": port}, ensure_ascii=False),
                encoding="utf-8",
            )
        except Exception as exc:
            print("[LoRALens] write ready file failed:", exc)

    print(f"[LoRALens] {APP_NAME_CN} v{__version__} serving at {url}")

    if args.serve_only:
        try:
            while not httpd.shutdown_event.is_set():
                time.sleep(0.3)
        except KeyboardInterrupt:
            pass
        httpd.shutdown()
        return 0

    # 浏览器兜底或强制浏览器模式
    if args.browser:
        webbrowser.open(url)
        try:
            while not httpd.shutdown_event.is_set():
                time.sleep(0.3)
        except KeyboardInterrupt:
            pass
        httpd.shutdown()
        return 0

    try:
        import webview
        from backend.config import load_config

        titlebar_mode = str(load_config().get("windowTitleBar") or "frameless").lower()
        use_frameless = titlebar_mode != "native"
        bridge = _WindowBridge()

        window = webview.create_window(
            APP_NAME_CN,
            url,
            width=1380,
            height=900,
            min_size=(1100, 700),
            text_select=True,
            background_color="#F2F2F7",
            frameless=False,  # 先按标准 Sizable 框架创建（保留系统阴影/Aero Snap/边框状态机），随后在 UI 线程去 WS_CAPTION
            easy_drag=False,
            js_api=bridge,
        )
        bridge._window = window

        def _on_loaded():
            # 步骤 1（无边框模式）：先确保 IsNonClientRegionSupportEnabled 开启。
            # 微软官方说明该开关在下一次导航才生效；若首次加载时未开启，设为 True 后异步 Reload 一次并等待下次 loaded。
            if use_frameless:
                reload_needed = []
                wv_box = []

                def _ensure_nc_flag():
                    try:
                        native_obj = getattr(window, "native", None)
                        wb = getattr(native_obj, "browser", None)
                        wv = getattr(wb, "webview", None)
                        core = getattr(wv, "CoreWebView2", None)
                        wv_box.append((wv, core))
                        if core is not None and not bool(core.Settings.IsNonClientRegionSupportEnabled):
                            core.Settings.IsNonClientRegionSupportEnabled = True
                            reload_needed.append(True)
                    except Exception as exc:
                        print("[LoRALens] ensure IsNonClientRegionSupportEnabled failed:", exc, flush=True)

                try:
                    native = getattr(window, "native", None)
                    if native is not None and hasattr(native, "Invoke") and getattr(native, "InvokeRequired", False):
                        from System import Action as _NetAction  # type: ignore
                        native.Invoke(_NetAction(_ensure_nc_flag))
                    else:
                        _ensure_nc_flag()
                except Exception:
                    _ensure_nc_flag()

                if reload_needed:
                    print("[LoRALens] IsNonClientRegionSupportEnabled 已开启，重载页面使其生效…", flush=True)
                    def _reload_ui():
                        try:
                            wv_obj = wv_box[0][0] if wv_box and wv_box[0][0] is not None else None
                            core_obj = wv_box[0][1] if wv_box else None
                            if core_obj is not None:
                                core_obj.Reload()
                            elif wv_obj is not None:
                                wv_obj.Reload()
                            else:
                                window.load_url(url)
                        except Exception as exc:
                            print("[LoRALens] reload failed:", exc, flush=True)
                    try:
                        native = getattr(window, "native", None)
                        if native is not None and hasattr(native, "Invoke") and getattr(native, "InvokeRequired", False):
                            from System import Action as _NetAction  # type: ignore
                            native.Invoke(_NetAction(_reload_ui))
                        else:
                            _reload_ui()
                    except Exception:
                        _reload_ui()
                    return

            # 步骤 2：正式安装无边框样式与原生窗口桥标记
            # 注意：evaluate_js 绝不能在 UI 线程 Invoke 内同步调用（会阻塞消息泵死锁）。
            _bind_native_drop(window)
            if use_frameless and not bridge._wctx.get("frameless"):
                def _apply_frameless_ui():
                    if not bridge._wctx.get("frameless"):
                        bridge._wctx = _setup_win32_frameless(window, True)
                try:
                    native = getattr(window, "native", None)
                    if native is not None and hasattr(native, "Invoke") and getattr(native, "InvokeRequired", False):
                        from System import Action as _NetAction  # type: ignore
                        native.Invoke(_NetAction(_apply_frameless_ui))
                    else:
                        _apply_frameless_ui()
                except Exception as exc:
                    print("[LoRALens] invoke frameless failed, fallback direct:", exc, flush=True)
                    _apply_frameless_ui()
            try:
                is_frameless = bool(bridge._wctx.get("frameless")) if use_frameless else False
                window.evaluate_js(
                    f"window.__LENS_FRAMELESS__ = {str(is_frameless).lower()}; window.dispatchEvent(new Event('lens-window-mode'));"
                )
            except Exception as exc:
                print("[LoRALens] post frameless js failed:", exc, flush=True)

        def _on_closed():
            _teardown_win32(bridge._wctx)
            httpd.shutdown_event.set()
            try:
                httpd.shutdown()
            except Exception:
                pass

        window.events.loaded += _on_loaded
        window.events.closed += _on_closed

        # 自动化测试专用：通过环境变量指定 WebView2 远程调试端口（正常使用不设置即不开启）
        if os.environ.get("LENS_REMOTE_DEBUG_PORT"):
            try:
                webview.settings["REMOTE_DEBUGGING_PORT"] = int(os.environ["LENS_REMOTE_DEBUG_PORT"])
            except Exception:
                pass

        # icon 参数仅在支持的平台生效（Windows 使用 exe 内嵌图标）
        icon_path = resource_dir / "assets" / "icon.ico"
        start_kwargs = {"debug": False, "gui": "edgechromium"}
        # 指定 LENS_DATA_DIR 时（如测试隔离环境）将 WebView2 缓存目录一并隔离，避免多实例共用 UDF 互相干扰
        if os.environ.get("LENS_DATA_DIR"):
            start_kwargs["storage_path"] = str(Path(os.environ["LENS_DATA_DIR"]) / "webview_profile")
        if icon_path.is_file() and sys.platform != "win32":
            start_kwargs["icon"] = str(icon_path)
        webview.start(**start_kwargs)

        # 窗口关闭后确保服务停止，进程干净退出
        httpd.shutdown_event.set()
        try:
            httpd.shutdown()
        except Exception:
            pass
        return 0
    except Exception as exc:
        print(f"[LoRALens] 原生窗口启动失败，自动回退到系统默认浏览器：{exc}")
        try:
            webbrowser.open(url)
            while not httpd.shutdown_event.is_set():
                time.sleep(0.3)
        except KeyboardInterrupt:
            pass
        httpd.shutdown()
        return 0


if __name__ == "__main__":
    sys.exit(main())
