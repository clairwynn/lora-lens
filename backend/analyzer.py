"""深度反推引擎：只读张量名、shape 与 dtype（不读权重字节），推断网络结构与底模家族。

严格区分「文件元数据写明的内容」与「根据张量结构推断的估计值」，并为推断给出依据。
"""

from __future__ import annotations

import math
import os
import re
from collections import Counter, defaultdict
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
            return name[: -len(suf)]
    m = _DOWN_SUFFIX_RE.search(name)
    if m:
        return name[: m.start()]
    return None


def _strip_up_suffix(name: str) -> str | None:
    nl = name.lower()
    for suf in _UP_SUFFIXES:
        if nl.endswith(suf.lower()):
            return name[: -len(suf)]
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
            base_consistent_note = (base_consistent_note + "；" if base_consistent_note else "") + f"元数据底模字段为 {stated['stated_base']}（偏 SD1 特征），但张量条件嵌入含 SDXL 特征，建议结合在线资料核对"
        elif base_arch_family == "SD1" and ("sdxl" in sb or "xl_base" in sb):
            base_consistent_note = (base_consistent_note + "；" if base_consistent_note else "") + f"元数据底模字段为 {stated['stated_base']}，与张量推断的 SD 1.5 不同，建议留意"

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
