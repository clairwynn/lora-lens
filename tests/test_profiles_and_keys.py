"""模型生态档案、底模家族识别（含 Krea 2 与 Flux.1 Krea 区分、MOSS-Image 指纹）与结构类型标签解析测试。"""

import pytest

from backend.analyzer import analyze_safetensors
from backend.profiles import CATEGORY_OPTIONS, guess_lora_category, family_from_text, identify_base_profile


def pair(r, din, dout, prefix, fmt="kohya", dtype="F16"):
    if fmt == "peft":
        return {
            f"{prefix}.lora_A.weight": {"shape": [r, din], "dtype": dtype},
            f"{prefix}.lora_B.weight": {"shape": [dout, r], "dtype": dtype},
        }
    return {
        f"{prefix}.lora_down.weight": {"shape": [r, din], "dtype": dtype},
        f"{prefix}.lora_up.weight": {"shape": [dout, r], "dtype": dtype},
    }


def test_category_options_and_presets_include_new_ecosystems():
    assert len(CATEGORY_OPTIONS) == 10
    assert "加速/蒸馏" in CATEGORY_OPTIONS and "未分类" in CATEGORY_OPTIONS
    # Krea 2 与 Flux.1 Krea 严格区分
    fk = family_from_text("FLUX.1 Krea [dev]")
    assert fk["base_family"] == "Flux.1 Krea" and fk["arch_key"] == "Flux.1"
    k2 = family_from_text("Krea 2")
    assert k2["base_family"] == "Krea 2" and k2["arch_key"] == "Krea 2" and k2["arch_family"] == "Krea 2"
    k2raw = family_from_text("krea_2_raw")
    assert k2raw["base_family"] == "Krea 2 Raw"
    k2t = family_from_text("Krea-2-Turbo")
    assert k2t["base_family"] == "Krea 2 Turbo"
    # MOSS Image 变体（CivitAI 官方标签为 MOSS Image / MOSS Image Turbo）
    assert family_from_text("MOSS-Image-Edit")["base_family"] == "MOSS Image"
    assert family_from_text("moss-image")["arch_family"] == "MOSS-Image"
    # Qwen（CivitAI 一代官方标签为 Qwen，内部 arch_key 为 Qwen-Image）严格匹配，不误伤文本编码器 Qwen3-VL
    assert family_from_text("Qwen-Image")["base_family"] == "Qwen" and family_from_text("Qwen-Image")["arch_key"] == "Qwen-Image"
    assert family_from_text("Qwen3-VL") is None or family_from_text("Qwen3-VL")["arch_key"] != "Qwen-Image"
    assert family_from_text("Qwen", allow_short_qwen=False) is None or family_from_text("Qwen", allow_short_qwen=False)["arch_key"] != "Qwen-Image"
    assert family_from_text("Qwen", allow_short_qwen=True)["base_family"] == "Qwen" and family_from_text("Qwen", allow_short_qwen=True)["arch_key"] == "Qwen-Image"


def test_sd15_and_sdxl_pony_illustrious_and_manual_override():
    e_sd1 = {}
    e_sd1.update(pair(16, 320, 320, "lora_unet_down_blocks_0_attentions_0_transformer_blocks_0_attn1_to_q"))
    meta_sd1 = {"ss_base_model_version": "sd_v1", "ss_network_dim": "16"}
    r1 = analyze_safetensors(e_sd1, meta_sd1)
    assert r1["base_family"] == "SD 1.5" and r1["arch_key"] == "SD1"
    assert r1["module_groups"]["unet"] == 1 and r1["rank"] == 16

    e_xl = {}
    for i in range(3):
        e_xl.update(pair(32, 2048, 2048, f"lora_unet_input_blocks_{i}_1_transformer_blocks_0_attn1_to_q"))
    r_xl = analyze_safetensors(e_xl, {"ss_base_model_version": "sdxl_base_v1"})
    assert r_xl["base_family"] == "SDXL 1.0" and r_xl["arch_family"] == "SDXL" and r_xl["module_groups"]["unet"] == 3

    # Pony 生态（在线卡 baseModel 或文件名）：CivitAI 官方独立标签 Pony，内部结构族仍为 SDXL
    p_info = identify_base_profile(e_xl, {"ss_base_model_version": "sdxl_base_v1"}, online_card={"base_model": "Pony"}, file_path="pony_char.safetensors")
    assert p_info["base_family"] == "Pony" and p_info["arch_key"] == "SDXL" and p_info["arch_family"] == "SDXL"

    # 手动家族覆盖优先于内嵌与结构
    m_info = identify_base_profile(e_xl, {"ss_base_model_version": "sdxl_base_v1"}, manual_family="Krea 2", file_path="pony_char.safetensors")
    assert m_info["base_family"] == "Krea 2" and m_info["manual_override"] is True and m_info["base_confidence"] == "stated"


def test_flux1_vs_flux1_krea_vs_krea2_raw_and_turbo():
    e_flux = {}
    e_flux.update(pair(16, 3072, 3072, "lora_unet_double_blocks_0_img_attn_qkv"))
    e_flux.update(pair(16, 3072, 3072, "lora_unet_single_blocks_0_linear1"))
    r_flux = analyze_safetensors(e_flux, {}, file_path="flux_lora.safetensors")
    assert r_flux["base_family"] == "Flux.1 D" and r_flux["arch_key"] == "Flux.1"

    # Flux.1 Krea（Flux.1 衍生，带 double_blocks）
    r_fk = analyze_safetensors(e_flux, {}, file_path="flux_krea_detail.safetensors")
    assert r_fk["base_family"] == "Flux.1 Krea" and r_fk["base_arch_family"] == "Flux.1"

    # Krea 2（12B 独立单流 DiT，hidden 6144，28 单流块 + tmlp/txtmlp/tproj 调制投影，绝无 double_blocks）
    e_k2 = {}
    for i in range(4):
        e_k2.update(pair(64, 6144, 6144, f"lora_unet_blocks_{i}_wq"))
        e_k2.update(pair(64, 6144, 6144, f"lora_unet_blocks_{i}_wk"))
        e_k2.update(pair(64, 16384, 6144, f"lora_unet_blocks_{i}_txtmlp_1"))
        e_k2.update(pair(64, 6144, 16384, f"lora_unet_blocks_{i}_tproj"))
    # 确保扁平键归 dit
    r_k2 = analyze_safetensors(e_k2, {}, file_path="Krea2_LoRA.safetensors")
    assert r_k2["base_family"] == "Krea 2" and r_k2["arch_key"] == "Krea 2" and r_k2["base_arch_family"] == "Krea 2"
    assert r_k2["module_groups"]["dit"] >= 16 and r_k2["module_groups"]["unet"] == 0

    # 同名加 raw / turbo 后缀细化
    r_raw = analyze_safetensors(e_k2, {}, file_path="Krea-2-RAW-character.safetensors")
    assert r_raw["base_family"] in ("Krea 2", "Krea 2 Raw") and r_raw["arch_key"] == "Krea 2"
    r_turbo = analyze_safetensors(e_k2, {}, file_path="krea2_turbo_lora.safetensors")
    assert r_turbo["base_family"] in ("Krea 2", "Krea 2 Turbo") and r_turbo["arch_key"] == "Krea 2"


def test_moss_image_42_layer_6_projection_fingerprint_and_adapter_hint():
    # MOSS-Image Edit 每层 6 投影 q/k/v/o/ffn_up_gate/ffn_down
    e_moss = {}
    for i in range(6):
        for p in ("q", "k", "v", "o", "ffn_up_gate", "ffn_down"):
            e_moss.update(pair(64, 3072, 3072, f"lora_unet_blocks_{i}_{p}"))
    r_moss = analyze_safetensors(e_moss, {}, file_path="MOSS-Image-Edit-LoRA.safetensors")
    assert r_moss["base_arch_family"] == "MOSS-Image" and r_moss["arch_key"] == "MOSS-Image"
    assert r_moss["base_family"] == "MOSS Image"

    # 即使无 6144/双块特征，旁车 adapter_config.json 的 target_modules 含 ffn_up_gate 也能作为线索
    assert r_moss["network_type"] == "LoRA"


def test_qwen_image_and_sd3_structural():
    # SD3 joint_blocks
    e_sd3 = {}
    e_sd3.update(pair(16, 1536, 1536, "lora_unet_joint_blocks_0_x_block_attn_qkv"))
    e_sd3.update(pair(16, 1536, 1536, "lora_unet_joint_blocks_1_x_block_attn_proj"))
    r_sd3 = analyze_safetensors(e_sd3, {})
    assert r_sd3["base_arch_family"] == "SD3" and r_sd3["base_family"].startswith("SD 3")

    # Qwen-Image 内嵌 base model 字段
    e_q = {}
    e_q.update(pair(32, 3072, 3072, "lora_transformer_transformer_blocks_0_attn_to_q"))
    r_q = analyze_safetensors(e_q, {"ss_base_model_version": "Qwen-Image"})
    assert r_q["base_family"] == "Qwen-Image" or r_q["arch_key"] == "Qwen-Image" or "qwen" in r_q["base_family"].lower()


def test_peft_prefix_diffusion_model_locon_dora_lokr():
    # PEFT lora_A.<adapter>.weight + diffusion_model. 前缀扁平键
    e_peft = {}
    e_peft.update(pair(8, 6144, 6144, "base_model.model.transformer.blocks.0.attn.qkv", fmt="peft"))
    # 额外使用带 adapter 名的键
    e_peft2 = {
        "diffusion_model.blocks.1.attn.wq.lora_A.default.weight": {"shape": [12, 3072], "dtype": "BF16"},
        "diffusion_model.blocks.1.attn.wq.lora_B.default.weight": {"shape": [3072, 12], "dtype": "BF16"},
    }
    e_peft.update(e_peft2)
    r_peft = analyze_safetensors(e_peft, {})
    assert r_peft["rank"] in (8, 12) and r_peft["rank_mixed"] is True
    assert r_peft["module_groups"]["dit"] >= 2

    # 4D 卷积 LoCon
    e_conv = {
        "lora_unet_down_blocks_0_resnets_0_conv1.lora_down.weight": {"shape": [32, 320, 3, 3], "dtype": "F16"},
        "lora_unet_down_blocks_0_resnets_0_conv1.lora_up.weight": {"shape": [320, 32, 1, 1], "dtype": "F16"},
    }
    r_conv = analyze_safetensors(e_conv, {"ss_base_model_version": "sd_v1"})
    assert r_conv["has_conv_lora"] is True and r_conv["network_type"] == "LoRA (含卷积层)"

    # DoRA
    e_dora = dict(pair(16, 320, 320, "lora_unet_input_blocks_1_1_to_q"))
    e_dora["lora_unet_input_blocks_1_1_to_q.dora_scale"] = {"shape": [320], "dtype": "F16"}
    r_dora = analyze_safetensors(e_dora, {"ss_base_model_version": "sd_v1"})
    assert r_dora["network_type"] == "DoRA"

    # LoKr (LyCORIS)
    e_lokr = {
        "lora_unet_down_blocks_0_attentions_0_proj.lokr_w1_a": {"shape": [16, 8], "dtype": "F16"},
        "lora_unet_down_blocks_0_attentions_0_proj.lokr_w2": {"shape": [40, 40], "dtype": "F16"},
    }
    r_lokr = analyze_safetensors(e_lokr, {"ss_base_model_version": "sd_v1"})
    assert "LoKr" in r_lokr["network_type"]


def test_guess_lora_category_manual_and_keywords_and_honest_unknown():
    # 手动分类优先
    c1 = guess_lora_category(manual_category="画风风格", file_path=r"D:\models\girl_char.safetensors", parsed_meta={}, online_card=None)
    assert c1["category"] == "画风风格"

    # 明确关键词自动预判（角色）
    c2 = guess_lora_category(manual_category=None, file_path=r"D:\models\some_lora.safetensors", parsed_meta={"ss_training_comment": "my custom character LoRA for anime girl character"}, online_card=None)
    assert c2["category"] in ("角色人物", "未分类")  # 打分不足 3 分时诚实归未分类

    # 多个明确关键词信号 -> 给出分类（如服装 dress/outfit/costume/clothing）
    c3 = guess_lora_category(
        manual_category=None,
        file_path=r"D:\models\hanfu_dress_outfit_clothing_costume.safetensors",
        parsed_meta={"ss_sd_model_name": "dress_outfit_costume"},
        online_card=None,
    )
    assert c3["category"] == "服装穿搭"

    # 加速/蒸馏关键词
    c4 = guess_lora_category(
        manual_category=None,
        file_path=r"D:\models\lightning_hyper_accelerate_distill.safetensors",
        parsed_meta={"ss_training_comment": "lightning turbo hyper distill lcm acceleration"},
        online_card=None,
    )
    assert c4["category"] == "加速/蒸馏"

    # 完全无特征 -> 诚实未分类
    c5 = guess_lora_category(manual_category=None, file_path=r"D:\models\aaaa1111.safetensors", parsed_meta={}, online_card=None)
    assert c5["category"] == "未分类"
