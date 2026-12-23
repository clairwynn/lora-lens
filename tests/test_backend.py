"""LoRA Lens 后端自动化测试（合成模型，不依赖外部大文件）。"""

from __future__ import annotations

import csv
import json
import os
import struct
import sys
from pathlib import Path

import numpy as np
import pytest
from safetensors import safe_open
from safetensors.numpy import save_file

# 确保能导入项目 backend
PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT))

from backend import config as cfg_mod  # noqa: E402
from backend.analyzer import analyze_safetensors  # noqa: E402
from backend.gguf_reader import read_gguf  # noqa: E402
from backend.local_files import (  # noqa: E402
    export_summary,
    find_companion_image,
    read_txt_for_model,
    scan_folder,
    write_txt_for_model,
)
from backend.safetensors_io import (  # noqa: E402
    compute_hashes,
    normalize_metadata_for_write,
    read_header,
    restore_backup,
    save_metadata,
)
from backend.service import batch_metadata_action, compute_file_hashes, inspect_file  # noqa: E402
from backend.tags import analyze_tags  # noqa: E402


@pytest.fixture()
def isolated_data(tmp_path, monkeypatch):
    data_dir = tmp_path / "lens_data"
    monkeypatch.setenv("LENS_DATA_DIR", str(data_dir))
    cfg_mod.save_config(cfg_mod.DEFAULT_CONFIG)
    return data_dir


def _make_safetensors(path: Path, tensors: dict[str, np.ndarray], metadata: dict[str, str] | None) -> None:
    os.makedirs(path.parent, exist_ok=True)
    save_file(tensors, str(path), metadata=metadata)


def _make_kohya_meta() -> dict[str, str]:
    return {
        "ss_base_model_version": "sdxl_base_v1-0",
        "ss_network_module": "networks.lora",
        "ss_network_dim": "32",
        "ss_network_alpha": "16",
        "ss_learning_rate": "0.0001",
        "ss_dataset_dirs": json.dumps({
            "D:\\TrainData\\10_miku": {"img_count": 10, "repeat": 1},
            "D:\\TrainData\\5_outfit": {"img_count": 20, "repeat": 1},
        }, ensure_ascii=False),
        "ss_tag_frequency": json.dumps({
            "D:\\TrainData\\10_miku": {"hatsune miku": 10, "1girl": 10, "solo": 10, "blue eyes": 9, "hoodie": 3},
            "D:\\TrainData\\5_outfit": {"hatsune miku": 18, "1girl": 20, "solo": 19, "blue eyes": 18, "hoodie": 4},
        }, ensure_ascii=False),
    }


def test_safetensors_save_alignment_string_and_weight_integrity(isolated_data, tmp_path):
    p = tmp_path / "模型A.safetensors"
    rng = np.random.default_rng(42)
    tensors = {
        "lora_unet_down_blocks_0_attentions_0_attn2_to_k.lora_down.weight": rng.standard_normal((32, 2048)).astype(np.float16),
        "lora_unet_down_blocks_0_attentions_0_attn2_to_k.lora_up.weight": rng.standard_normal((2048, 32)).astype(np.float16),
        "lora_te1_text_model_encoder_layers_0_mlp_fc1.lora_down.weight": rng.standard_normal((16, 768)).astype(np.float16),
    }
    _make_safetensors(p, tensors, _make_kohya_meta())

    orig_info = read_header(str(p))
    orig_file_bytes = p.read_bytes()
    orig_weights = orig_file_bytes[orig_info["weights_offset"]:]
    orig_weight_sha = __import__("hashlib").sha256(orig_weights).hexdigest()

    # 模拟编辑器输入非字符串值（数字、布尔、嵌套对象），测试强制字符串化与对齐
    new_meta = dict(orig_info["raw_metadata"])
    new_meta["custom_int"] = 128
    new_meta["custom_bool"] = True
    new_meta["custom_obj"] = {"lr": 0.001, "opt": "AdamW"}
    new_meta["modelspec.trigger_phrase"] = "hatsune miku, blue eyes"

    res = save_metadata(str(p), new_meta, mode="inplace", backup=True)
    assert res["ok"] is True
    bak = Path(res["backup_path"])
    assert bak.exists() and bak.name.endswith(".safetensors.bak")
    assert bak.read_bytes() == orig_file_bytes  # 备份与原文件逐字节一致

    raw_after = p.read_bytes()
    new_header_len = struct.unpack("<Q", raw_after[:8])[0]
    assert new_header_len % 8 == 0, "header 长度必须为 8 的倍数（空格对齐）"

    # 权重区逐字节完全一致
    weights_after = raw_after[8 + new_header_len:]
    assert __import__("hashlib").sha256(weights_after).hexdigest() == orig_weight_sha

    # 官方 safetensors 库能正常打开并读取全部张量（保证 WebUI/ComfyUI 可加载）
    with safe_open(str(p), framework="numpy") as f:
        assert set(f.keys()) == set(tensors.keys())
        for k in tensors:
            assert np.array_equal(f.get_tensor(k), tensors[k])
        off_meta = f.metadata()
        assert all(isinstance(v, str) for v in off_meta.values())
        assert off_meta["custom_int"] == "128"
        assert off_meta["custom_bool"] == "true"
        assert json.loads(off_meta["custom_obj"]) == {"lr": 0.001, "opt": "AdamW"}


def test_save_as_does_not_touch_original_and_no_overwrite(isolated_data, tmp_path):
    p = tmp_path / "orig.safetensors"
    tensors = {"w.lora_down.weight": np.ones((8, 768), dtype=np.float16)}
    _make_safetensors(p, tensors, {"ss_network_dim": "8"})
    orig_bytes = p.read_bytes()

    out_dir = tmp_path / "out"
    res = save_metadata(str(p), {"ss_network_dim": "8", "new": "hello"}, mode="save_as", dest_path=str(out_dir / "copy.safetensors"))
    assert Path(res["path"]).exists()
    assert p.read_bytes() == orig_bytes

    # 默认另存不覆盖已有文件
    with pytest.raises(FileExistsError):
        save_metadata(str(p), {}, mode="save_as", dest_path=str(out_dir / "copy.safetensors"))


def test_restore_backup(isolated_data, tmp_path):
    p = tmp_path / "b.safetensors"
    tensors = {"w.lora_down.weight": np.ones((8, 768), dtype=np.float16)}
    _make_safetensors(p, tensors, {"k": "v1"})
    orig = p.read_bytes()
    res = save_metadata(str(p), {"k": "v2"}, mode="inplace", backup=True)
    assert p.read_bytes() != orig
    restore_backup(res["backup_path"])
    assert p.read_bytes() == orig


def test_deep_analyzer_inference():
    # 模拟 SD1.5 LoRA（cross-attn 输入宽度 768，混合 Rank 剪枝）
    entries = {}
    for i in range(10):
        entries[f"lora_unet_down_blocks_0_attentions_{i}_attn2_to_k.lora_down.weight"] = {"shape": [8, 768], "dtype": "F16", "data_offsets": [0, 1]}
        entries[f"lora_unet_down_blocks_0_attentions_{i}_attn2_to_k.lora_up.weight"] = {"shape": [768, 8], "dtype": "F16", "data_offsets": [0, 1]}
    # 加一层 rank 16 混合层
    entries["lora_unet_mid_attentions_0_attn2_to_k.lora_down.weight"] = {"shape": [16, 768], "dtype": "F16", "data_offsets": [0, 1]}
    a1 = analyze_safetensors(entries, {})
    assert a1["base_family"] == "SD 1.5" and a1["base_confidence"] == "high"
    assert a1["network_type"] == "LoRA"
    assert a1["rank"] == 8 and a1["rank_mixed"] is True
    assert a1["alpha"] is None  # 未记录 Alpha 时不乱填默认值

    # 模拟 SDXL DoRA（2048 宽度 + te1/te2 + dora_scale）
    entries2 = {
        "lora_unet_input_blocks_1_0.lora_down.weight": {"shape": [32, 320], "dtype": "BF16", "data_offsets": [0, 1]},
        "lora_unet_output_blocks_1_1_attn2_to_k.lora_down.weight": {"shape": [32, 2048], "dtype": "BF16", "data_offsets": [0, 1]},
        "lora_te1_text_model_encoder_layers_0.lora_down.weight": {"shape": [32, 768], "dtype": "BF16", "data_offsets": [0, 1]},
        "lora_te2_text_model_encoder_layers_0.lora_down.weight": {"shape": [32, 1280], "dtype": "BF16", "data_offsets": [0, 1]},
        "lora_unet_input_blocks_1_0.dora_scale": {"shape": [32], "dtype": "F32", "data_offsets": [0, 1]},
    }
    a2 = analyze_safetensors(entries2, {})
    assert a2["base_family"] == "SDXL 1.0" and a2["base_confidence"] == "high"
    assert a2["network_type"] == "DoRA"
    assert a2["rank"] == 32

    # 模拟 Flux DiT（double_blocks / single_blocks）
    entries3 = {}
    for i in range(4):
        entries3[f"lora_unet_double_blocks_{i}_img_attn_qkv.lora_down.weight"] = {"shape": [64, 3072], "dtype": "BF16", "data_offsets": [0, 1]}
        entries3[f"lora_unet_single_blocks_{i}_linear1.lora_down.weight"] = {"shape": [64, 3072], "dtype": "BF16", "data_offsets": [0, 1]}
    a3 = analyze_safetensors(entries3, {})
    assert a3["base_family"] == "Flux.1 D" and a3["base_confidence"] == "high"
    assert a3["rank"] == 64 and a3["module_groups"]["dit"] == 8


def test_tag_coverage_and_blacklist(isolated_data):
    raw_meta = _make_kohya_meta()
    parsed = read_header.__globals__  # 占位不用
    parsed_meta = {
        "ss_tag_frequency": json.loads(raw_meta["ss_tag_frequency"]),
        "ss_dataset_dirs": json.loads(raw_meta["ss_dataset_dirs"]),
    }
    cfg = cfg_mod.load_config()
    t = analyze_tags(raw_meta, parsed_meta, cfg)

    by_tag = {it["tag"]: it for it in t["items"]}
    # hatsune miku: 覆盖率 10/10=100% 和 18/20=90% -> max 100% -> 触发词候选
    assert by_tag["hatsune miku"]["candidate"] is True
    assert by_tag["hatsune miku"]["coverage"] == 100.0
    # blue eyes: 90% -> >=80% 候选
    assert by_tag["blue eyes"]["candidate"] is True
    # hoodie: 3/10=30%, 4/20=20% -> 不是触发词候选
    assert by_tag["hoodie"]["candidate"] is False
    # 1girl 和 solo 在默认黑名单中
    assert by_tag["1girl"]["blacklisted"] is True
    assert by_tag["solo"]["blacklisted"] is True
    assert "1girl" not in t["suggested_prompt"]
    assert "hatsune miku" in t["suggested_prompt"]
    assert len(t["folders"]) == 2


def test_companions_txt_and_export(isolated_data, tmp_path):
    p = tmp_path / "中文模型.safetensors"
    _make_safetensors(p, {"w.lora_down.weight": np.ones((4, 16), dtype=np.float32)}, None)
    # 同名预览图
    img = np.zeros((32, 32, 3), dtype=np.uint8)
    from PIL import Image
    Image.fromarray(img).save(tmp_path / "中文模型.png")
    assert find_companion_image(str(p)) is not None

    # 同名 txt 读写
    write_txt_for_model(str(p), "trigger1, trigger2")
    info = read_txt_for_model(str(p))
    assert info["txt_exists"] and info["txt_content"] == "trigger1, trigger2"

    # 扫描文件夹
    (tmp_path / "sub").mkdir()
    _make_safetensors(tmp_path / "sub" / "b2.safetensors", {"w": np.ones((2,), dtype=np.float32)}, None)
    _make_safetensors(tmp_path / "sub" / "b10.safetensors", {"w": np.ones((2,), dtype=np.float32)}, None)
    sc = scan_folder(str(tmp_path), recursive=True)
    assert sc["count"] == 3

    # 导出 CSV 带 BOM（Excel 中文不乱码）、JSON、Markdown
    rows = [{"file_name": "中文模型.safetensors", "rank": 16, "top_tags": ["a", "b"]}]
    csv_path = tmp_path / "汇总.csv"
    export_summary(rows, "csv", str(csv_path), ["file_name", "rank", "top_tags"])
    raw = csv_path.read_bytes()
    assert raw.startswith(b"\xef\xbb\xbf")
    decoded = raw.decode("utf-8-sig")
    r = list(csv.reader(decoded.splitlines()))
    assert r[0] == ["文件名", "Rank (张量推断)", "高频标签 Top 10"]
    assert r[1] == ["中文模型.safetensors", "16", "a, b"]

    json_path = tmp_path / "汇总.json"
    export_summary(rows, "json", str(json_path), ["file_name", "rank"])
    assert json.loads(json_path.read_text(encoding="utf-8"))[0]["文件名"] == "中文模型.safetensors"

    md_path = tmp_path / "汇总.md"
    export_summary(rows, "md", str(md_path), ["file_name", "rank"])
    assert "| 文件名 |" in md_path.read_text(encoding="utf-8")


def test_batch_strip_paths(isolated_data, tmp_path):
    p = tmp_path / "c.safetensors"
    _make_safetensors(p, {"w": np.ones((2,), dtype=np.float32)}, _make_kohya_meta())
    res = batch_metadata_action([str(p)], "strip_paths", backup=True)
    assert res["success"] == 1
    meta = read_header(str(p))["raw_metadata"]
    assert "ss_dataset_dirs" not in meta
    assert "C:\\Users" not in json.dumps(meta, ensure_ascii=False)


def test_inspect_and_hash_cache(isolated_data, tmp_path):
    p = tmp_path / "inspect_test.safetensors"
    _make_safetensors(p, {"w": np.ones((16, 16), dtype=np.float32)}, {"ss_network_dim": "16"})
    # 第一次 inspect 不强制算全文件哈希（cached_hashes 为空）
    info1 = inspect_file(str(p))
    assert info1["cached_hashes"] is None
    assert info1["analysis"]["rank"] is None  # 无 down/up 对时，由元数据给出 dim
    assert info1["analysis"]["rank_from_meta"] == "16"

    h1 = compute_file_hashes(str(p))
    h2 = compute_file_hashes(str(p))
    assert h1["sha256"] == h2["sha256"] and h1["autov3"] == h2["autov3"]
    assert len(h1["autov3"]) == 12 and len(h1["autov2"]) == 10
    assert h2["from_cache"] is True


def test_gguf_reader(isolated_data, tmp_path):
    # 手工构造一个合法微型 GGUF v2 文件头
    def gs(s: str) -> bytes:
        b = s.encode("utf-8")
        return struct.pack("<Q", len(b)) + b

    kv = b""
    # key1: string
    kv += gs("general.architecture") + struct.pack("<I", 8) + gs("flux")
    # key2: uint32
    kv += gs("general.count") + struct.pack("<I", 4) + struct.pack("<I", 7)
    # tensor info
    tin = gs("blk.0.weight") + struct.pack("<I", 2) + struct.pack("<QQ", 16, 16) + struct.pack("<I", 0) + struct.pack("<Q", 0)
    header = b"GGUF" + struct.pack("<IQQ", 2, 1, 2) + kv + tin
    # GGUF 张量数据需按 32 字节对齐填充
    pad = (-len(header)) % 32
    full = header + b"\x00" * pad + b"\x00" * 1024
    gp = tmp_path / "tiny.gguf"
    gp.write_bytes(full)

    g = read_gguf(str(gp))
    assert g["format"] == "gguf" and g["tensor_count"] == 1
    assert g["metadata"]["general.architecture"] == "flux"

    inf = inspect_file(str(gp))
    assert inf["read_only"] is True
    assert inf["analysis"]["base_family"] == "Flux.1 D"
