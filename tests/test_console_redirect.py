"""回归测试：Windows GBK/cp936 标准输出重定向下启动不得因非 GBK 字符（如“・”）崩溃。"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path

import httpx


def test_serve_only_under_gbk_redirect(tmp_path: Path) -> None:
    root = Path(__file__).resolve().parents[1]
    app_py = root / "app.py"
    data_dir = tmp_path / "data"
    ready = tmp_path / "ready.json"
    log_path = tmp_path / "stdout_gbk.log"
    env = dict(os.environ)
    env["LENS_DATA_DIR"] = str(data_dir)
    env["PYTHONUTF8"] = "0"
    env["PYTHONIOENCODING"] = "gbk"

    with open(log_path, "wb") as lf:
        proc = subprocess.Popen(
            [sys.executable, str(app_py), "--serve-only", "--port", "0",
             "--data-dir", str(data_dir), "--ready-file", str(ready)],
            cwd=str(tmp_path), env=env, stdout=lf, stderr=subprocess.STDOUT,
        )
        try:
            deadline = time.time() + 25
            info = None
            while time.time() < deadline:
                if proc.poll() is not None:
                    raise AssertionError(f"process exited early under cp936 stdout: code={proc.returncode}, log={log_path.read_text(encoding='utf-8', errors='replace')[-600:]}")
                if ready.is_file() and ready.stat().st_size > 0:
                    try:
                        info = json.loads(ready.read_text(encoding="utf-8"))
                        break
                    except Exception:
                        pass
                time.sleep(0.25)
            assert info and info.get("url"), "ready file not produced in time"
            with httpx.Client(timeout=10) as client:
                r = client.get(info["url"])
                assert r.status_code == 200
                assert "LoRA Lens" in r.text
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except Exception:
                proc.kill()
