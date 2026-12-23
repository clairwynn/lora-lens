"""本轮升级专项测试：全底模官方标签、Anima 层数/LLLite、Klein/Z-Image、特调基底、底模哈希反查、性能缓存与元数据瘦身。"""

from __future__ import annotations

import hashlib
import json
import os
import struct
import time
from pathlib import Path
from unittest.mock import patch

import pytest

from backend import train_base as tb_mod
from backend.analyzer import analyze_safetensors
from backend.config import load_config, update_config
from backend.profiles import (
    CIVITAI_IMAGE_CATALOG,
    FAMILY_PRESETS,
    CATEGORY_OPTIONS,
    family_from_text,
)
from backend.safetensors_io import read_header
from backend.service import dispatch_api, inspect_file
from backend.train_base import lookup_base_model_hash, resolve_train_base


def _write_safetensors(path: Path, tensors: dict[str, list[int]], meta: dict[str, str]) -> Path:
    """纯手写 safetensors 容器（无需 torch），数据区全 0。"""
    header: dict[str, object] = {"__metadata__": meta}
    offset = 0
    blob = bytearray()
    for name, info in tensors.items():
        if isinstance(info, dict):
            shape = info.get("shape") or []
            dtype = str(info.get("dtype") or "F32")
        else:
            shape = list(info)
            dtype = "F32"
        n = 1
        for d in shape:
            n *= int(d)
        byte_len = n * 4  # F32 便于整数手算
        header[name] = {"dtype": dtype, "shape": list(shape), "data_offsets": [offset, offset + byte_len]}
        blob.extend(b"\x00" * byte_len)
        offset += byte_len
    hj = json.dumps(header, ensure_ascii=False).encode("utf-8")
    pad = (-len(hj)) % 8
    hj = hj + b" " * pad
    path.write_bytes(struct.pack("<Q", len(hj)) + hj + bytes(blob))
    return path


def _lora_pairs(prefixes: list[str], w: int = 2048, r: int = 16) -> dict:
    t: dict = {}
    for p in prefixes:
        t[p + ".lora_down.weight"] = {"shape": [r, w], "dtype": "BF16"}
        t[p + ".lora_up.weight"] = {"shape": [w, r], "dtype": "BF16"}
    return t


@pytest.fixture()
def iso_dir(tmp_path, monkeypatch):
    d = tmp_path / "lens_data"
    d.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("LENS_DATA_DIR", str(d))
    return d


# ---------------- 1. CivitAI 官方生图标签目录 ----------------

def test_official_civitai_image_catalog_coverage():
    keys = set(CIVITAI_IMAGE_CATALOG.keys())
    # 用户点名与核实过的官方原名标签
    for required in [
        "Anima", "Anima Turbo", "ZImageBase", "ZImageTurbo",
        "Flux.2 D", "Flux.2 Klein 4B", "Flux.2 Klein 4B-base", "Flux.2 Klein 9B", "Flux.2 Klein 9B-base",
        "Flux.3", "Flux.3 Klein", "Flux.3 Klein-base",
        "Qwen", "Qwen 2.1", "Qwen 2.1 Turbo",
        "MOSS Image", "MOSS Image Turbo",
        "AuraFlow", "Pony V7", "Illustrious", "NoobAI", "Pony",
    ]:
        assert required in keys, f"缺少 CivitAI 官方标签 {required}"
    # Pony V7 归属 AuraFlow 而非 SDXL
    assert CIVITAI_IMAGE_CATALOG["Pony V7"]["arch_family"] == "AuraFlow"
    assert CIVITAI_IMAGE_CATALOG["Pony"]["arch_family"] == "SDXL"
    # Anima 为独立官方标签（不伪造 CivitAI 不存在的 Anima 2.9B 标签）
    assert "Anima 2.9B" not in CIVITAI_IMAGE_CATALOG
    # 下拉预设本地支持项与官方原名对应
    preset_vals = {p["value"] for p in FAMILY_PRESETS}
    for req_local in ("Anima", "Anima Turbo", "ZImageBase", "ZImageTurbo", "Flux.2 D", "Flux.2 Klein 4B", "Qwen", "MOSS Image"):
        assert req_local in preset_vals


def test_family_text_official_labels():
    assert family_from_text("Qwen-Image")["base_family"] == "Qwen"
    assert family_from_text("Qwen 2.1")["base_family"] == "Qwen 2.1"
    assert family_from_text("Z-Image-Turbo")["base_family"] == "ZImageTurbo"
    assert family_from_text("Z-Image")["base_family"] == "ZImageBase"
    assert family_from_text("Pony Diffusion V7")["base_family"] == "Pony V7"
    assert family_from_text("Pony Diffusion V7")["arch_family"] == "AuraFlow"
    assert family_from_text("Pony Diffusion V6 XL")["base_family"] == "Pony"


# ---------------- 2. Anima 28/40/52 块与 LLLite ----------------

def _anima_entries(max_block: int, submods=("self_attn.q_proj", "self_attn.output_proj", "mlp.layer1")) -> dict:
    ps = []
    for i in range(max_block + 1):
        for s in submods:
            ps.append(f"diffusion_model.blocks.{i}.{s}")
    return _lora_pairs(ps, w=2048, r=16)


def test_anima_block_layout_28_40_52_with_stated_anima():
    # 内嵌只写 Anima，但实测块索引覆盖到 35 / 45
    e28 = _anima_entries(27)
    r28 = analyze_safetensors(e28, {"ss_base_model_version": "Anima"}, file_path="char_lora.safetensors")
    assert r28["base_family"] == "Anima" and r28["display_subnote"] == "28层"
    assert r28["arch_family"] == "Anima" and r28["arch_key"] == "Anima"

    e40 = _anima_entries(35)
    r40 = analyze_safetensors(e40, {"ss_base_model_version": "Anima"}, file_path="char_lora.safetensors")
    assert r40["base_family"] == "Anima" and r40["display_subnote"] == "40层"
    assert r40["arch_family"] == "Anima-2.9B" and r40["arch_key"] == "Anima"

    e52 = _anima_entries(45)
    r52 = analyze_safetensors(e52, {"ss_base_model_version": "Anima"}, file_path="char_lora.safetensors")
    assert r52["base_family"] == "Anima" and r52["display_subnote"] == "52层"
    assert r52["arch_family"] == "Anima-3.8B" and r52["arch_key"] == "Anima"

    # 文本明确写 3.8B，但只训练了前 20 个块（未超 28）→ 按文本判 3.8B 并说明实测覆盖
    e_part = _anima_entries(19)
    r_part = analyze_safetensors(e_part, {}, file_path="anima_3.8b_style_part.safetensors")
    assert r_part["base_family"] == "Anima" and r_part["arch_family"] == "Anima-3.8B" and r_part["display_subnote"] == "52层"


def test_anima_kohya_flat_and_lllite(iso_dir):
    # Kohya 下划线扁平键 lora_unet_blocks_38_self_attn_output_proj
    ek = _lora_pairs([f"lora_unet_blocks_{i}_self_attn_output_proj" for i in range(0, 39, 2)], w=2048)
    rk = analyze_safetensors(ek, {}, file_path="anim_test.safetensors")
    assert rk["base_family"] == "Anima" and rk["display_subnote"] == "40层" and rk["arch_family"] == "Anima-2.9B"

    # LLLite 文件：非标准结构但不应报非典型警告，归类工具增强并给出 model_patches 提示
    p = iso_dir / "Anima_LLLite_pose_v1.safetensors"
    _write_safetensors(p, _lora_pairs(["lllite_conditioning1.conv1", "lllite_conditioning2.conv1"], w=256, r=8), {"ss_base_model_version": "Anima"})
    info = inspect_file(str(p))
    a = info["analysis"]
    assert a["base_family"] == "Anima" and a["display_subnote"] == "LLLite"
    assert a["patch_kind"] == "Anima-LLLite"
    assert a["category"] == "工具增强"
    assert "LLLite" in a["network_type"]
    tp = dispatch_api("training/get", {"path": str(p)})
    assert tp.get("ok") is True
    assert tp.get("extra_tips") == [], "训练页不再输出提示/建议话术（LLLite 加载位置由前端客观标签展示）"


def test_llm_adapter_group_and_tip(iso_dir):
    e = _lora_pairs([
        "diffusion_model.blocks.0.self_attn.q_proj",
        "diffusion_model.llm_adapter.layers.0.self_attn.q_proj",
    ], w=2048)
    e["diffusion_model.llm_adapter.layers.1.mlp.layer1.lora_down.weight"] = {"shape": [16, 2048], "dtype": "BF16"}
    e["diffusion_model.llm_adapter.layers.1.mlp.layer1.lora_up.weight"] = {"shape": [2048, 16], "dtype": "BF16"}
    r = analyze_safetensors(e, {"ss_base_model_version": "Anima"})
    assert r["module_groups"]["llm_adapter"] == 2
    assert r["module_groups"]["dit"] >= 1
    p = iso_dir / "anima_llm_test.safetensors"
    _write_safetensors(p, e, {"ss_base_model_version": "Anima"})
    tp = dispatch_api("training/get", {"path": str(p)})
    assert tp.get("ok") is True and tp.get("extra_tips") == []
    assert (tp.get("module_groups") or {}).get("llm_adapter") == 2


# ---------------- 3. Klein 4B/9B、Flux.2 D 与普通 Flux.1 不误判 ----------------

def _klein_entries(db: int, sb: int, w: int) -> dict:
    ps = []
    for i in range(db):
        ps.append(f"transformer.double_blocks.{i}.img_attn.to_q")
    for i in range(sb):
        ps.append(f"transformer.single_blocks.{i}.linear")
    e = _lora_pairs(ps, w=w, r=16)
    # Flux.2 独有全局调制投影
    e["double_stream_modulation_img.lin.lora_down.weight"] = [16, w]
    e["double_stream_modulation_img.lin.lora_up.weight"] = [w, 16]
    return e


def test_klein_4b_9b_base_and_flux2d():
    r4_base = analyze_safetensors(_klein_entries(5, 20, 3072), {}, file_path="flux2_klein_base_4b.safetensors")
    assert r4_base["base_family"] == "Flux.2 Klein 4B-base"
    assert r4_base["arch_family"] == "Flux.2 Klein 4B" and r4_base["arch_key"] == "Flux.2 Klein"

    r4 = analyze_safetensors(_klein_entries(5, 20, 3072), {}, file_path="flux2_klein_4b_distilled.safetensors")
    assert r4["base_family"] == "Flux.2 Klein 4B" and r4["arch_family"] == "Flux.2 Klein 4B"

    r9_base = analyze_safetensors(_klein_entries(8, 24, 4096), {"model.arch": "flux2_klein_9b"}, file_path="klein9.safetensors")
    assert r9_base["base_family"] == "Flux.2 Klein 9B-base" and r9_base["arch_family"] == "Flux.2 Klein 9B"

    r9 = analyze_safetensors(_klein_entries(8, 24, 4096), {}, file_path="klein_9b_distilled.safetensors")
    assert r9["base_family"] == "Flux.2 Klein 9B"

    rd = analyze_safetensors(_klein_entries(8, 48, 6144), {"model.arch": "flux2"}, file_path="flux2_dev.safetensors")
    assert rd["base_family"] == "Flux.2 D" and rd["arch_key"] == "Flux.2"

    # 普通 Flux.1 即使只训练前 4 个 double_blocks 也绝不误判成 Klein 4B
    fp = _lora_pairs([f"lora_unet_double_blocks_{i}_img_attn_qkv" for i in range(4)] + [f"lora_unet_single_blocks_{i}_linear1" for i in range(4)], w=3072)
    rf = analyze_safetensors(fp, {}, file_path="flux1_character.safetensors")
    assert rf["base_family"] == "Flux.1 D" and rf["arch_family"] == "Flux.1"


def test_z_image_base_and_turbo():
    ps = []
    for i in range(30):
        ps.extend([f"transformer.layers.{i}.attention.to_q", f"transformer.layers.{i}.feed_forward.w1", f"transformer.layers.{i}.feed_forward.w3"])
    e = _lora_pairs(ps, w=3840, r=16)
    e["noise_refiner.0.attention.to_q.lora_down.weight"] = [16, 3840]
    r = analyze_safetensors(e, {}, file_path="z_image_char.safetensors")
    assert r["base_family"] == "ZImageBase" and r["arch_key"] == "Z-Image"
    rt = analyze_safetensors(e, {"model.arch": "zimage:turbo"}, file_path="z.safetensors")
    assert rt["base_family"] == "ZImageTurbo" and rt["arch_key"] == "Z-Image Turbo"
    # CFG 参考区间：Z-Image Turbo cfg 应偏 1（参考区间存在）
    from backend.profiles import REFERENCE_PROFILES
    assert "Z-Image" in REFERENCE_PROFILES and "Z-Image Turbo" in REFERENCE_PROFILES and "Anima" in REFERENCE_PROFILES


# ---------------- 4. 特调基底 train_base 识别与持久化 ----------------

def test_train_base_priority_and_tuned_catalog(iso_dir):
    p = iso_dir / "my_character_wai_v11.safetensors"
    meta = {"ss_base_model_version": "sdxl_base_v1", "ss_sd_model_name": "waiNSFWIllustrious_v110.safetensors"}
    _write_safetensors(p, _lora_pairs(["lora_unet_input_blocks_0_attn2_to_q"], w=2048), meta)

    # 内嵌特调库命中
    info = inspect_file(str(p))
    a = info["analysis"]
    assert a["base_family"] == "SDXL 1.0"  # 家族仍是 SDXL（Illustrious/WAI 属于 SDXL 结构族）
    assert a["train_base"] == "WAI-NSFW-illustrious-SDXL"
    assert a["train_base_info"]["is_special"] is True
    assert a["train_base_info"]["source"] == "stated_sd_name"

    # 单文件原则：旁车同名 yaml 不参与训练基底识别，仍以内嵌 ss_sd_model_name 为准
    cfg_p = iso_dir / "my_character_wai_v11.yaml"
    cfg_p.write_text('model:\n  name_or_path: "D:/ckpts/NoobAI-XL-Vpred-v1.0.safetensors"\n', encoding="utf-8")
    info2 = inspect_file(str(p))
    assert "NoobAI-XL" not in info2["analysis"]["train_base"]
    assert info2["analysis"]["train_base_info"]["source"] != "config"

    # 优先级：手动指定高于一切，且持久化到 annotations.json，不修改模型文件
    sha_before = hashlib.sha256(p.read_bytes()).hexdigest()
    res = dispatch_api("annotations/update", {"path": str(p), "train_base": "Prefect Pony XL v6.1 特调"})
    assert res["ok"] is True
    assert res["fresh"]["analysis"]["train_base"] == "Prefect Pony XL v6.1 特调"
    assert res["fresh"]["analysis"]["train_base_info"]["is_manual"] is True
    saved_ann = json.loads((iso_dir / "annotations.json").read_text(encoding="utf-8"))
    items = saved_ann["items"]
    assert len(items) == 1 and list(items.values())[0]["train_base"] == "Prefect Pony XL v6.1 特调"
    assert hashlib.sha256(p.read_bytes()).hexdigest() == sha_before

    # reset_all 清空手动训练基底后回退到自动识别
    res2 = dispatch_api("annotations/update", {"path": str(p), "reset_all": True})
    assert res2["fresh"]["analysis"]["train_base_info"]["is_manual"] is False


def test_train_base_official_base_not_marked_special(iso_dir):
    p = iso_dir / "sdxl_style_detail.safetensors"
    _write_safetensors(p, _lora_pairs(["lora_unet_input_blocks_0_attn2_to_q"], w=2048), {
        "ss_sd_model_name": "sd_xl_base_1.0.safetensors", "ss_base_model_version": "sdxl_base_v1",
    })
    a = inspect_file(str(p))["analysis"]
    assert a["train_base"] == "sd_xl_base_1.0"
    assert a["train_base_info"]["is_special"] is False  # 官方原始底模不贴特调标签

    # Anima 官方 HF 仓库路径也不误判为特调
    name, ti = resolve_train_base({}, {}, {"base_model": "circlestone-labs/Anima-Base-v1.0-Diffusers"}, "x.safetensors", "Anima")
    assert ti["is_special"] is False


# ---------------- 5. 底模哈希反查（独立缓存、不污染 LoRA 在线卡片） ----------------

def test_base_hash_lookup_cache_and_isolation(iso_dir):
    own_sha = "b" * 64
    lora_file_hash = "c" * 64
    p = iso_dir / "char_lora.safetensors"
    _write_safetensors(p, _lora_pairs(["lora_unet_input_blocks_0_attn2_to_q"], w=2048), {
        "sshs_model_hash": own_sha, "ss_base_model_version": "sdxl_base_v1",
    })
    # 预置 LoRA 自身在线卡片缓存，验证反查绝不覆盖
    from backend.online import _save_online_cache, get_cached_online
    _save_online_cache([lora_file_hash], {"model_name": "LoRA 本体卡片", "model_id": 111})

    api_payload = {
        "id": 987654, "modelId": 555, "name": "v14.0", "baseModel": "Illustrious",
        "model": {"id": 555, "name": "WAI-NSFW-illustrious-SDXL", "type": "Checkpoint"},
    }
    calls = {"n": 0}

    def fake_get(cfg, endpoint, params=None):
        calls["n"] += 1
        assert "/model-versions/by-hash/" in endpoint
        return dict(api_payload), {"web_base": "https://civitai.com"}, [], False

    with patch("backend.train_base._get_civitai_json", side_effect=fake_get):
        r1 = lookup_base_model_hash(own_sha, model_path=str(p))
        assert r1["ok"] is True and r1["found"] is True and r1["from_cache"] is False
        assert r1["entry"]["model_name"] == "WAI-NSFW-illustrious-SDXL"
        assert r1["entry"]["version_name"] == "v14.0"
        assert "modelVersionId=987654" in r1["entry"]["web_url"]
        assert r1["train_base"] == "WAI-NSFW-illustrious-SDXL"
        assert r1["train_base_info"]["source"] == "hash_lookup"
        assert calls["n"] == 1

        # 第二次命中缓存，零网络请求
        r2 = lookup_base_model_hash(own_sha, model_path=str(p))
        assert r2["from_cache"] is True and calls["n"] == 1

        # 独立缓存文件存在，且 LoRA 在线卡片缓存完全未被污染
        assert (iso_dir / "base_hash_cache.json").is_file()
        assert get_cached_online(lora_file_hash) == get_cached_online(lora_file_hash)
        assert get_cached_online(lora_file_hash)["model_name"] == "LoRA 本体卡片"

    # 后续 inspect_file 自动以反查结果作为最高自动证据展示训练基底
    info_after = inspect_file(str(p))
    assert info_after["analysis"]["train_base"] == "WAI-NSFW-illustrious-SDXL"
    assert info_after["analysis"]["train_base_info"]["source"] == "hash_lookup"


def test_base_hash_lookup_404_negative_and_network_error(iso_dir):
    h404 = "a" * 64
    hnet = "d" * 64

    def fake_404(cfg, endpoint, params=None):
        fake_404.n += 1
        return None, {"web_base": "https://civitai.com"}, [], True
    fake_404.n = 0

    with patch("backend.train_base._get_civitai_json", side_effect=fake_404):
        r1 = lookup_base_model_hash(h404)
        assert r1["found"] is False and r1["not_found"] is True
        assert fake_404.n == 1
        # 24h 内命中负缓存不重复请求
        r2 = lookup_base_model_hash(h404)
        assert r2["from_cache"] is True and fake_404.n == 1
        # force=True 强制重试
        r3 = lookup_base_model_hash(h404, force=True)
        assert fake_404.n == 2

    def fake_net_err(cfg, endpoint, params=None):
        fake_net_err.n += 1
        return None, {"web_base": "https://civitai.com"}, ["连接超时"], False
    fake_net_err.n = 0

    with patch("backend.train_base._get_civitai_json", side_effect=fake_net_err):
        e1 = lookup_base_model_hash(hnet)
        assert e1["found"] is False and e1.get("network_error") is True
        # 网络异常绝不写负缓存，第二次立即重试网络
        e2 = lookup_base_model_hash(hnet)
        assert fake_net_err.n == 2 and e2.get("from_cache") is not True


def test_dispatch_base_lookup_and_same_hash_guard(iso_dir):
    h = "e" * 64
    p = iso_dir / "anima_base_test.safetensors"
    _write_safetensors(p, _lora_pairs(["diffusion_model.blocks.0.self_attn.q_proj"], w=2048), {"sshs_model_hash": h, "ss_base_model_version": "Anima"})
    with patch("backend.train_base._get_civitai_json", return_value=(
        {"id": 1, "modelId": 2, "name": "Base", "baseModel": "Anima", "model": {"id": 2, "name": "Anima 2.9B 特调底座", "type": "Checkpoint"}},
        {"web_base": "https://civitai.com"}, [], False,
    )):
        # 只传 path 也能自动提取 sshs_model_hash
        res = dispatch_api("base/lookup-hash", {"path": str(p)})
        assert res["found"] is True and res["train_base"] == "Anima 2.9B 特调底座"


# ---------------- 6. 性能缓存、大元数据瘦身与配置持久化 ----------------

def test_metadata_slim_and_on_demand_full(iso_dir):
    p = iso_dir / "big_meta_lora.safetensors"
    big_tag_json = json.dumps({f"tag_{i:05d}": [1, 1] for i in range(1200)}, ensure_ascii=False)
    assert len(big_tag_json) > 15000
    meta = {
        "ss_tag_frequency": big_tag_json,
        "ss_base_model_version": "sdxl_base_v1",
        "ss_network_dim": "32",
        "ss_network_alpha": "16",
        "modelspec.title": "测试标题",
    }
    _write_safetensors(p, _lora_pairs(["lora_unet_input_blocks_0_attn2_to_q"], w=2048), meta)

    info = inspect_file(str(p))
    assert info["metadata_slim"] is True
    assert "ss_tag_frequency" in info["omitted_meta_keys"]
    assert "ss_tag_frequency" not in info["raw_metadata"]
    # 普通字段完整保留，键数统计仍为真实键数
    assert info["raw_metadata"]["modelspec.title"] == "测试标题"
    assert info["meta_key_count"] == 5

    # 按需接口秒回完整内容
    full = dispatch_api("files/metadata", {"path": str(p)})
    assert full["ok"] is True and full["raw_metadata"]["ss_tag_frequency"] == big_tag_json

    # 训练接口内部依然使用完整 parsed_metadata 正常生成透视
    tp = dispatch_api("training/get", {"path": str(p)})
    assert tp["ok"] is True

    # 标注快路径：只改 train_base 或 category，结果立即生效且速度快
    t0 = time.perf_counter()
    for i in range(5):
        r = dispatch_api("annotations/update", {"path": str(p), "train_base": f"自定义特调基底 #{i}", "category": "角色人物"})
    dt_avg = (time.perf_counter() - t0) / 5.0
    assert r["fresh"]["analysis"]["train_base"] == "自定义特调基底 #4"
    assert r["fresh"]["category"] == "角色人物"
    assert dt_avg < 0.2  # 每次标注更新平均小于 200ms（本机实测通常 <10ms）


def test_read_header_lru_cache_and_window_titlebar_config(iso_dir):
    p = iso_dir / "cache_test.safetensors"
    _write_safetensors(p, {"a.lora_down.weight": [8, 16]}, {"k": "v1"})
    h1 = read_header(str(p))
    h1["tensor_count"] = -999  # 修改返回的外层 dict 不应污染内部缓存
    h2 = read_header(str(p))
    assert h2["tensor_count"] == 1 and h2["raw_metadata"]["k"] == "v1"

    cfg = load_config()
    assert cfg.get("windowTitleBar") == "frameless"
    update_config({"windowTitleBar": "native"})
    cfg2 = load_config()
    assert cfg2.get("windowTitleBar") == "native"
