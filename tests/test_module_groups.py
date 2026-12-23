"""验证模块分组识别：Kohya SDXL 带 transformer_blocks 的 UNet 键不能被误判为 DiT。"""

from backend.analyzer import analyze_safetensors


def _pair(shape_down, shape_up):
    return {"shape": list(shape_down), "dtype": "F16"}, {"shape": list(shape_up), "dtype": "F16"}


def test_sdxl_transformer_blocks_classified_as_unet():
    entries = {}
    for i in range(4):
        base = f"lora_unet_input_blocks_{i}_1_transformer_blocks_0_attn2_to_q"
        d, u = _pair((32, 2048), (2048, 32))
        entries[f"{base}.lora_down.weight"] = d
        entries[f"{base}.lora_up.weight"] = u
    r = analyze_safetensors(entries, {})
    assert r["base_family"] == "SDXL 1.0"
    assert r["module_groups"]["unet"] == 4
    assert r["module_groups"]["dit"] == 0


def test_flux_double_and_single_still_dit_even_with_lora_unet_prefix():
    entries = {}
    d1, u1 = _pair((16, 3072), (3072, 16))
    entries["lora_unet_double_blocks_0_img_attn_qkv.lora_down.weight"] = d1
    entries["lora_unet_double_blocks_0_img_attn_qkv.lora_up.weight"] = u1
    entries["lora_unet_single_blocks_0_linear1.lora_down.weight"] = dict(d1)
    entries["lora_unet_single_blocks_0_linear1.lora_up.weight"] = dict(u1)
    r = analyze_safetensors(entries, {})
    assert r["base_family"] == "Flux.1 D"
    assert r["module_groups"]["dit"] == 2
    assert r["module_groups"]["unet"] == 0
