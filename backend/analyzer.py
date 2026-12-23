"""深度反推引擎：只读张量名、shape 与 dtype（不读权重字节），推断网络结构与底模家族。

严格区分「文件元数据写明的内容」与「根据张量结构推断的估计值」，并为推断给出依据。
"""

from __future__ import annotations

import math
import os
import re
import threading
import time
from collections import Counter, OrderedDict, defaultdict
from typing import Any

from .profiles import family_from_text, identify_base_profile, resolve_arch_for_family

_DOWN_SUFFIXES = (
    "lora_down.weight", "lora.down.weight", "lora_A.weight",
    ".lora_down", "lora.down", "lora_A",
)
_UP_SUFFIXES = (
    "lora_up.weight", "lora.up.weight", "lora_B.weight",
    ".lora_up", "lora.up", "lora_B",
)
# PEFT 多适配器命名：...lora_A.<adapter_name>.weight / ...lora_B.<adapter_name>.weight
_DOWN_SUFFIX_RE = re.compile(r"\.lora_a(?:\.[^.]+)?\.weight$", re.IGNORECASE)
_UP_SUFFIX_RE = re.compile(r"\.lora_b(?:\.[^.]+)?\.weight$", re.IGNORECASE)
_WEIGHT_GROUP_LABELS = {
    "dit": "DiT / 主干块", "unet": "UNet 主干", "te1": "文本编码器 TE1",
    "te2": "文本编码器 TE2", "llm_adapter": "LLM 适配器", "vae": "VAE", "other": "其它模块",
}


def _human_count(n: int) -> str:
    if not n:
        return "0"
    if n >= 1_000_000_000:
        return f"{n / 1_000_000_000:.2f} B"
    if n >= 1_000_000:
        return f"{n / 1_000_000:.2f} M"
    if n >= 1_000:
        return f"{n / 1_000:.1f} K"
    return str(n)


def _prod(shape: list[int] | tuple[int, ...]) -> int:
    p = 1
    for s in shape:
        try:
            p *= int(s)
        except Exception:
            return 0
    return p


def _strip_down_suffix(name: str) -> str | None:
    nl = name.lower()
    for suf in _DOWN_SUFFIXES:
        if nl.endswith(suf.lower()):
            return name[: -len(suf)].rstrip(".")
    m = _DOWN_SUFFIX_RE.search(name)
    if m:
        return name[: m.start()].rstrip(".")
    return None


def _strip_up_suffix(name: str) -> str | None:
    nl = name.lower()
    for suf in _UP_SUFFIXES:
        if nl.endswith(suf.lower()):
            return name[: -len(suf)].rstrip(".")
    m = _UP_SUFFIX_RE.search(name)
    if m:
        return name[: m.start()]
    return None


def _group_of(base_lower: str) -> str:
    # Anima LLM 条件器（llm_adapter / llm_conditioner）独立分组
    if "llm_adapter" in base_lower or "llm_conditioner" in base_lower:
        return "llm_adapter"
    # 文本编码器与 VAE 优先识别
    if any(k in base_lower for k in ["lora_te2", "text_encoder_2", "te2_", "_te2_", "embedders.1", "conditioner.embedders.1"]):
        return "te2"
    if any(k in base_lower for k in [
        "lora_te1", "text_encoder_1", "te1_", "_te1_", "lora_te_", "text_encoder",
        "cond_stage_model", "embedders.0", "conditioner.embedders.0", "te_text",
    ]):
        return "te1"
    if "vae" in base_lower or "first_stage_model" in base_lower:
        return "vae"

    # Flux 双流/单流与 SD3 联合注意力块强特征优先（部分框架会把 Flux LoRA 放在 lora_unet_ 前缀下）
    if any(k in base_lower for k in [
        "double_blocks", "single_blocks", "single_transformer_blocks", "joint_blocks",
    ]):
        return "dit"
    # UNet 显式块命名优先于通用 transformer_blocks（Kohya SDXL 的 lora_unet_input_blocks_..._transformer_blocks_... 属于 UNet）
    if any(k in base_lower for k in [
        "input_blocks", "middle_blocks", "output_blocks", "down_blocks", "up_blocks",
        "mid_block", "time_embed", "label_emb", "add_embedding",
    ]):
        return "unet"
    # Z-Image 主干 layers.N / noise_refiner.N / context_refiner.N（排除 UNet down_blocks 内的 layer 名）
    if re.search(r"(?:^|[._])layers[._]\d+", base_lower) or re.search(r"layers_\d+[_]", base_lower) \
        or "noise_refiner" in base_lower or "context_refiner" in base_lower:
        if any(tok in base_lower for tok in [
            "to_q", "to_k", "to_v", "to_out", "attention", "attn", "ffn", "w1", "w2", "w3",
            "linear", "ada", "modulation", "refiner", "layers", "norm",
        ]):
            return "dit"
    # 通用 transformer_blocks（且不在显式 UNet 路径下）归为 DiT
    if any(k in base_lower for k in [
        "transformer_blocks", "dit_blocks", "lora_transformer",
    ]):
        return "dit"
    # 扁平单流 DiT 块列表（如 Krea 2 / Anima 的 blocks.0.self_attn、MOSS 的 ffn_up_gate）：
    # 仅在明确含注意力/FFN/调制投影词时归为 DiT，避免误吞普通 UNet lora_unet 非块参数
    if re.search(r"(?:^|[._])blocks[._]\d+", base_lower) or re.search(r"blocks_\d+[_]", base_lower):
        if any(tok in base_lower for tok in [
            "self_attn", "cross_attn", "attn", "ffn", "mlp", "wq", "wk", "wv", "wo",
            "to_q", "to_k", "to_v", "_q_", ".q.", "_k_", "_v_", "ffn_up_gate", "gate", "linear", "tmlp", "txtmlp", "tproj",
            "output_proj", "q_proj", "k_proj", "v_proj",
        ]):
            return "dit"
    if any(k in base_lower for k in ["self_attn", "cross_attn", "ffn", "transformer", "output_proj"]):
        if re.search(r"blocks[._]\d+", base_lower) or re.search(r"blocks_\d+", base_lower):
            return "dit"
    if "lora_unet" in base_lower or "unet." in base_lower or "diffusion_model." in base_lower:
        return "unet"
    return "other"


_RE_IDX_PLAIN = re.compile(r"(?<!double)(?<!single)(?<!joint)(?<!down)(?<!up)(?<!input)(?<!middle)(?<!output)blocks[._](\d+)")
_RE_IDX_KOHYA = re.compile(r"blocks_(\d+)_")


def _block_indices(keys: list[str], kind: str) -> set[int]:
    out: set[int] = set()
    for k in keys:
        kl = k.lower()
        if kind == "double":
            pat_d, pat_k = r"double_blocks[._](\d+)", r"double_blocks_(\d+)_"
        elif kind == "single":
            pat_d, pat_k = r"(?<!non)single_blocks[._](\d+)", r"single_blocks_(\d+)_"
        else:
            # 普通主干块：排除 double_blocks / single_blocks / input_blocks 等（要求 blocks 前不是其它单词直接粘连）
            for m in re.finditer(r"blocks[._](\d+)", kl):
                start = m.start()
                before = kl[max(0, start - 16):start]
                if any(w in before for w in ("double_", "double_", "single_", "joint_", "down_", "up_", "input_", "middle_", "output_")) and re.search(r"(?:double|single|joint|down|up|input|middle|output)_$", before):
                    continue
                try:
                    out.add(int(m.group(1)))
                except ValueError:
                    pass
            for m in re.finditer(r"blocks_(\d+)_", kl):
                before = kl[max(0, m.start() - 16):m.start()]
                if re.search(r"(?:double|single|joint|down|up|input|middle|output)_$", before):
                    continue
                try:
                    out.add(int(m.group(1)))
                except ValueError:
                    pass
            continue
        for m in re.finditer(pat_d, kl):
            try:
                out.add(int(m.group(1)))
            except ValueError:
                pass
        for m in re.finditer(pat_k, kl):
            try:
                out.add(int(m.group(1)))
            except ValueError:
                pass
    return out


def _compute_block_stats(
    tensor_entries: dict[str, Any],
    cross_dims: Counter[int],
) -> dict[str, Any]:
    """只读张量名与 shape，计算 DiT 块索引覆盖、隐藏宽度和结构特征标志。"""
    keys = [str(k) for k in tensor_entries.keys()]
    low_keys = [k.lower() for k in keys]
    joined = " ".join(low_keys)
    joined_sample = " ".join(low_keys[:600])

    idx = _block_indices(keys, "plain")
    didx = _block_indices(keys, "double")
    sidx = _block_indices(keys, "single")

    # DiT 线性层输入/输出宽度众数（排除 TE 键，只统计 DiT/UNet 块上的 lora_down 输入维度与 lora_up 输出维度）
    in_dims: Counter[int] = Counter()
    out_dims: Counter[int] = Counter()
    for k, info in tensor_entries.items():
        if not isinstance(info, dict):
            continue
        kl = k.lower()
        if any(t in kl for t in ("lora_te", "text_encoder", "te1", "te2")):
            continue
        shp = info.get("shape") or []
        if not isinstance(shp, list) or len(shp) != 2:
            continue
        try:
            a, b = int(shp[0]), int(shp[1])
        except Exception:
            continue
        if any(s in kl for s in (".lora_down", "_lora_down", ".lora_a", "_lora_a")):
            if b > 0:
                in_dims[b] += 1
        elif any(s in kl for s in (".lora_up", "_lora_up", ".lora_b", "_lora_b")):
            if a > 0:
                out_dims[a] += 1
    # 取 lora_down 输入维度众数；若无则取 lora_up 输出维度众数（排除 Rank 本身混入的情况）
    cand_dims = in_dims or out_dims
    hidden_width = cand_dims.most_common(1)[0][0] if cand_dims else 0

    return {
        "dit_blocks_max": max(idx) if idx else -1,
        "dit_blocks_count": len(idx),
        "double_blocks_max": max(didx) if didx else -1,
        "double_blocks_count": len(didx),
        "single_blocks_max": max(sidx) if sidx else -1,
        "single_blocks_count": len(sidx),
        "hidden_width": hidden_width,
        "dim_2560_present": 2560 in in_dims or 2560 in out_dims,
        "has_output_proj": "output_proj" in joined_sample or "output_proj" in joined,
        "has_self_cross_attn": ("self_attn" in joined_sample and "cross_attn" in joined_sample),
        "has_mlp_layer12": any(t in joined_sample for t in ("mlp.layer1", "mlp_layer1", "mlp.layer2", "mlp_layer2")),
        "has_zimage_refiner": ("noise_refiner" in joined_sample or "context_refiner" in joined_sample),
        "has_w123_ffn": all(t in joined_sample for t in (".w1", ".w2", ".w3")) or all(t in joined_sample for t in ("_w1_", "_w2_", "_w3_")),
        "double_stream_modulation": "double_stream_modulation" in joined_sample or "double_stream_modulation" in joined,
        "single_stream_modulation": "single_stream_modulation" in joined_sample or "single_stream_modulation" in joined,
        "has_flux2_modulation": ("double_stream_modulation" in joined or "single_stream_modulation" in joined),
        "has_krea2_tmlp": "txtmlp" in joined_sample or "_tmlp_" in joined_sample or "tmlp_" in joined_sample,
        "has_moss_ffn": "ffn_up_gate" in joined_sample,
        "is_lllite": "lllite" in joined_sample or "lllite" in joined,
        "cross_dims": dict(cross_dims),
    }


def _is_cross_attn_module(base_lower: str) -> bool:
    # 跨注意力（与文本条件交互的注意力），排除自注意力 attn1/self_attn
    if any(k in base_lower for k in ["self_attn", "attn1", "attn_self"]):
        return False
    return any(k in base_lower for k in ["attn2", "cross_attn", "crossattn", "to_k", "to_v"])


def _extract_stated_metadata(parsed_meta: dict[str, Any]) -> dict[str, Any]:
    def pick(*keys: str) -> str | None:
        for k in keys:
            v = parsed_meta.get(k)
            if v is not None and v != "" and not isinstance(v, (dict, list)):
                return str(v)
        return None

    # 触发短语可能在 modelspec.trigger_phrase / triggers
    stated_base = pick("ss_base_model_version", "modelspec.architecture", "ss_sd_model_name")
    stated_sd_file = pick("ss_sd_model_name")
    stated_module = pick("ss_network_module")
    stated_dim = pick("ss_network_dim")
    stated_alpha = pick("ss_network_alpha")
    model_title = pick("modelspec.title", "ss_output_name", "name", "model_name")

    triggers: list[str] = []
    for k in ("modelspec.trigger_phrase", "modelspec.triggers", "trigger_words", "trigger", "instance_prompt"):
        v = parsed_meta.get(k)
        if v is None:
            continue
        if isinstance(v, list):
            for x in v:
                s = str(x).strip()
                if s and s not in triggers:
                    triggers.append(s)
        else:
            for part in re.split(r"[,，\n;；]+", str(v)):
                s = part.strip().strip('"').strip("'")
                if s and len(s) < 80 and s not in triggers:
                    triggers.append(s)

    comment = parsed_meta.get("ss_training_comment")
    comment_str = str(comment).strip() if comment is not None else ""

    return {
        "stated_base": stated_base,
        "stated_sd_file": stated_sd_file,
        "stated_module": stated_module,
        "stated_dim": stated_dim,
        "stated_alpha": stated_alpha,
        "model_title": model_title,
        "metadata_triggers": triggers,
        "training_comment": comment_str[:500] if comment_str else "",
    }


def analyze_safetensors(
    tensor_entries: dict[str, Any],
    parsed_meta: dict[str, Any],
    online_card: dict[str, Any] | None = None,
    manual_family: str | None = None,
    file_path: str = "",
    config_hints: dict[str, Any] | None = None,
) -> dict[str, Any]:
    stated = _extract_stated_metadata(parsed_meta)

    dtype_counts: Counter[str] = Counter()
    dtype_params: Counter[str] = Counter()
    total_params = 0
    tensor_count = 0

    down_modules: dict[str, tuple[list[int], str]] = {}
    up_modules: dict[str, tuple[list[int], str]] = {}
    hada_modules: set[str] = set()
    lokr_w1a_modules: set[str] = set()
    lokr_full_modules: set[str] = set()
    has_dora = False
    adapter_keys_seen = 0

    for name, info in tensor_entries.items():
        if not isinstance(info, dict):
            continue
        shape = info.get("shape") or []
        dtype = str(info.get("dtype", "unknown"))
        numel = _prod(shape) if isinstance(shape, list) else 0
        tensor_count += 1
        total_params += numel
        dtype_counts[dtype] += 1
        dtype_params[dtype] += numel

        nl = name.lower()
        if "dora_scale" in nl or "dora_magnitude" in nl:
            has_dora = True
            adapter_keys_seen += 1

        down_base = _strip_down_suffix(name)
        if down_base is not None:
            down_modules[down_base] = (list(shape), dtype)
            adapter_keys_seen += 1
            continue
        up_base = _strip_up_suffix(name)
        if up_base is not None:
            up_modules[up_base] = (list(shape), dtype)
            adapter_keys_seen += 1
            continue

        if nl.endswith("hada_w1_a") or nl.endswith("hada_w2_a"):
            base = re.sub(r"hada_w[12]_a(\.weight)?$", "", nl)
            down_modules[base] = (list(shape), dtype)  # hada A 的第一维也是 rank
            hada_modules.add(base)
            adapter_keys_seen += 1
            continue
        if nl.endswith("hada_w1_b") or nl.endswith("hada_w2_b"):
            adapter_keys_seen += 1
            continue
        if nl.endswith("lokr_w1_a") or nl.endswith("lokr_w2_a"):
            base = re.sub(r"lokr_w[12]_a(\.weight)?$", "", nl)
            lokr_w1a_modules.add(base)
            adapter_keys_seen += 1
            continue
        if nl.endswith("lokr_w1") or nl.endswith("lokr_w2"):
            base = re.sub(r"lokr_w[12](\.weight)?$", "", nl)
            lokr_full_modules.add(base)
            adapter_keys_seen += 1
            continue
        if "oft" in nl and ("lora" in nl or "oft_" in nl or nl.startswith("oft")):
            adapter_keys_seen += 1

    module_groups_counter: Counter[str] = Counter()
    group_modules: dict[str, set[str]] = defaultdict(set)

    all_module_bases = set(down_modules.keys()) | set(up_modules.keys()) | lokr_w1a_modules | lokr_full_modules
    rank_counter: Counter[int] = Counter()
    module_ranks: dict[str, int] = {}
    cross_dims: Counter[int] = Counter()
    all_hidden_dims: Counter[int] = Counter()

    for base in all_module_bases:
        grp = _group_of(base.lower())
        group_modules[grp].add(base)

        shape_info = down_modules.get(base) or up_modules.get(base)
        rank_val = None
        if base in down_modules:
            shp = down_modules[base][0]
            if len(shp) >= 2:
                rank_val = int(shp[0])
                # 如果是 2D 线性层，第二维是输入特征维度
                if len(shp) == 2 and int(shp[1]) > 0:
                    all_hidden_dims[int(shp[1])] += 1
                    if _is_cross_attn_module(base.lower()):
                        cross_dims[int(shp[1])] += 1
                # 用匹配的 up 形状交叉验证（若方向相反则取一致维度）
                if base in up_modules:
                    ushp = up_modules[base][0]
                    if len(ushp) >= 2 and len(shp) >= 2:
                        if int(ushp[0]) == int(shp[0]) and int(ushp[1]) != int(shp[0]):
                            # up 的第 0 维等于 down 的第 0 维（而非第 1 维），说明可能转置或非常规
                            pass
                        elif int(ushp[1]) == int(shp[0]) and int(ushp[0]) != int(shp[0]):
                            rank_val = int(shp[0])
        elif base in lokr_w1a_modules:
            # 在完整循环外计算 lokr_a 的 rank（上面只存了 base 集合，从 down_modules 未存，直接估算跳过）
            rank_val = None
        elif base in lokr_full_modules:
            # lokr 全矩阵的秩无法直接从分解维度确定，不计入 LoRA rank 统计
            rank_val = None

        if rank_val is not None and rank_val > 0:
            rank_counter[rank_val] += 1
            module_ranks[base] = rank_val

    for grp, mods in group_modules.items():
        module_groups_counter[grp] = len(mods)

    module_groups = {k: module_groups_counter.get(k, 0) for k in ["unet", "dit", "te1", "te2", "vae", "llm_adapter", "other"]}
    has_te2 = module_groups["te2"] > 0

    # ---- 网络类型判定 ----
    is_adapter = adapter_keys_seen > 0 and len(down_modules) + len(up_modules) > 0
    if not is_adapter and lokr_w1a_modules:
        is_adapter = True

    network_type = "未知结构"
    network_evidence: list[str] = []
    if lokr_w1a_modules or lokr_full_modules:
        network_type = "LoKr (LyCORIS)"
        network_evidence.append("检测到 lokr_w1 / lokr_w2 低秩 Kronecker 分解权重")
    elif hada_modules:
        network_type = "LoHa (LyCORIS)"
        network_evidence.append("检测到 hada_w1_a / hada_w1_b 类张量分解权重")
    elif has_dora and is_adapter:
        network_type = "DoRA"
        network_evidence.append("同时包含低秩 LoRA 矩阵与 dora_scale 幅度向量权重")
    elif is_adapter:
        network_type = "LoRA"
        network_evidence.append(f"检测到 {len(down_modules)} 组低秩 down/up 权重对（A/B 矩阵结构）")
        conv_count = sum(1 for shp, _ in down_modules.values() if len(shp) == 4)
        conv_dim_meta = parsed_meta.get("ss_network_args")
        if conv_count > 0:
            network_evidence.append(f"其中 {conv_count} 个模块作用于 4D 卷积层（含 Conv/LoCon 分支）")
            if network_type == "LoRA":
                network_type = "LoRA (含卷积层)"
    else:
        is_lllite_file = "lllite" in os.path.basename(file_path).lower() if file_path else False
        is_lllite_key = any("lllite" in k.lower() for k in tensor_entries.keys())
        if (is_lllite_file or is_lllite_key) and tensor_count <= 40:
            network_type = "Anima LLLite 补丁"
            network_evidence.append("识别为 ControlNet-LLLite 模型补丁（非标准低秩 LoRA，供 ModelPatchLoader 加载）")
        else:
            # 无 adapter 键：判断全量模型 / VAE / Embedding
            sample_names = [k.lower() for k in list(tensor_entries.keys())[:400]]
            vae_hits = sum(1 for k in sample_names if "conv_in" in k or "up_blocks" in k and "conv" in k or "decoder" in k)
            if module_groups["vae"] > 0 and module_groups["unet"] == 0 and tensor_count > 20:
                network_type = "VAE 模型"
                network_evidence.append("权重主要集中在 VAE 编码/解码模块，未包含 UNet 主体")
            elif tensor_count <= 8 and tensor_count > 0:
                network_type = "Embedding / 文本反演"
                network_evidence.append(f"文件仅含 {tensor_count} 个张量，符合 Textual Inversion 向量特征")
            elif tensor_count >= 100:
                network_type = "全量模型 (Checkpoint)"
                network_evidence.append(f"包含 {tensor_count} 个完整权重张量且未发现低秩适配器矩阵")
            else:
                network_type = "非典型权重结构"
                network_evidence.append("未匹配到标准 LoRA/LyCORIS 张量命名规则")

    # ---- LoRA 变体与卷积细分信息 ----
    conv_module_count = sum(1 for shp, _ in down_modules.values() if len(shp) == 4)
    is_lora_plus = False
    loraplus_ratio = None
    net_args_raw = parsed_meta.get("ss_network_args")
    net_args_obj: Any = net_args_raw
    if isinstance(net_args_raw, str) and net_args_raw.strip().startswith("{"):
        try:
            import json as _json
            net_args_obj = _json.loads(net_args_raw)
        except Exception:
            net_args_obj = None
    if isinstance(net_args_obj, dict):
        for k, v in net_args_obj.items():
            if "loraplus" in str(k).lower() and "ratio" in str(k).lower():
                is_lora_plus = True
                loraplus_ratio = v
                network_evidence.append(f"网络附加参数检测到 LoRA+ 学习率比例 {k} = {v}")

    # ---- 底模家族判定（交给 profiles.py 多证据融合识别） ----
    block_stats = _compute_block_stats(tensor_entries, cross_dims)
    if cfg_hints_model_arch := (config_hints or {}).get("model_arch"):
        block_stats["model_arch"] = str(cfg_hints_model_arch)
    base_info = identify_base_profile(
        tensor_entries,
        parsed_meta,
        online_card=online_card,
        manual_family=manual_family,
        file_path=file_path,
        block_stats=block_stats,
        config_hints=config_hints,
    )
    base_family = base_info["base_family"]
    base_arch_family = base_info["base_arch_family"]
    base_confidence = base_info["base_confidence"]
    base_evidence = list(base_info.get("base_evidence") or [])
    arch_key = base_info.get("arch_key") or ""
    top_cross_dim = cross_dims.most_common(1)[0][0] if cross_dims else None

    rank_list = sorted(rank_counter.items(), key=lambda kv: (-kv[1], kv[0]))
    primary_rank = rank_list[0][0] if rank_list else None
    rank_mixed = len(rank_list) > 1
    total_rank_modules = sum(rank_counter.values())
    rank_distribution = [
        {
            "rank": r,
            "modules": cnt,
            "ratio": round(cnt * 100.0 / total_rank_modules, 2) if total_rank_modules else 0.0,
        }
        for r, cnt in rank_list
    ]
    alpha_val = stated["stated_alpha"]
    alpha_source = "文件元数据记录" if alpha_val else None

    # 若高置信的架构与张量 UNet cross_dims 明显冲突，给出提示（不覆盖内嵌事实）
    base_consistent_note = base_info.get("base_consistent_note") or None
    if stated["stated_base"] and not manual_family:
        sb = str(stated["stated_base"]).lower()
        if base_arch_family == "SDXL" and top_cross_dim == 768 and ("sd_v1" in sb or "sd1" in sb):
            base_consistent_note = (base_consistent_note + "；" if base_consistent_note else "") + f"元数据底模字段为 {stated['stated_base']}，与张量条件嵌入的 SDXL 特征不一致"
        elif base_arch_family == "SD1" and ("sdxl" in sb or "xl_base" in sb):
            base_consistent_note = (base_consistent_note + "；" if base_consistent_note else "") + f"元数据底模字段为 {stated['stated_base']}，与张量推断的 SD 1.5 不一致"

    # LLLite 与 Anima 特调提示补充
    patch_kind = base_info.get("patch_kind") or ("Anima-LLLite" if base_info.get("display_subnote") == "LLLite" else "")
    if patch_kind == "Anima-LLLite":
        if network_type != "Anima LLLite 补丁":
            network_evidence.append("识别为 ControlNet-LLLite 模型补丁（走 ModelPatchLoader 加载，而非普通 LoRA 节点）")
        network_type = "Anima LLLite 补丁"
    arch_family = base_info.get("arch_family") or base_arch_family

    return {
        **stated,
        "base_family": base_family,
        "base_arch_family": base_arch_family,
        "arch_family": arch_family,
        "display_subnote": base_info.get("display_subnote") or "",
        "patch_kind": patch_kind,
        "block_layout": base_info.get("block_layout"),
        "base_variant": base_info.get("base_variant") or "",
        "arch_key": arch_key,
        "profile_id": base_info.get("profile_id") or "",
        "base_manual_override": bool(base_info.get("manual_override")),
        "base_confidence": base_confidence,
        "base_evidence": base_evidence,
        "base_consistent_note": base_consistent_note,
        "network_type": network_type,
        "network_evidence": network_evidence,
        "is_lora_plus": is_lora_plus,
        "loraplus_ratio": loraplus_ratio,
        "has_conv_lora": conv_module_count > 0,
        "conv_module_count": conv_module_count,
        "is_adapter": is_adapter,
        "rank": primary_rank,
        "rank_mixed": rank_mixed,
        "rank_distribution": rank_distribution,
        "rank_from_meta": stated["stated_dim"],
        "alpha": alpha_val,
        "alpha_source": alpha_source,
        "adapter_param_count": sum(
            _prod(shp) for shp, _ in list(down_modules.values()) + list(up_modules.values())
        ),
        "adapter_param_text": _human_count(
            sum(_prod(shp) for shp, _ in list(down_modules.values()) + list(up_modules.values()))
        ),
        "total_param_count": total_params,
        "total_param_text": _human_count(total_params),
        "tensor_count": tensor_count,
        "dtype_counts": dict(dtype_counts),
        "dtype_params": dict(dtype_params),
        "module_groups": module_groups,
        "cross_dims_sample": dict(cross_dims.most_common(5)),
        "block_stats_summary": {
            "dit_blocks_max": block_stats.get("dit_blocks_max", -1),
            "dit_blocks_count": block_stats.get("dit_blocks_count", 0),
            "double_blocks_max": block_stats.get("double_blocks_max", -1),
            "single_blocks_max": block_stats.get("single_blocks_max", -1),
            "hidden_width": block_stats.get("hidden_width", 0),
        },
    }


def analyze_gguf(gguf_info: dict[str, Any]) -> dict[str, Any]:
    meta = gguf_info.get("metadata", {}) or {}
    arch = str(meta.get("general.architecture", "") or "")
    name = str(meta.get("general.name", "") or "")
    desc = str(meta.get("general.description", "") or "")
    # GGUF general.architecture 常见原始 token → CivitAI 官方标签线索
    raw_hint = f"{arch} {name}"
    arch_key_map = {
        "flux": "flux.1 d", "sdxl": "sdxl 1.0", "sd1": "sd 1.5", "sd": "sd 1.5",
        "qwen-image": "qwen", "qwen_image": "qwen", "qwen2.1": "qwen 2.1",
        "krea2": "krea 2", "krea-2": "krea 2",
        "moss-image": "moss image", "moss_image": "moss image",
        "anima": "anima", "cosmos": "anima" if "anima" in name.lower() else "cosmos",
        "zimage": "zimagebase", "z_image": "zimagebase", "z-image": "zimagebase",
        "flux2": "flux.2 d" if not any(k in raw_hint.lower() for k in ("klein", "4b", "9b")) else ("flux.2 klein 4b" if "4b" in raw_hint.lower() else ("flux.2 klein 9b" if "9b" in raw_hint.lower() else "flux.2 klein 4b")),
        "flux2_klein": "flux.2 klein 4b" if "9b" not in raw_hint.lower() else "flux.2 klein 9b",
        "sd3": "sd 3",
    }
    mapped_key = arch_key_map.get(arch.lower())
    probe = mapped_key if mapped_key else (f"{arch} {name}" if any(k in (arch + name).lower() for k in ("anima", "z-image", "zimage", "klein", "qwen")) else arch)
    hit = family_from_text(probe, allow_short_qwen=True) or family_from_text(f"{arch} {name}", allow_short_qwen=True)
    if hit:
        base_family = hit["base_family"]
        arch_key = hit.get("arch_key") or hit["arch_family"]
        arch_family = hit["arch_family"]
        subnote = hit.get("subnote") or ""
    else:
        arch_map = {
            "wan": ("Wan (视频 DiT)", "Wan"), "hunyuanvideo": ("HunyuanVideo (视频 DiT)", "HunyuanVideo"),
            "lumina2": ("Lumina 2 (DiT)", "Lumina"),
        }
        mapped = arch_map.get(arch.lower())
        base_family = mapped[0] if mapped else (arch if arch else "未知架构")
        arch_key = mapped[1] if mapped else (arch or "")
        arch_family = arch_key
        subnote = ""
    evidence = []
    if arch:
        evidence.append(f"GGUF 元数据 general.architecture 明确写明 = {arch}")
    if name:
        evidence.append(f"GGUF 模型名称字段 = {name}")
    dtype_counts = gguf_info.get("dtype_counts", {}) or {}
    tc = int(gguf_info.get("tensor_count", 0) or 0)
    return {
        "base_family": base_family,
        "base_arch_family": arch_family,
        "arch_family": arch_family,
        "display_subnote": subnote,
        "patch_kind": "",
        "block_layout": None,
        "base_variant": base_family,
        "arch_key": arch_key,
        "profile_id": arch_key,
        "base_manual_override": False,
        "base_confidence": "stated" if arch else "low",
        "base_evidence": evidence,
        "stated_base": arch or None,
        "stated_sd_file": name or None,
        "stated_module": "GGUF 量化权重",
        "stated_dim": None,
        "stated_alpha": None,
        "model_title": name or None,
        "metadata_triggers": [],
        "training_comment": "",
        "network_type": "GGUF 量化模型",
        "network_evidence": ["GGUF 容器格式，量化类型分布见下"],
        "is_adapter": False,
        "rank": None,
        "rank_mixed": False,
        "rank_distribution": [],
        "rank_from_meta": None,
        "alpha": None,
        "alpha_source": None,
        "adapter_param_count": 0,
        "adapter_param_text": "0",
        "total_param_count": 0,
        "total_param_text": "见 GGUF 张量",
        "tensor_count": tc,
        "dtype_counts": dtype_counts,
        "dtype_params": {},
        "module_groups": {"unet": 0, "dit": 0, "te1": 0, "te2": 0, "vae": 0, "llm_adapter": 0, "other": 0},
        "cross_dims_sample": {},
    }


# ================= 纯 LoRA 权重统计与两版对比（只读当前 .safetensors 文件） =================

_DTYPE_BYTE_SIZE = {
    "F64": 8, "F32": 4, "F16": 2, "BF16": 2,
    "I64": 8, "I32": 4, "I16": 2, "I8": 1, "U8": 1, "BOOL": 1,
}
_WEIGHT_OVERVIEW_CACHE: OrderedDict[tuple, dict[str, Any]] = OrderedDict()
_WEIGHT_ENERGY_CACHE: OrderedDict[tuple, dict[str, Any]] = OrderedDict()
_WEIGHT_COMPARE_CACHE: OrderedDict[tuple, dict[str, Any]] = OrderedDict()
_WEIGHT_CACHE_LOCK = threading.Lock()


def _weight_cache_key(path: str) -> tuple:
    st = os.stat(path)
    return (os.path.normcase(os.path.abspath(path)), st.st_size, st.st_mtime_ns)


def _lru_put(cache: OrderedDict, key: tuple, value: dict[str, Any], max_items: int) -> None:
    with _WEIGHT_CACHE_LOCK:
        cache[key] = value
        cache.move_to_end(key)
        while len(cache) > max_items:
            cache.popitem(last=False)


def _lru_get(cache: OrderedDict, key: tuple) -> dict[str, Any] | None:
    with _WEIGHT_CACHE_LOCK:
        v = cache.get(key)
        if v is not None:
            cache.move_to_end(key)
        return v


def _read_tensor_f32(f, info: dict[str, Any], weights_offset: int):
    """从已打开的 safetensors 文件句柄按偏移局部读取单个张量为 float32 numpy 数组。"""
    import numpy as np

    offs = info.get("data_offsets") or [0, 0]
    start, end = int(offs[0]), int(offs[1])
    nbytes = max(0, end - start)
    if nbytes <= 0:
        return np.zeros((0,), dtype=np.float32)
    dtype = str(info.get("dtype") or "").upper()
    f.seek(weights_offset + start)
    buf = f.read(nbytes)
    if not buf:
        return np.zeros((0,), dtype=np.float32)
    if dtype == "F32":
        arr = np.frombuffer(buf, dtype="<f4").astype(np.float32, copy=False)
    elif dtype == "F16":
        arr = np.frombuffer(buf, dtype="<f2").astype(np.float32)
    elif dtype == "BF16":
        arr = (np.frombuffer(buf, dtype="<u2").astype(np.uint32) << 16).view(np.float32)
    elif dtype == "F64":
        arr = np.frombuffer(buf, dtype="<f8").astype(np.float32)
    elif dtype in ("I32", "I64", "I16", "U8", "I8"):
        dt_map = {"I32": "<i4", "I64": "<i8", "I16": "<i2", "U8": "u1", "I8": "i1"}
        arr = np.frombuffer(buf, dtype=dt_map[dtype]).astype(np.float32)
    else:
        return None
    return arr


def read_alpha_from_tensors(path: str, tensor_entries: dict[str, Any], weights_offset: int) -> float | int | None:
    """当内嵌未写 alpha 时，从当前 safetensors 内部的 alpha 标量张量读取真实值（只读 2~8 字节）。"""
    if not path.lower().endswith(".safetensors") or not tensor_entries:
        return None
    candidates = []
    for name, info in tensor_entries.items():
        nl = name.lower()
        if (nl == "alpha" or nl.endswith(".alpha") or nl == "lora_alpha") and _prod(info.get("shape") or []) == 1:
            prio = 0 if nl == "alpha" else 1
            candidates.append((prio, name, info))
    if not candidates:
        return None
    candidates.sort(key=lambda x: (x[0], x[1]))
    try:
        with open(path, "rb") as f:
            arr = _read_tensor_f32(f, candidates[0][2], weights_offset)
        if arr is None or arr.size == 0:
            return None
        val = float(arr[0])
        if not math.isfinite(val):
            return None
        return int(round(val)) if abs(val - round(val)) < 1e-6 else round(val, 4)
    except Exception:
        return None


def _collect_weight_module_maps(tensor_entries: dict[str, Any]) -> dict[str, Any]:
    downs: dict[str, tuple[list[int], str, str]] = {}
    ups: dict[str, tuple[list[int], str, str]] = {}
    alphas: list[str] = []
    dora_names: list[str] = []
    lokr_bases: set[str] = set()
    loha_bases: set[str] = set()
    oft_bases: set[str] = set()
    rest: list[tuple[str, list[int], str]] = []

    for name, info in tensor_entries.items():
        if not isinstance(info, dict):
            continue
        nl = name.lower()
        shape = [int(x) for x in (info.get("shape") or [])]
        dtype = str(info.get("dtype") or "unknown")

        if "dora_scale" in nl or "dora_magnitude" in nl:
            dora_names.append(name)
            continue
        down_base = _strip_down_suffix(name)
        if down_base is not None:
            downs[down_base] = (shape, dtype, name)
            continue
        up_base = _strip_up_suffix(name)
        if up_base is not None:
            ups[up_base] = (shape, dtype, name)
            continue
        # LoHa / LoKr 模块识别（与主结构分析保持一致，并兼容带 .weight 后缀写法）
        matched_lycoris = False
        for suf, bucket, target in (
            ("hada_w1_a", "hada_a", loha_bases), ("hada_w2_a", "hada_a", loha_bases),
            ("hada_w1_b", "hada_b", loha_bases), ("hada_w2_b", "hada_b", loha_bases),
            ("lokr_w1_a", "lokr_a", lokr_bases), ("lokr_w2_a", "lokr_a", lokr_bases),
            ("lokr_w1_b", "lokr_b", lokr_bases), ("lokr_w2_b", "lokr_b", lokr_bases),
            ("lokr_w1", "lokr_full", lokr_bases), ("lokr_w2", "lokr_full", lokr_bases),
        ):
            if nl.endswith(suf) or nl.endswith(suf + ".weight"):
                b = re.sub(re.escape(suf) + r"(\.weight)?$", "", nl, flags=re.IGNORECASE)
                # 保持原始大小写的模块前缀（仅去掉后缀）
                orig_b = name[: len(name) - (len(suf) + 7 if nl.endswith(suf + ".weight") else len(suf))]
                target.add(orig_b)
                rest.append((name, shape, dtype))
                matched_lycoris = True
                break
        if matched_lycoris:
            continue
        if "oft" in nl and ("lora" in nl or "oft_" in nl or nl.startswith("oft")):
            oft_bases.add(name)
            rest.append((name, shape, dtype))
            continue
        if (nl == "alpha" or nl.endswith(".alpha") or nl == "lora_alpha") and _prod(shape) == 1:
            alphas.append(name)
            continue
        rest.append((name, shape, dtype))

    return {
        "downs": downs, "ups": ups, "alphas": alphas, "dora_names": sorted(dora_names),
        "lokr_bases": lokr_bases, "loha_bases": loha_bases, "oft_bases": oft_bases, "rest": rest,
    }


def _parse_embedded_network_args(parsed_meta: dict[str, Any]) -> dict[str, Any]:
    raw = parsed_meta.get("ss_network_args")
    if raw is None:
        raw = parsed_meta.get("network_args")
    for _ in range(3):
        if isinstance(raw, str):
            s = raw.strip()
            if s.startswith("{") and s.endswith("}"):
                try:
                    import json as _json
                    raw = _json.loads(s)
                    continue
                except Exception:
                    break
            break
        break
    return raw if isinstance(raw, dict) else {}


def _module_rank_pair(d_shp: list[int], u_shp: list[int] | None) -> tuple[int | None, int | None]:
    dr = int(d_shp[0]) if len(d_shp) >= 1 and int(d_shp[0]) > 0 else None
    ur = None
    if u_shp and len(u_shp) >= 2 and int(u_shp[1]) > 0:
        # 常规 [out, rank]；若 up 第 0 维与 down 第 0 维相等且 down 第 1 维不同，兼容转置存储
        if d_shp and int(u_shp[0]) == dr and int(u_shp[1]) != dr:
            ur = int(u_shp[1])
        else:
            ur = int(u_shp[1])
    elif u_shp and len(u_shp) == 1 and int(u_shp[0]) > 0:
        ur = int(u_shp[0])
    return dr, ur


def build_weight_overview(path: str) -> dict[str, Any]:
    """纯 header 权重总览：参数量/精度占比、down/up 占比、rsLoRA 倍率、矩阵配对与游离张量（不读大矩阵字节）。"""
    if not path.lower().endswith(".safetensors"):
        return {"ok": False, "available": False, "error": "仅支持 safetensors 权重结构分析"}
    ck = _weight_cache_key(path)
    cached = _lru_get(_WEIGHT_OVERVIEW_CACHE, ck)
    if cached is not None:
        return cached

    from .safetensors_io import read_header

    h = read_header(path)
    tensor_entries = h["tensor_entries"]
    parsed_meta = h.get("parsed_metadata") or {}
    maps = _collect_weight_module_maps(tensor_entries)
    downs, ups, rest = maps["downs"], maps["ups"], maps["rest"]

    dtype_counts: Counter[str] = Counter()
    dtype_params: Counter[str] = Counter()
    dtype_bytes: Counter[str] = Counter()
    down_params = 0
    up_params = 0
    total_params = 0
    for name, info in tensor_entries.items():
        shp = info.get("shape") or []
        dt = str(info.get("dtype") or "unknown")
        n = _prod(shp)
        total_params += n
        dtype_counts[dt] += 1
        dtype_params[dt] += n
        dtype_bytes[dt] += n * _DTYPE_BYTE_SIZE.get(dt.upper(), 0)
    for b, (shp, _, _) in downs.items():
        down_params += _prod(shp)
    for b, (shp, _, _) in ups.items():
        up_params += _prod(shp)

    paired = sorted(set(downs) & set(ups))
    unpaired_down = sorted(set(downs) - set(ups))
    unpaired_up = sorted(set(ups) - set(downs))
    rank_counter: Counter[int] = Counter()
    mismatches: list[dict[str, Any]] = []
    linear_pair_count = 0
    conv4d_count = 0

    for b in paired:
        d_shp = downs[b][0]
        u_shp = ups[b][0]
        dr, ur = _module_rank_pair(d_shp, u_shp)
        if len(d_shp) >= 4 or len(u_shp) >= 4:
            conv4d_count += 1
        else:
            linear_pair_count += 1
        if dr is not None and dr > 0:
            rank_counter[dr] += 1
        if dr is not None and ur is not None and dr != ur:
            mismatches.append({
                "module": b, "down_shape": d_shp, "up_shape": u_shp,
                "down_rank": dr, "up_rank": ur,
                "reason": f"down 秩 {dr} 与 up 秩 {ur} 不一致",
            })
        elif len(d_shp) >= 2 and len(u_shp) >= 2 and dr is not None and ur is None:
            mismatches.append({
                "module": b, "down_shape": d_shp, "up_shape": u_shp,
                "down_rank": dr, "up_rank": None,
                "reason": "up 矩阵维度无法对应 down 秩",
            })

    rank_list = sorted(rank_counter.items(), key=lambda kv: (-kv[1], kv[0]))
    primary_rank = rank_list[0][0] if rank_list else None
    rank_distribution = [
        {"rank": r, "modules": c, "ratio": round(c * 100.0 / sum(rank_counter.values()), 2) if rank_counter else 0.0}
        for r, c in rank_list
    ]
    non_main_rank_count = sum(c for r, c in rank_list if r != primary_rank) if primary_rank is not None else 0

    # rsLoRA 与缩放倍率（内嵌 network_args 记录 + alpha/dim 数值）
    net_args = _parse_embedded_network_args(parsed_meta)
    rs_flag = net_args.get("use_rslora", net_args.get("rs_lora"))
    rs_enabled = None
    if isinstance(rs_flag, bool):
        rs_enabled = rs_flag
    elif isinstance(rs_flag, (int, float)):
        rs_enabled = bool(rs_flag)
    elif isinstance(rs_flag, str):
        if rs_flag.strip().lower() in ("true", "1", "yes"):
            rs_enabled = True
        elif rs_flag.strip().lower() in ("false", "0", "no"):
            rs_enabled = False

    dim_val = None
    for dk in ("ss_network_dim", "network_dim", "dim", "lora_rank"):
        v = parsed_meta.get(dk)
        try:
            if v is not None and float(v) > 0:
                dim_val = int(float(v))
                break
        except (TypeError, ValueError):
            pass
    if dim_val is None and primary_rank is not None:
        dim_val = primary_rank

    alpha_val = None
    for ak in ("ss_network_alpha", "network_alpha", "alpha", "lora_alpha"):
        v = parsed_meta.get(ak)
        try:
            if v is not None and float(v) > 0:
                alpha_val = float(v)
                break
        except (TypeError, ValueError):
            pass
    if alpha_val is None:
        a_t = read_alpha_from_tensors(path, tensor_entries, h["weights_offset"])
        if a_t is not None:
            alpha_val = float(a_t)
            alpha_source_note = "文件内 alpha 张量实测"
        else:
            alpha_source_note = "内嵌未记录 alpha"
    else:
        alpha_source_note = "内嵌 alpha 字段记录"

    standard_scale = round(alpha_val / dim_val, 6) if (alpha_val is not None and dim_val) else None
    rslora_scale = round(alpha_val / math.sqrt(dim_val), 6) if (alpha_val is not None and dim_val) else None

    # 游离张量：未配对的孤立 down/up + 非标准三件套/结构件的额外张量
    floating_items: list[dict[str, Any]] = []
    for b in unpaired_down:
        shp = downs[b][0]
        floating_items.append({
            "name": downs[b][2], "shape": shp, "dtype": downs[b][1],
            "params": _prod(shp), "kind": "未配对 down",
        })
    for b in unpaired_up:
        shp = ups[b][0]
        floating_items.append({
            "name": ups[b][2], "shape": shp, "dtype": ups[b][1],
            "params": _prod(shp), "kind": "未配对 up",
        })
    loha_low = {x.lower() for x in maps["loha_bases"]}
    lokr_low = {x.lower() for x in maps["lokr_bases"]}
    for name, shp, dt in rest:
        nl = name.lower()
        # 已在上面标记为 lycoris/oft 结构件的张量不算游离权重
        is_struct = False
        for suf in ("hada_", "lokr_", "oft"):
            if suf in nl:
                is_struct = True
                break
        if is_struct:
            continue
        if nl.endswith("bias"):
            kind = "偏置张量"
        elif nl.endswith("weight"):
            kind = "独立完整权重"
        else:
            kind = "其它游离张量"
        floating_items.append({
            "name": name, "shape": shp, "dtype": dt,
            "params": _prod(shp), "kind": kind,
        })
    floating_items.sort(key=lambda x: -x["params"])

    dora_modules_set = set()
    for dn in maps["dora_names"]:
        nl = dn.lower()
        b = re.sub(r"\.?(?:dora_scale|dora_magnitude)(?:\.weight)?$", "", dn, flags=re.IGNORECASE)
        dora_modules_set.add(b)

    flags: list[str] = []
    if linear_pair_count:
        flags.append(f"标准线性 LoRA 配对模块 {linear_pair_count} 个")
    if conv4d_count:
        flags.append(f"4D 卷积 LoRA 模块 {conv4d_count} 个")
    if maps["dora_names"]:
        flags.append(f"含 DoRA 缩放张量 {len(maps['dora_names'])} 个（涉及 {len(dora_modules_set)} 个模块）")
    if maps["lokr_bases"]:
        flags.append(f"含 LyCORIS LoKr 分解模块 {len(maps['lokr_bases'])} 个")
    if maps["loha_bases"]:
        flags.append(f"含 LyCORIS LoHa 分解模块 {len(maps['loha_bases'])} 个")
    if not flags:
        flags.append(f"张量 {len(tensor_entries)} 个")

    est_bytes_total = sum(dtype_bytes.values()) or 1
    dtype_breakdown = [
        {
            "dtype": dt, "tensors": dtype_counts[dt], "params": dtype_params[dt],
            "params_ratio": round(dtype_params[dt] * 100.0 / total_params, 2) if total_params else 0.0,
            "bytes": dtype_bytes[dt], "bytes_ratio": round(dtype_bytes[dt] * 100.0 / est_bytes_total, 2),
        }
        for dt in sorted(dtype_counts.keys(), key=lambda k: -dtype_params[k])
    ]

    result = {
        "ok": True, "available": True, "path": path, "name": os.path.basename(path),
        "header_bytes": int(h.get("header_len") or 0) + 8,
        "weights_bytes": int(h.get("weights_size") or 0),
        "file_size": int(h.get("file_size") or 0),
        "tensor_count": int(h.get("tensor_count") or len(tensor_entries)),
        "total_param_count": total_params, "total_param_text": _human_count(total_params),
        "adapter_param_count": down_params + up_params,
        "adapter_param_text": _human_count(down_params + up_params),
        "down_param_count": down_params, "up_param_count": up_params,
        "down_param_text": _human_count(down_params), "up_param_text": _human_count(up_params),
        "down_ratio": round(down_params * 100.0 / total_params, 2) if total_params else 0.0,
        "up_ratio": round(up_params * 100.0 / total_params, 2) if total_params else 0.0,
        "dtype_breakdown": dtype_breakdown,
        "rank": primary_rank, "rank_distribution": rank_distribution, "non_main_rank_count": non_main_rank_count,
        "rs_lora": {
            "embedded_enabled": rs_enabled,
            "alpha": alpha_val, "dim": dim_val, "alpha_source": alpha_source_note,
            "standard_scale": standard_scale, "rslora_scale": rslora_scale,
            "effective_scale": rslora_scale if rs_enabled else standard_scale,
            "effective_kind": "Alpha ÷ √Dim（rsLoRA）" if rs_enabled else "Alpha ÷ Dim（标准）",
        },
        "pairing": {
            "down_count": len(downs), "up_count": len(ups), "paired_count": len(paired),
            "unpaired_down_count": len(unpaired_down), "unpaired_up_count": len(unpaired_up),
            "unpaired_down": unpaired_down[:100], "unpaired_up": unpaired_up[:100],
            "mismatch_count": len(mismatches), "mismatches": mismatches[:100],
        },
        "floating": {"count": len(floating_items), "total_params": sum(x["params"] for x in floating_items), "items": floating_items[:200]},
        "structures": {
            "lora_linear_modules": linear_pair_count, "conv_4d_modules": conv4d_count,
            "dora_tensor_count": len(maps["dora_names"]), "dora_modules": len(dora_modules_set),
            "lokr_modules": len(maps["lokr_bases"]), "loha_modules": len(maps["loha_bases"]),
            "alpha_scalars": len(maps["alphas"]), "flags": flags,
        },
    }
    _lru_put(_WEIGHT_OVERVIEW_CACHE, ck, result, 64)
    return result


def _percentile_bucket_hist(vals, n_bins: int = 20) -> tuple[list[dict[str, Any]], dict[str, float]]:
    import numpy as np

    arr = np.asarray(vals, dtype=np.float64)
    arr = arr[np.isfinite(arr)]
    if arr.size == 0:
        return [], {}
    vmin, vmax = float(arr.min()), float(arr.max())
    stats = {
        "count": int(arr.size), "min": round(vmin, 6), "max": round(vmax, 6),
        "mean": round(float(arr.mean()), 6), "median": round(float(np.median(arr)), 6),
        "std": round(float(arr.std()), 6),
    }
    if abs(vmax - vmin) < 1e-12:
        return [{"lo": round(vmin, 6), "hi": round(vmax, 6), "count": int(arr.size)}], stats
    counts, edges = np.histogram(arr, bins=n_bins, range=(vmin, vmax))
    bins = [
        {"lo": round(float(edges[i]), 6), "hi": round(float(edges[i + 1]), 6), "count": int(counts[i])}
        for i in range(len(counts))
    ]
    return bins, stats


def analyze_weight_energy(path: str) -> dict[str, Any]:
    """局部读取 down 矩阵字节做 SVD 能量累积与模块 RMS Top 20，并统计 DoRA scale 分布。"""
    if not path.lower().endswith(".safetensors"):
        return {"ok": False, "available": False, "error": "仅支持 safetensors 权重能量分析"}
    ck = _weight_cache_key(path)
    cached = _lru_get(_WEIGHT_ENERGY_CACHE, ck)
    if cached is not None:
        return cached

    import numpy as np
    from .safetensors_io import read_header

    t0 = time.perf_counter()
    h = read_header(path)
    tensor_entries = h["tensor_entries"]
    weights_offset = h["weights_offset"]
    maps = _collect_weight_module_maps(tensor_entries)
    downs = maps["downs"]

    candidates = [
        (b, shp, dt, name) for b, (shp, dt, name) in sorted(downs.items(), key=lambda kv: kv[0])
        if len(shp) == 2 and shp[0] > 0 and shp[1] > 0 and str(dt).upper() in ("F32", "F16", "BF16")
    ]
    max_modules = 240
    soft_timeout_sec = 12.0

    cums: list[Any] = []
    rms_rows: list[dict[str, Any]] = []
    top1_pcts: list[float] = []
    top8_pcts: list[float] = []
    truncated = len(candidates) > max_modules
    timed_out = False

    with open(path, "rb") as f:
        for idx, (b, shp, dt, name) in enumerate(candidates[:max_modules]):
            if idx > 0 and (time.perf_counter() - t0) > soft_timeout_sec:
                timed_out = True
                break
            info = tensor_entries[name]
            arr = _read_tensor_f32(f, info, weights_offset)
            if arr is None or arr.size == 0:
                continue
            mat = arr.reshape(shp)
            frob2 = float(np.sum(mat.astype(np.float64) ** 2))
            rms = math.sqrt(float(np.mean(mat.astype(np.float64) ** 2)))
            grp_r = _group_of(b.lower())
            rms_rows.append({
                "module": b, "group": grp_r, "group_label": _WEIGHT_GROUP_LABELS.get(grp_r, grp_r),
                "rank": int(shp[0]), "shape": shp,
                "rms": round(rms, 6), "frobenius": round(math.sqrt(frob2), 4),
            })
            if frob2 <= 1e-24:
                continue
            try:
                s = np.linalg.svd(mat, compute_uv=False)
            except Exception:
                continue
            total_e = float(np.sum(s ** 2))
            if total_e <= 1e-24:
                continue
            first32 = (s[:32] ** 2) / total_e
            cum = np.cumsum(first32)
            if len(cum) < 32:
                cum = np.pad(cum, (0, 32 - len(cum)), mode="edge")
            cum = np.clip(cum, 0.0, 1.0)
            cums.append(cum)
            top1_pcts.append(float(cum[0]) * 100.0)
            top8_pcts.append(float(cum[min(7, len(cum) - 1)]) * 100.0)

    if cums:
        mean_cum = np.mean(np.stack(cums, axis=0), axis=0)
        energy_curve = [{"k": i + 1, "pct": round(float(v) * 100.0, 2)} for i, v in enumerate(mean_cum)]
        top32_pct = round(float(mean_cum[-1]) * 100.0, 2)
        top8_curve_pct = round(float(mean_cum[7]) * 100.0, 2)
        top1_avg = round(float(np.mean(top1_pcts)), 2)
    else:
        energy_curve, top32_pct, top8_curve_pct, top1_avg = [], None, None, None

    rms_rows.sort(key=lambda x: -x["rms"])
    top_rms = rms_rows[:20]

    # DoRA scale 统计与 20 桶直方图（读取当前文件内 dora_scale 张量，限量保护）
    dora_vals = []
    dora_names = maps["dora_names"][:120]
    with open(path, "rb") as f:
        for dn in dora_names:
            info = tensor_entries.get(dn)
            if not info:
                continue
            arr = _read_tensor_f32(f, info, weights_offset)
            if arr is not None and arr.size:
                if dora_vals and (len(dora_vals) + arr.size > 1_000_000):
                    break
                dora_vals.append(arr.reshape(-1))
    if dora_vals:
        dora_all = np.concatenate(dora_vals)
        dora_hist, dora_stats = _percentile_bucket_hist(dora_all, 20)
        dora_scale = {"available": True, "tensor_count": len(maps["dora_names"]), "stats": dora_stats, "bins": dora_hist}
    else:
        dora_scale = {"available": False, "tensor_count": len(maps["dora_names"]), "stats": {}, "bins": []}

    result = {
        "ok": True, "available": True, "path": path, "name": os.path.basename(path),
        "analyzed_modules": len(rms_rows), "down_modules_total": len(candidates),
        "truncated": bool(truncated or timed_out), "timed_out": timed_out,
        "energy_curve": energy_curve,
        "summary": {
            "top1_pct": top1_avg, "top8_pct": top8_curve_pct, "top32_pct": top32_pct,
            "module_rms_mean": round(float(np.mean([r["rms"] for r in rms_rows])), 6) if rms_rows else None,
        },
        "top_rms": top_rms,
        "rms_rows": rms_rows,
        "dora_scale": dora_scale,
        "elapsed_ms": round((time.perf_counter() - t0) * 1000, 1),
    }
    _lru_put(_WEIGHT_ENERGY_CACHE, ck, result, 32)
    return result


def compare_lora_weights(path_a: str, path_b: str) -> dict[str, Any]:
    """对比两个 safetensors：同名同 shape 张量的余弦相似度与相对 L2 变化，按组汇总并给变化 Top 20。"""
    if not path_a.lower().endswith(".safetensors") or not path_b.lower().endswith(".safetensors"):
        return {"ok": False, "available": False, "error": "两版权重对比仅支持 safetensors 格式"}

    ka = _weight_cache_key(path_a)
    kb = _weight_cache_key(path_b)
    ck = ka + kb
    cached = _lru_get(_WEIGHT_COMPARE_CACHE, ck)
    if cached is not None:
        return cached

    import numpy as np
    from .safetensors_io import read_header

    t0 = time.perf_counter()
    ha = read_header(path_a)
    hb = read_header(path_b)
    ta, tb = ha["tensor_entries"], hb["tensor_entries"]
    wa, wb = ha["weights_offset"], hb["weights_offset"]

    names_a, names_b = set(ta.keys()), set(tb.keys())
    only_a = sorted(names_a - names_b)
    only_b = sorted(names_b - names_a)
    common = sorted(names_a & names_b)

    shape_mismatches = []
    comparable = []
    for n in common:
        sa, sb = ta[n].get("shape") or [], tb[n].get("shape") or []
        if sa != sb:
            shape_mismatches.append({"name": n, "shape_a": sa, "shape_b": sb})
        elif sa and _prod(sa) > 0:
            comparable.append(n)

    # 优先比较 LoRA down/up 矩阵
    def _cmp_prio(n: str) -> tuple[int, str]:
        nl = n.lower()
        is_low = any(s in nl for s in ("lora_down", "lora_up", "lora_a", "lora_b", "lora.down", "lora.up"))
        return (0 if is_low else 1, n)

    comparable.sort(key=_cmp_prio)
    max_tensors = 400
    soft_timeout_sec = 20.0
    truncated = len(comparable) > max_tensors

    per_tensor: list[dict[str, Any]] = []
    group_acc: dict[str, dict[str, float]] = defaultdict(lambda: {"cos": 0.0, "rel": 0.0, "count": 0})
    identical_count = 0
    timed_out = False

    with open(path_a, "rb") as fa, open(path_b, "rb") as fb:
        for idx, n in enumerate(comparable[:max_tensors]):
            if idx > 0 and (time.perf_counter() - t0) > soft_timeout_sec:
                timed_out = True
                break
            arr_a = _read_tensor_f32(fa, ta[n], wa)
            arr_b = _read_tensor_f32(fb, tb[n], wb)
            if arr_a is None or arr_b is None or arr_a.size == 0 or arr_a.size != arr_b.size:
                continue
            sampled = False
            if arr_a.size > 2_000_000:
                stride = max(1, arr_a.size // 2_000_000)
                arr_a = arr_a[::stride]
                arr_b = arr_b[::stride]
                sampled = True
            a64 = arr_a.astype(np.float64)
            b64 = arr_b.astype(np.float64)
            na = float(np.linalg.norm(a64))
            nb = float(np.linalg.norm(b64))
            diff = float(np.linalg.norm(b64 - a64))
            if na < 1e-12 and nb < 1e-12:
                cos = 1.0
                rel = 0.0
            else:
                cos = float(np.dot(a64, b64) / (na * nb)) if (na > 1e-12 and nb > 1e-12) else 0.0
                rel = diff / (na + 1e-12)
            cos = max(-1.0, min(1.0, cos))
            if rel < 1e-6 and cos > 0.999999:
                identical_count += 1
            base = _strip_down_suffix(n) or _strip_up_suffix(n) or n
            grp = _group_of(base.lower())
            group_acc[grp]["cos"] += cos
            group_acc[grp]["rel"] += rel
            group_acc[grp]["count"] += 1
            per_tensor.append({
                "name": n, "group": grp, "group_label": _WEIGHT_GROUP_LABELS.get(grp, grp),
                "cosine": round(cos, 6), "rel_l2": round(rel, 6),
                "rms_a": round(na / math.sqrt(arr_a.size), 6),
                "rms_b": round(nb / math.sqrt(arr_b.size), 6),
                "sampled": sampled,
            })

    grp_labels = _WEIGHT_GROUP_LABELS
    group_stats = []
    for g in sorted(group_acc.keys()):
        st_g = group_acc[g]
        c = max(1, int(st_g["count"]))
        group_stats.append({
            "group": g, "label": grp_labels.get(g, g), "count": int(st_g["count"]),
            "mean_cosine": round(st_g["cos"] / c, 6), "mean_rel_l2": round(st_g["rel"] / c, 6),
        })
    total_cmp = len(per_tensor)
    mean_cos = round(sum(x["cosine"] for x in per_tensor) / total_cmp, 6) if total_cmp else None
    mean_rel = round(sum(x["rel_l2"] for x in per_tensor) / total_cmp, 6) if total_cmp else None
    top_changes = sorted(per_tensor, key=lambda x: -x["rel_l2"])[:20]

    result = {
        "ok": True, "available": True,
        "a": {"path": path_a, "name": os.path.basename(path_a), "size": ka[1]},
        "b": {"path": path_b, "name": os.path.basename(path_b), "size": kb[1]},
        "compared_count": total_cmp,
        "identical_count": identical_count,
        "changed_count": total_cmp - identical_count,
        "overall": {"mean_cosine": mean_cos, "mean_rel_l2": mean_rel},
        "group_stats": group_stats,
        "top_changes": top_changes,
        "shape_mismatch_count": len(shape_mismatches),
        "shape_mismatches": shape_mismatches[:50],
        "only_in_a_count": len(only_a), "only_in_a": only_a[:50],
        "only_in_b_count": len(only_b), "only_in_b": only_b[:50],
        "truncated": bool(truncated or timed_out), "timed_out": timed_out,
        "elapsed_ms": round((time.perf_counter() - t0) * 1000, 1),
    }
    _lru_put(_WEIGHT_COMPARE_CACHE, ck, result, 16)
    return result
