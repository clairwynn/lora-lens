"""v1.0.4 全面审查回归测试：单文件红线（含同名 .txt 与缓存 schema）、.bak 备份保护、HTTP 安全、多语言与混排标签。"""

from __future__ import annotations

import builtins
import hashlib
import json
import os
import socket
import sys
import threading
from pathlib import Path

import httpx
import numpy as np
import pytest
from safetensors.numpy import save_file

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT))

from backend import config as cfg_mod, service  # noqa: E402
from backend.online import _check_image_target_url  # noqa: E402
from backend.safetensors_io import restore_backup, save_metadata  # noqa: E402
from backend.server import create_server  # noqa: E402
from backend.tags import _split_tag_tokens, analyze_tags  # noqa: E402
from backend.train_base import compute_train_base_for_path  # noqa: E402


@pytest.fixture()
def isolated_env(tmp_path, monkeypatch):
    d = tmp_path / "appdata"
    d.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("LENS_DATA_DIR", str(d))
    cfg_mod.save_config(cfg_mod.DEFAULT_CONFIG)
    # 隔离内存缓存，避免跨用例残留
    with service._QUEUE_LOCK:
        service._QUEUE_MEM["dir"] = None
        service._QUEUE_MEM["state"] = None
        service._QUEUE_MEM["cache"] = None
    service._CORE_CACHE.clear()
    yield d
    with service._QUEUE_LOCK:
        service._QUEUE_MEM["dir"] = None
        service._QUEUE_MEM["cache"] = None
    service._CORE_CACHE.clear()


def _write_model(path: Path, meta: dict[str, str] | None = None) -> Path:
    save_file({"w.lora_down.weight": np.ones((16, 64), dtype=np.float16)}, str(path), metadata=meta or {"ss_network_dim": "16"})
    return path


def _sha256(p: Path | str) -> str:
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


# ---------------- 1. 单文件原则：inspect / training / 反查重算绝不读同名 .txt 与旁车 yaml/toml ----------------

def test_single_file_no_sidecar_txt_or_config_even_with_decoys(isolated_env, tmp_path, monkeypatch):
    model = _write_model(tmp_path / "hero_lora.safetensors", meta={
        "ss_network_dim": "32",
        "ss_network_alpha": "16",
        "ss_base_model_version": "sdxl_base_v1-0",
        "ss_sd_model_name": "sd_xl_base_1.0.safetensors",
        "ss_tag_frequency": json.dumps({"10_hero": {"汉服, 古风": 8, "blue eyes 蓝眼睛": 5}}, ensure_ascii=False),
        "ss_dataset_dirs": json.dumps({"10_hero": {"img_count": 10, "n_repeats": 1}}, ensure_ascii=False),
    })
    decoys = {
        "hero_lora.txt": "SIDECAR_SECRET_TXT_TOKEN, evil_trigger",
        "hero_lora.yaml": "base_model: D:/evil/evil_v999.safetensors\nnetwork_dim: 999\n",
        "config.yaml": "base_model: D:/evil/evil_cfg.safetensors\n",
        "train.toml": 'base_model = "D:/evil/evil_toml.safetensors"\n',
        "adapter_config.json": '{"base_model_name_or_path": "D:/evil/evil_peft"}',
    }
    for name, text in decoys.items():
        (tmp_path / name).write_text(text, encoding="utf-8")
    (tmp_path / "random_train.txt").write_text("should_not_be_read", encoding="utf-8")

    forbidden_names = {n.lower() for n in decoys} | {"random_train.txt"}
    opened: list[str] = []
    real_open = builtins.open

    def spy_open(file, *args, **kwargs):
        try:
            if isinstance(file, (str, bytes, os.PathLike)):
                ab = os.path.abspath(os.fspath(file))
                if os.path.basename(ab).lower() in forbidden_names and ab.startswith(os.path.normcase(str(tmp_path))) is False:
                    pass
                opened.append(ab)
        except Exception:
            pass
        return real_open(file, *args, **kwargs)

    monkeypatch.setattr(builtins, "open", spy_open)

    def check_clean(label: str) -> None:
        hit = [p for p in opened if os.path.dirname(os.path.normcase(p)) == os.path.normcase(str(tmp_path)) and os.path.basename(os.path.normcase(p)) in forbidden_names]
        assert not hit, f"{label} 打开了旁车文件: {hit}"
        opened.clear()

    # 1) 首次 inspect（冷路径）
    info1 = service.inspect_file(str(model))
    assert info1["ok"] is True
    check_clean("inspect_file cold")

    assert info1["companions"]["txt_exists"] is False
    assert info1["companions"]["txt_content"] == ""
    assert "txt_content" not in json.dumps(info1["tags"])  # 标签只来自内嵌 ss_tag_frequency
    tb_info = info1["analysis"]["train_base_info"]
    assert tb_info["source"] != "config"
    assert "evil_" not in str(info1["analysis"]["train_base"])

    # 2) 二次 inspect（走磁盘 inspect_cache 热路径）
    info2 = service.inspect_file(str(model))
    assert info2["ok"] is True
    check_clean("inspect_file warm cache")

    # 3) 训练页、家族/基底独立快速重算
    panel = service.dispatch_api("training/get", {"path": str(model)})
    assert panel.get("ok") is True
    tb_name, tb_dict = compute_train_base_for_path(str(model))
    assert tb_dict["source"] != "config" and "evil_" not in tb_name
    check_clean("training/get + compute_train_base_for_path")

    # 4) 模拟旧版无 schema 字段的脏磁盘缓存，断言不会被采纳
    st = model.stat()
    with service._QUEUE_LOCK:
        service._ensure_queue_loaded_locked()
        key = os.path.normcase(str(model.resolve()))
        service._QUEUE_MEM["cache"][key] = {
            "size": st.st_size,
            "mtime_ns": st.st_mtime_ns,
            "manual_base": "",
            "ts": 9999999999.0,
            "info": {
                **info1,
                "analysis": {**info1["analysis"], "train_base": "EVIL_CACHED_BASE", "train_base_info": {"source": "config"}},
            },
        }
    info3 = service.inspect_file(str(model))
    assert info3["analysis"]["train_base"] != "EVIL_CACHED_BASE"
    check_clean("stale dirty cache rejected")


# ---------------- 2. .bak 备份保留首次原始版本、异常还原原子安全 ----------------

def test_bak_never_overwritten_by_second_save_and_restore_atomic(isolated_env, tmp_path, monkeypatch):
    model = _write_model(tmp_path / "bak_model.safetensors", meta={"my_note": "AAAA", "ss_network_dim": "16"})
    orig_sha = _sha256(model)
    bak = Path(str(model) + ".bak")

    save_metadata(str(model), {"my_note": "BBBB", "ss_network_dim": "16"}, mode="inplace", backup=True)
    assert bak.is_file() and _sha256(bak) == orig_sha

    # 第二次保存不得覆盖第一次的原始备份
    save_metadata(str(model), {"my_note": "CCCC", "ss_network_dim": "16"}, mode="inplace", backup=True)
    assert _sha256(bak) == orig_sha
    assert _sha256(model) != orig_sha

    # 损坏备份时还原应拒绝且不改动原文件
    cur_sha = _sha256(model)
    try:
        restore_backup(str(tmp_path / "nonexist.safetensors.bak"))
        raise AssertionError("应当拒绝不存在的备份")
    except ValueError:
        pass
    assert _sha256(model) == cur_sha

    # 正常还原后字节完全回到出厂状态，且无临时文件残留
    restore_backup(str(bak))
    assert _sha256(model) == orig_sha
    leftovers = [p.name for p in tmp_path.iterdir() if ".lens_restore_tmp" in p.name or ".tmp_" in p.name]
    assert leftovers == []

    # 注入 os.replace 异常：临时文件必须在 finally 中清理，原文件不被破坏
    real_replace = os.replace

    def fail_replace(src, dst):
        if str(dst) == str(model):
            raise OSError("injected replace failure")
        return real_replace(src, dst)

    monkeypatch.setattr(os, "replace", fail_replace)
    with pytest.raises(OSError):
        restore_backup(str(bak))
    monkeypatch.setattr(os, "replace", real_replace)
    assert _sha256(model) == orig_sha
    leftovers = [p.name for p in tmp_path.iterdir() if ".lens_restore_tmp" in p.name]
    assert leftovers == []


# ---------------- 3. 元数据写回与 .bak 还原后立即读取不会命中旧 inspect 摘要缓存 ----------------

def test_inspect_cache_not_stale_after_equal_length_save(isolated_env, tmp_path):
    # 构造修改前后文件大小完全相等的场景（等长字符串替换）
    model = _write_model(tmp_path / "eq_model.safetensors", meta={"custom_tag": "AAAA1111", "ss_network_dim": "16"})
    r0 = service.inspect_file(str(model))
    assert r0["raw_metadata"]["custom_tag"] == "AAAA1111"
    st0 = model.stat()

    save_res = service.dispatch_api("metadata/save", {
        "path": str(model),
        "metadata": {"custom_tag": "BBBB2222", "ss_network_dim": "16"},
        "mode": "inplace",
        "backup": True,
    })
    assert save_res["ok"] is True
    assert save_res["fresh"]["raw_metadata"]["custom_tag"] == "BBBB2222"
    assert service.inspect_file(str(model))["raw_metadata"]["custom_tag"] == "BBBB2222"

    # 手动把磁盘文件恢复成修改前字节（若外部保留 mtime 也能正确失效）
    bak_path = Path(str(model) + ".bak")
    service.dispatch_api("metadata/restore-bak", {"path": str(model)})
    assert service.inspect_file(str(model))["raw_metadata"]["custom_tag"] == "AAAA1111"


# ---------------- 4. HTTP 安全加固：跨站/跨端口 Origin/Referer、Content-Type、大包与响应头 ----------------

def test_http_security_guards(isolated_env):
    httpd = create_server(PROJECT, port=0)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    port = httpd.server_address[1]
    base = f"http://127.0.0.1:{port}"
    token = httpd.token

    try:
        with httpx.Client(base_url=base, timeout=5) as c:
            # 正常带 token 请求通过
            ok = c.post("/api/config/get", json={}, headers={"X-Lens-Token": token, "Origin": base, "Content-Type": "application/json"})
            assert ok.status_code == 200
            assert ok.headers.get("x-frame-options") == "DENY"
            assert ok.headers.get("referrer-policy") == "no-referrer"

            # 首页 Cookie 带 HttpOnly + SameSite=Strict，且首页有防 iframe 头
            home = c.get("/")
            assert home.status_code == 200
            sc = home.headers.get("set-cookie", "")
            assert "HttpOnly" in sc and "SameSite=Strict" in sc
            assert home.headers.get("x-frame-options") == "DENY"

            # Sec-Fetch-Site: cross-site 拒绝（POST 和 GET 都拒绝）
            r_sfs_post = c.post("/api/config/get", json={}, headers={"X-Lens-Token": token, "Sec-Fetch-Site": "cross-site"})
            assert r_sfs_post.status_code == 403
            r_sfs_get = c.get("/api/ping", headers={"X-Lens-Token": token, "Sec-Fetch-Site": "cross-site"})
            assert r_sfs_get.status_code == 403

            # 同机其它端口网页的 Origin 拒绝（跨端口蹭 Cookie 防御）
            r_other_origin = c.post("/api/config/get", json={}, headers={
                "X-Lens-Token": token, "Origin": "http://127.0.0.1:9", "Content-Type": "application/json",
            })
            assert r_other_origin.status_code == 403
            # localhost 本端口 Origin 允许
            r_localhost_origin = c.post("/api/config/get", json={}, headers={
                "X-Lens-Token": token, "Origin": f"http://localhost:{port}", "Content-Type": "application/json",
            })
            assert r_localhost_origin.status_code == 200

            # Referer 指向外部网页拒绝
            r_bad_ref = c.get("/api/ping", headers={"X-Lens-Token": token, "Referer": "http://evil.example.com/page"})
            assert r_bad_ref.status_code == 403

            # Cookie 携带 + text/plain 非简单请求拒绝（415）
            c.cookies.set("lens_token", token)
            r_text_plain = c.post("/api/config/get", content=b"{}", headers={"Content-Type": "text/plain"})
            assert r_text_plain.status_code in (403, 415)

        # 超大 Content-Length 声明（超过 32MB 上限）直接 413，不等待读取 body
        for declared in (40000000, 70000000):
            with socket.create_connection(("127.0.0.1", port), timeout=5) as s:
                req = (
                    f"POST /api/config/get HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n"
                    f"X-Lens-Token: {token}\r\nContent-Type: application/json\r\n"
                    f"Content-Length: {declared}\r\nConnection: close\r\n\r\n"
                )
                s.sendall(req.encode("ascii"))
                first_line = s.recv(200).split(b"\r\n")[0]
                assert b"413" in first_line
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_online_image_target_url_guards(isolated_env):
    for bad in (
        "http://169.254.169.254/latest/meta-data/iam/",
        "http://localhost:8080/secret.png",
        "http://printer.local/a.png",
        "http://user:pass@image.civitai.com/a.jpg",
        "file:///C:/Windows/win.ini",
        "http://127.0.0.1/internal.png",
        "http://127.0.0.1:12345/unconfigured_port.png",
        "http://10.1.2.3/lan.png",
        "http://192.168.1.1/router.png",
        "http://172.16.0.1/intranet.png",
        "http://[::1]:8080/loopback.png",
        "http://0.0.0.0/unspecified.png",
    ):
        with pytest.raises(ValueError):
            _check_image_target_url(bad)
    # 公网图床正常放行
    _check_image_target_url("https://image.civitai.com/xxx/width=450/a.jpeg")

    # 用户显式配置的图床同源端口（如本地自部署图床 / 本地测试 mock 图床）放行，其它端口仍拒绝
    cfg = cfg_mod.load_config()
    cfg["apiBaseUrl"] = "http://127.0.0.1:54321/api/v1"
    cfg["webBaseUrl"] = "http://127.0.0.1:54321"
    cfg_mod.save_config(cfg)
    _check_image_target_url("http://127.0.0.1:54321/static/cover.jpg")
    with pytest.raises(ValueError):
        _check_image_target_url("http://127.0.0.1:54322/static/cover.jpg")


# ---------------- 5. 多语言、Tab 分隔与中英混排标签拆分，无隐藏黑名单过滤 ----------------

def test_multilingual_and_mixed_language_token_split():
    assert _split_tag_tokens("かわいい, ロングヘア") == ["かわいい", "ロングヘア"]
    assert _split_tag_tokens("한복, девушка") == ["한복", "девушка"]
    assert _split_tag_tokens("café au lait, 拿铁") == ["café au lait", "拿铁"]
    assert _split_tag_tokens("blue eyes 蓝眼睛") == ["blue eyes", "蓝眼睛"]
    assert _split_tag_tokens("soft light 柔光 古风") == ["soft light", "柔光", "古风"]
    assert _split_tag_tokens("white\tshirt\t古风") == ["white", "shirt", "古风"]
    assert _split_tag_tokens("“汉服”") == ["汉服"]
    assert _split_tag_tokens("long_hair 汉服") == ["long_hair", "汉服"]


def test_tags_ignore_config_blacklist_and_split_coverage_is_none():
    raw_meta = {
        "ss_tag_frequency": json.dumps({
            "10_a": {"汉服, 古风少女": 9, "1girl": 10, "blue eyes 蓝眼睛": 4},
        }, ensure_ascii=False),
        "ss_dataset_dirs": json.dumps({"10_a": {"img_count": 10}}, ensure_ascii=False),
    }
    cfg = {"blacklist": "汉服,1girl", "blacklistEnabled": True, "blacklistMethod": "partial", "coverageThreshold": 80}
    t = analyze_tags(raw_meta, {}, cfg=cfg)
    tags_raw = {it["tag"] for it in t["items"]}
    # 即使 cfg 配置了黑名单，标签词频也完整保留、不标记黑名单、不产出建议提示词
    assert "1girl" in tags_raw and "汉服, 古风少女" in tags_raw
    assert all(it["blacklisted"] is False for it in t["items"])
    assert t["blacklisted_count"] == 0 and t["suggested_prompt"] == "" and t["suggested_tags"] == []
    # 拆分覆盖率恒为 None（不会因同图多 key 重复计数虚高到 100%）
    assert t["items_split"] and all(it["coverage"] is None for it in t["items_split"])
    by = {it["tag"]: it for it in t["items_split"]}
    assert "blue eyes" in by and "蓝眼睛" in by and "かわいい" not in by
