"""v1.0.1 单文件原则、内嵌样本规模、权重能量/结构/对比、队列缓存恢复与文件访问审计测试。"""

from __future__ import annotations

import builtins
import json
import os
import socket
from pathlib import Path

import numpy as np
import pytest
from safetensors.numpy import save_file

import backend.service as service
from backend.analyzer import (
    analyze_weight_energy,
    build_weight_overview,
    compare_lora_weights,
)
from backend.training import build_sample_scale, build_training_panel


def _write_model(path: Path, meta: dict[str, str] | None = None, extra_tensors: dict | None = None, seed: int = 7, rank: int = 16) -> Path:
    rng = np.random.default_rng(seed)
    tensors = {
        "lora_unet_blocks_0_attn_q.lora_down.weight": (rng.standard_normal((rank, 128)) * 0.05).astype(np.float32),
        "lora_unet_blocks_0_attn_q.lora_up.weight": (rng.standard_normal((128, rank)) * 0.05).astype(np.float32),
        "lora_unet_blocks_0_attn_k.lora_down.weight": (rng.standard_normal((rank, 128)) * 0.05).astype(np.float32),
        "lora_unet_blocks_0_attn_k.lora_up.weight": (rng.standard_normal((128, rank)) * 0.05).astype(np.float32),
    }
    if extra_tensors:
        tensors.update(extra_tensors)
    save_file(tensors, str(path), metadata={k: str(v) for k, v in (meta or {}).items()})
    return path


@pytest.fixture
def isolated_data_dir(tmp_path, monkeypatch):
    d = tmp_path / "appdata_test"
    d.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("LENS_DATA_DIR", str(d))
    return d


# ---------------- 1. 文件访问审计：只读 LoRA 单文件，不碰外部配置/数据集 ----------------

def test_single_file_access_audit(isolated_data_dir, tmp_path, monkeypatch):
    ds_dir = tmp_path / "real_dataset_images"
    ds_dir.mkdir()
    for i in range(3):
        (ds_dir / f"img_{i}.png").write_bytes(b"\x89PNG\r\n\x1a\n")
        (ds_dir / f"img_{i}.txt").write_text("tag_a, tag_b", encoding="utf-8")

    model = _write_model(
        tmp_path / "audit_model.safetensors",
        meta={
            "ss_network_dim": "16",
            "ss_network_alpha": "8",
            "ss_dataset_dirs": json.dumps({str(ds_dir): {"n_repeats": 2, "img_count": 3}}),
        },
    )
    model_b = _write_model(tmp_path / "audit_model_b.safetensors", meta={"ss_network_dim": "16"})

    # 同目录放置大量旁车配置/日志文件
    sidecars = {
        "audit_model.yaml": "lr: 9.999\n",
        "audit_model.toml": "lr = 9.999\n",
        "audit_model.json": '{"lr": 9.999}',
        "adapter_config.json": '{"r": 999}',
        "events.out.tfevents.1700000000.host": b"fake-tfevents-bytes",
        "training_args.bin": b"\x80\x04fake",
    }
    for name, content in sidecars.items():
        p = tmp_path / name
        if isinstance(content, bytes):
            p.write_bytes(content)
        else:
            p.write_text(content, encoding="utf-8")

    opened_paths: list[str] = []
    scandir_dirs: list[str] = []
    real_open = builtins.open
    real_scandir = os.scandir

    def spy_open(file, *args, **kwargs):
        try:
            if isinstance(file, (str, bytes, os.PathLike)):
                opened_paths.append(os.path.abspath(os.fspath(file)))
        except Exception:
            pass
        return real_open(file, *args, **kwargs)

    def spy_scandir(path=".", *args, **kwargs):
        try:
            scandir_dirs.append(os.path.abspath(os.fspath(path)))
        except Exception:
            pass
        return real_scandir(path, *args, **kwargs)

    monkeypatch.setattr(builtins, "open", spy_open)
    monkeypatch.setattr(os, "scandir", spy_scandir)

    # 纯参数与权重接口：不得扫描任何目录，也不得读取任何非当前模型的文件内容
    opened_paths.clear()
    scandir_dirs.clear()
    panel = service.dispatch_api("training/get", {"path": str(model)})
    ov = service.dispatch_api("weights/overview", {"path": str(model)})
    en = service.dispatch_api("weights/energy", {"path": str(model)})
    cmp_res = service.dispatch_api("weights/compare", {"path_a": str(model), "path_b": str(model_b)})

    assert panel["ok"] is True and ov["ok"] is True and en["ok"] is True and cmp_res["ok"] is True

    norm_model = os.path.normcase(str(model.resolve()))
    norm_model_b = os.path.normcase(str(model_b.resolve()))
    allowed_model_files = {norm_model, norm_model_b}
    for p in opened_paths:
        assert os.path.normcase(p) in allowed_model_files, f"训练/权重接口打开了非模型文件：{p}"
    assert scandir_dirs == [], f"训练/权重接口扫描了目录：{scandir_dirs}"

    # inspect_file 允许读取同名伴随 .txt 与封面图，但绝不读取旁车 yaml/toml/json/tfevents，也不读数据集目录
    opened_paths.clear()
    scandir_dirs.clear()
    info = service.inspect_file(str(model))
    assert info["ok"] is True
    ds_norm = os.path.normcase(str(ds_dir.resolve()))
    for p in opened_paths:
        pl = p.lower()
        assert not pl.endswith((".yaml", ".yml", ".toml", ".tfevents")), f"读取了外部配置文件：{p}"
        assert "tfevents" not in pl and os.path.basename(pl) != "adapter_config.json"
        assert not os.path.normcase(p).startswith(ds_norm + os.sep), f"读取了数据集目录中的文件：{p}"


# ---------------- 2. 样本规模各分支（只报有把握的数，不从目录前缀猜 repeat） ----------------

def test_sample_scale_branches(tmp_path):
    # 1) recorded：所有子集 img_count 均记录 -> 直接求和；目录名 10_style 的 10 绝不能当 repeat 猜
    meta_rec = {
        "ss_dataset_dirs": json.dumps({
            "/train/10_style": {"img_count": 60},
            "/train/10_character": {"img_count": 40},
        }),
    }
    r_rec = build_sample_scale(meta_rec, str(tmp_path / "a.safetensors"))
    assert r_rec["images"] == 100 and r_rec["images_kind"] == "recorded"
    assert r_rec["repeat"] is None, "不得从子集目录名前缀 10_ 猜测 repeat"

    # 2) estimated：内嵌 ss_steps / ss_epoch / batch / repeat 推算原图张数
    meta_est = {
        "ss_steps": "4000",
        "ss_epoch": "20",
        "ss_train_batch_size": "2",
        "ss_num_repeats": "5",
    }
    r_est = build_sample_scale(meta_est, str(tmp_path / "b.safetensors"))
    # 每轮 200 步 × batch 2 = 400 样本/轮；原图 = 400 / repeat 5 = 80
    assert r_est["epoch_samples"] == 400 and r_est["images"] == 80 and r_est["images_kind"] == "estimated"
    assert "400" in r_est["calc"] or "80" in r_est["calc"]

    # 3) epoch_only：算得出每轮样本但 repeat 未知 -> 不给原图张数，只给每轮样本数
    meta_ep = {"ss_max_train_steps": "2000", "num_epochs": "10"}
    r_ep = build_sample_scale(meta_ep, str(tmp_path / "c.safetensors"))
    assert r_ep["images"] is None and r_ep["images_kind"] == "epoch_only"
    assert r_ep["epoch_samples"] == 200 and r_ep["batch_assumed"] is True

    # 4) 文件名同时有 step 与 e 数字才配对；单独 -step2000 只记 saved_steps
    r_fn = build_sample_scale({}, str(tmp_path / "krea_lora_e12_step2400.safetensors"))
    assert r_fn["epoch_samples"] == 200 and r_fn["images_kind"] == "epoch_only"
    r_only_step = build_sample_scale({}, str(tmp_path / "krea_model-step2000.safetensors"))
    assert r_only_step["epoch_samples"] is None and r_only_step["images"] is None and r_only_step["saved_steps"] == 2000

    # 5) 全无可推字段 -> unknown，不编造数字
    r_unk = build_sample_scale({"ss_network_dim": "32"}, str(tmp_path / "plain_lora.safetensors"))
    assert r_unk["images"] is None and r_unk["images_kind"] == "unknown" and r_unk["epoch_samples"] is None


# ---------------- 3. 非 ss_ 内嵌映射、内嵌 JSON 冲突与 alpha 标量张量补位 ----------------

def test_embedded_keys_json_leaves_and_alpha_tensor(isolated_data_dir, tmp_path):
    meta = {
        "network_dim": "64",
        "network_alpha": "32",
        "learning_rate": "0.0002",
        "train_batch_size": "2",
        "my_saved_args": json.dumps({"network_rank": 128, "dynamo_extra_flag": True}),
    }
    model = _write_model(
        tmp_path / "moss_style.safetensors",
        meta=meta,
        extra_tensors={"alpha": np.array([32.0], dtype=np.float32)},
    )
    info = service.inspect_file(str(model))
    a = info["analysis"]
    # 内嵌未写 ss_network_alpha 时，analysis.alpha 从当前文件内 alpha 标量张量读取
    assert a["alpha"] == 32

    panel = build_training_panel(str(model), meta, a, info.get("tags"))
    rows = [r for g in panel["groups"] for r in g["rows"]]
    by_canon = {r["canonical"]: r for r in rows}
    assert "dim" in by_canon and "64" in by_canon["dim"]["value_text"] and by_canon["dim"]["source"] == "meta"
    assert "alpha" in by_canon and "32" in by_canon["alpha"]["value_text"]
    assert "lr" in by_canon and by_canon["lr"]["source"] == "meta"

    # 顶层优先 + 内嵌 JSON 多值写入 extra_note：顶层 dim=64 不被 JSON 里 network_rank=128 覆盖
    assert "64" in by_canon["dim"]["value_text"]
    assert "128" in (by_canon["dim"].get("extra_note") or ""), "内嵌配置对象里的不同值应记录在 extra_note 中"
    # 外部配置绝不启用
    assert panel["config_source_kind"] == "disabled"


# ---------------- 4. 权重能量 / 精度 / rsLoRA / 矩阵配对 / 游离权重 / 两版对比 ----------------

def test_weights_overview_energy_compare(isolated_data_dir, tmp_path):
    p_a = _write_model(
        tmp_path / "w_a.safetensors",
        meta={"ss_network_args": json.dumps({"use_rslora": "True"}), "ss_network_alpha": "16", "ss_network_dim": "16"},
        extra_tensors={
            "lora_unet_extra_only.lora_down.weight": np.ones((8, 64), dtype=np.float32),
            "dora_mag_module.dora_scale": np.full((16, 1), 0.25, dtype=np.float32),
        },
        seed=11,
    )
    ov = build_weight_overview(str(p_a))
    assert ov["ok"] and ov["available"]
    assert ov["pairing"]["paired_count"] == 2
    assert ov["pairing"]["unpaired_down_count"] == 1
    assert ov["rs_lora"]["embedded_enabled"] is True
    assert abs(ov["rs_lora"]["standard_scale"] - 1.0) < 1e-6 and abs(ov["rs_lora"]["rslora_scale"] - 4.0) < 1e-6
    kinds = [x["kind"] for x in ov["floating"]["items"]]
    assert "未配对 down" in kinds

    en = analyze_weight_energy(str(p_a))
    assert en["available"] is True
    assert len(en["energy_curve"]) == 32 and en["energy_curve"][-1]["pct"] > 90
    assert len(en["top_rms"]) >= 2
    assert en["dora_scale"]["available"] is True and len(en["dora_scale"]["bins"]) >= 1

    # B：把第一个 down 矩阵放大 2 倍（方向不变余弦应≈1，相对 L2≈1）；另一个 up 乘以 -1（余弦≈-1）
    p_b = _write_model(
        tmp_path / "w_b.safetensors",
        meta={"ss_network_args": json.dumps({"use_rslora": "True"})},
        seed=11,
    )
    # 手动重造 B，与 A 同源同 seed
    from safetensors import safe_open
    tens_a = {}
    with safe_open(str(p_a), framework="numpy") as f:
        for k in f.keys():
            tens_a[k] = f.get_tensor(k)
    tens_b = {k: v.copy() for k, v in tens_a.items()}
    tens_b["lora_unet_blocks_0_attn_q.lora_down.weight"] *= 2.0
    tens_b["lora_unet_blocks_0_attn_k.lora_up.weight"] *= -1.0
    # 移除 B 的一个张量制造 only_in_a，再加一个新形状张量之外的同名 shape 冲突（换 up 第一列? 用改名制造 only_in_b）
    del tens_b["lora_unet_extra_only.lora_down.weight"]
    tens_b["lora_unet_blocks_9_new_only.lora_down.weight"] = np.ones((8, 128), dtype=np.float32)
    save_file(tens_b, str(p_b), metadata={})

    cmp_res = compare_lora_weights(str(p_a), str(p_b))
    assert cmp_res["available"] is True and cmp_res["compared_count"] >= 4
    assert cmp_res["only_in_a_count"] == 1 and cmp_res["only_in_b_count"] == 1
    top_by_name = {x["name"]: x for x in cmp_res["top_changes"]}
    down_row = top_by_name["lora_unet_blocks_0_attn_q.lora_down.weight"]
    up_row = top_by_name["lora_unet_blocks_0_attn_k.lora_up.weight"]
    assert abs(down_row["cosine"] - 1.0) < 1e-3 and abs(down_row["rel_l2"] - 1.0) < 1e-3
    assert abs(up_row["cosine"] - (-1.0)) < 1e-3


# ---------------- 5. 磁盘摘要缓存命中不重读 header + 手动家族标注缓存失效正确 ----------------

def test_inspect_cache_hit_and_manual_base_invalidation(isolated_data_dir, tmp_path, monkeypatch):
    p = _write_model(tmp_path / "cache_model.safetensors", meta={"ss_base_model_version": "sdxl_base_v1", "ss_network_dim": "16"})
    info1 = service.inspect_file(str(p))
    assert info1["analysis"]["base_family"] == "SDXL 1.0"

    # 第二次：阻断 read_header，若仍成功返回则证明磁盘摘要缓存命中、未重读模型文件头
    def forbidden_header(*a, **kw):
        raise AssertionError("cache hit must not call read_header")

    with monkeypatch.context() as mp:
        mp.setattr(service, "read_header", forbidden_header)
        info2 = service.inspect_file(str(p))
        assert info2["analysis"]["base_family"] == "SDXL 1.0"

    # 手动修改标注家族：缓存必须正确失效并立即反映新家族（不能被旧缓存污染）
    res = service.dispatch_api("annotations/update", {"path": str(p), "base_family": "Krea 2"})
    assert res.get("ok") is True
    assert res["fresh"]["analysis"]["base_family"] == "Krea 2"
    info3 = service.inspect_file(str(p))
    assert info3["analysis"]["base_family"] == "Krea 2"
    assert info3["analysis"].get("base_manual_override") is True

    # 清除手动标注恢复自动识别，缓存同样应正确失效回 SDXL 1.0
    service.dispatch_api("annotations/update", {"path": str(p), "reset_all": True})
    info4 = service.inspect_file(str(p))
    assert info4["analysis"]["base_family"] == "SDXL 1.0"


# ---------------- 6. 队列持久化恢复：零哈希、零网络，且损坏缓存可自愈 ----------------

def test_queue_restore_offline_and_corrupt_heal(isolated_data_dir, tmp_path, monkeypatch):
    p1 = _write_model(tmp_path / "q1.safetensors", meta={"ss_network_dim": "16"})
    p2 = _write_model(tmp_path / "q2.safetensors", meta={"ss_network_dim": "32"}, rank=32)
    missing = tmp_path / "already_deleted.safetensors"
    src_dir = str(tmp_path)

    saved = service.dispatch_api("queue/state/save", {
        "order": [str(p1), str(p2)],
        "sources": [src_dir],
        "active_path": str(p2),
    })
    assert saved["ok"] and saved["order"] == [str(p1), str(p2)] and saved["active_path"] == str(p2)
    assert (Path(isolated_data_dir) / "queue_state.json").is_file()

    got = service.dispatch_api("queue/state/get", {})
    assert got["active_path"] == str(p2) and got["sources"] == [src_dir]

    # 恢复期间禁止哈希函数与任何 socket 网络连接
    with monkeypatch.context() as mp:
        def no_net(*a, **kw):
            raise AssertionError("queue restore must not touch the network")

        mp.setattr(socket, "socket", no_net)
        mp.setattr(socket, "create_connection", no_net)
        mp.setattr(service, "compute_file_hashes", no_net)
        res = service.dispatch_api("queue/restore", {"paths": [str(p1), str(missing), str(p2)]})
        assert res["ok"] is True
        by_p = {x["path"]: x for x in res["items"]}
        assert by_p[str(p1)]["exists"] is True and by_p[str(p1)]["info"]["analysis"]["rank"] == 16
        assert by_p[str(p2)]["exists"] is True and by_p[str(p2)]["info"]["analysis"]["rank"] == 32
        assert by_p[str(missing)]["exists"] is False

    # 来源文件夹扫描只扫顶层、不递归子目录
    sub = Path(src_dir) / "nested_subdir"
    sub.mkdir(exist_ok=True)
    _write_model(sub / "nested_hidden.safetensors", meta={})
    scan = service.dispatch_api("sources/scan_new", {})
    assert os.path.normcase(str(p1)) in [os.path.normcase(x) for x in scan["files"]]
    assert all("nested_hidden" not in x for x in scan["files"]), "来源目录扫描不得递归子目录"

    # 模拟损坏 JSON 后重启加载 -> 自愈不崩溃（生成 .corrupt.bak 备份），缓存重建正常
    cache_file = Path(isolated_data_dir) / "inspect_cache.json"
    if cache_file.exists():
        cache_file.write_text("{this is not valid json", encoding="utf-8")
    with service._QUEUE_LOCK:
        service._QUEUE_MEM["dir"] = None
        service._QUEUE_MEM["state"] = None
        service._QUEUE_MEM["cache"] = None

    res2 = service.dispatch_api("queue/restore", {"paths": [str(p1)]})
    assert res2["ok"] is True and res2["items"][0]["exists"] is True
    if cache_file.exists():
        # 重新 flush 后应为合法 JSON
        with service._QUEUE_LOCK:
            service._flush_queue_caches_locked(force=True)
        json.loads(cache_file.read_text(encoding="utf-8"))
