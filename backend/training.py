"""训练参数专页后端：严格基于当前 LoRA 内嵌元数据与权重张量结构组装训练参数与样本规模。

安全与边界原则：
- 训练页只读当前 LoRA 文件自身：内嵌元数据（含内嵌 JSON/YAML 字符串在内存 safe_load）与张量形状/数值。
- 绝不扫描、读取模型同目录的 YAML/TOML/JSON 配置文件、图片或日志文件。
- .ckpt/.pt 绝不反序列化。
"""

from __future__ import annotations

import json
import math
import os
import re
import threading
import time
from typing import Any

from .fields import FIELD_DESCRIPTIONS, FIELD_LABELS
from .profiles import ADAPTIVE_OPTIMIZER_TOKENS, REFERENCE_PROFILES, family_from_text
from .tags import parse_tag_frequency

MAX_CONFIG_BYTES = 2 * 1024 * 1024
CONFIG_EXTS = (".yaml", ".yml", ".toml", ".json")

GROUPS_ORDER = [
    ("network", "网络结构与 Rank"),
    ("optim", "学习率与优化器"),
    ("steps", "步数、批次与精度"),
    ("dataset", "分辨率、分桶与数据集"),
    ("tags", "标签与正则化策略"),
    ("noise", "噪声与损失细节"),
    ("other", "其它内嵌字段"),
]

# 标准参数定义：canon -> (组id, 中文标签, 提示, 内嵌元数据键列表, 配置文件拍平键候选列表)
CANON_SPECS: list[tuple[str, str, str, str, list[str], list[str]]] = [
    ("dim", "network", "网络维度 (Rank / Dim)", "LoRA 低秩矩阵秩大小，决定模型容量与体积", ["ss_network_dim"], ["network.rank", "network.linear", "network_rank", "rank", "r", "lora_rank", "dim", "linear"]),
    ("alpha", "network", "网络缩放系数 Alpha", "推理等效缩放约为 Alpha ÷ Dim，常与 Dim 相同或为其一半", ["ss_network_alpha"], ["network.alpha", "network.linear_alpha", "network_alpha", "alpha", "lora_alpha", "linear_alpha"]),
    ("network_module", "network", "网络模块类型", "如 networks.lora（标准 LoRA）、networks.lora_fa、LyCORIS 模块等", ["ss_network_module"], ["network.type", "network_module", "peft_type"]),
    ("network_dropout", "network", "网络 Dropout", "训练时网络层的随机失活比例", ["ss_network_dropout"], ["network.dropout", "lora_dropout"]),
    ("conv_dim", "network", "卷积层 Dim (conv_dim)", "卷积扩展层的秩（LoCon 等）", ["ss_conv_dim"], ["network.conv_dim", "conv_dim"]),
    ("conv_alpha", "network", "卷积层 Alpha (conv_alpha)", "卷积扩展层的缩放系数 Alpha", ["ss_conv_alpha"], ["network.conv_alpha", "conv_alpha"]),
    ("network_args", "network", "网络附加参数 (network_args)", "训练器的额外网络参数，含模块覆盖目标、算法变体开关等", ["ss_network_args"], ["network.args", "network_args"]),
    ("target_modules", "network", "目标训练模块", "PEFT / DiffSynth 等框架指定的 LoRA 作用模块列表", [], ["target_modules", "network.target_modules", "lora_target_modules", "lora.modules"]),
    ("scale_weight_norms", "network", "权重归一化上限", "限制网络权重的最大范数，改善训练稳定性", ["ss_scale_weight_norms"], ["scale_weight_norms"]),

    ("lr", "optim", "主学习率", "全局基准学习率；若单独设置了 UNet / 文本编码器学习率，请结合下方分项查看", ["ss_learning_rate"], ["learning_rate", "lr", "train.learning_rate", "train.lr"]),
    ("unet_lr", "optim", "UNet / 主干网络学习率", "DiT / UNet 主体层的学习率", ["ss_unet_lr"], ["unet_lr", "train.unet_lr"]),
    ("self_attn_lr", "optim", "自注意力学习率 (self_attn_lr)", "Anima / DiT 分层学习率：self_attn 模块单独学习率", ["ss_self_attn_lr"], ["self_attn_lr", "train.self_attn_lr"]),
    ("cross_attn_lr", "optim", "交叉注意力学习率 (cross_attn_lr)", "Anima / DiT 分层学习率：cross_attn 模块单独学习率", ["ss_cross_attn_lr"], ["cross_attn_lr", "train.cross_attn_lr"]),
    ("mlp_lr", "optim", "MLP 学习率 (mlp_lr)", "Anima / DiT 分层学习率：mlp.layer1/layer2 单独学习率", ["ss_mlp_lr"], ["mlp_lr", "train.mlp_lr"]),
    ("llm_adapter_lr", "optim", "LLM 适配器学习率 (llm_adapter_lr)", "LLM 条件器 / llm_adapter 模块的学习率", ["ss_llm_adapter_lr"], ["llm_adapter_lr", "train.llm_adapter_lr"]),
    ("te_lr", "optim", "文本编码器学习率", "Text Encoder 学习率；部分架构（Flux/Krea 2）只训练主干或特定文本层", ["ss_text_encoder_lr"], ["text_encoder_lr", "te_lr", "train.text_encoder_lr"]),
    ("optimizer", "optim", "优化器", "常见 AdamW8bit、Prodigy、Lion、Muon、Automagic 等", ["ss_optimizer"], ["optimizer", "optimizer_type", "train.optimizer", "optim.type", "optim.name"]),
    ("lr_scheduler", "optim", "学习率调度器", "如 cosine、cosine_with_restarts、constant 等", ["ss_lr_scheduler"], ["lr_scheduler", "lr_scheduler_type", "train.lr_scheduler", "optim.scheduler"]),
    ("lr_warmup_steps", "optim", "学习率预热步数", "训练初期逐步提升学习率的步数", ["ss_lr_warmup_steps"], ["lr_warmup_steps", "warmup_steps", "train.lr_warmup_steps"]),
    ("lr_warmup_ratio", "optim", "学习率预热比例", "预热步数占总步数的比例", ["ss_lr_warmup_ratio"], ["lr_warmup_ratio", "warmup_ratio"]),
    ("optimizer_args", "optim", "优化器附加参数", "优化器的额外参数（weight_decay、b1/b2、d_coef 等）", [], ["optimizer_args", "train.optimizer_args", "optim.args"]),
    ("loss_type", "noise", "损失函数类型", "如 l2、huber、smooth_l1 等", ["ss_loss_type"], ["loss_type", "loss.type"]),

    ("max_train_steps", "steps", "最大训练步数", "训练设定的目标总步数", ["ss_max_train_steps"], ["max_train_steps", "max_steps", "steps", "train.steps", "train.max_train_steps"]),
    ("num_epochs", "steps", "计划训练轮数 (Epoch)", "计划训练的完整数据轮数", ["ss_num_epochs"], ["num_epochs", "max_train_epochs", "epochs", "train.epochs", "train.num_epochs"]),
    ("saved_epoch", "steps", "保存时轮数", "该权重文件保存时所处的 Epoch", ["ss_epoch"], []),
    ("saved_steps", "steps", "保存时步数", "该权重文件保存时的训练步数（如以步数间隔保存）", ["ss_steps"], []),
    ("batch_size", "steps", "训练批大小 (Batch Size)", "每次参数更新读取的样本数（单卡或全局配置批次）", ["ss_train_batch_size"], ["batch_size", "train_batch_size", "train.batch_size", "batch.size"]),
    ("grad_accum", "steps", "梯度累积步数", "累积 N 次梯度后更新一次参数，等效批次 = Batch × 梯度累积", ["ss_gradient_accumulation_steps"], ["gradient_accumulation", "gradient_accumulation_steps", "train.gradient_accumulation", "batch.accum"]),
    ("mixed_precision", "steps", "混合精度模式", "如 bf16、fp16、no（纯 FP32）", ["ss_mixed_precision"], ["mixed_precision", "dtype", "train.mixed_precision", "train.dtype"]),
    ("grad_checkpoint", "steps", "梯度检查点", "以额外计算换取更低显存占用", ["ss_gradient_checkpointing"], ["gradient_checkpointing", "train.gradient_checkpointing"]),
    ("full_fp16", "steps", "全 FP16 训练", "开启后权重也使用 FP16 训练", ["ss_full_fp16"], ["full_fp16"]),
    ("seed", "steps", "随机种子", "控制数据打乱与初始化的随机种子", ["ss_seed"], ["seed", "train.seed"]),
    ("training_started_at", "steps", "训练开始时间", "训练器记录的开始时间戳", ["ss_training_started_at"], ["started_at"]),
    ("training_comment", "other", "训练备注 / 触发词记录", "训练器在训练时自动写入的备注信息（常含推荐触发词或参数摘要）", ["ss_training_comment"], ["training_comment", "train.comment"]),

    ("resolution", "dataset", "训练分辨率", "训练基准分辨率，格式常为 宽,高 或 [宽, 高]", ["ss_resolution"], ["resolution", "train.resolution"]),
    ("enable_bucket", "dataset", "启用分桶 (Bucket)", "按图片宽高比分配不同分辨率桶训练，减少裁剪变形", ["ss_enable_bucket"], ["enable_bucket", "bucket.enable"]),
    ("bucket_no_upscale", "dataset", "分桶不放大图片", "开启后只向下缩放图片，不对小图插值放大", ["ss_bucket_no_upscale"], ["bucket_no_upscale", "disable_upscale"]),
    ("max_token_length", "dataset", "最大 Token 长度", "标签分词的最大 Token 长度", ["ss_max_token_length"], ["max_token_length", "max_token_length"]),
    ("clip_skip", "dataset", "CLIP 跳过层数", "跳过文本编码器末端层数（SD1 二次元常见为 2）", ["ss_clip_skip"], ["clip_skip"]),
    ("vae_name", "dataset", "VAE 名称", "训练加载的 VAE 模型文件名", ["ss_vae_name"], ["vae", "vae_path"]),
    ("dataset_dirs", "dataset", "训练数据集目录", "训练数据集配置记录（界面仅展示文件夹名，避免泄露本地长路径）", ["ss_dataset_dirs"], ["dataset_dirs"]),
    ("bucket_info", "dataset", "分桶详情原始记录", "训练器记录的分桶详细信息", ["ss_bucket_info"], []),

    ("keep_tokens", "tags", "固定句首标签数 (keep_tokens)", "打乱标签时保留句首不被打乱的 Token 数，保护触发词位置", ["ss_keep_tokens"], ["keep_tokens", "caption.keep_tokens"]),
    ("shuffle_caption", "tags", "打乱标签顺序", "训练时随机打乱 Prompt 标签顺序（提升非固定词触发泛化）", ["ss_shuffle_caption"], ["shuffle_caption", "caption.shuffle"]),
    ("caption_dropout_rate", "tags", "整句标签丢弃率", "按概率丢弃整句 Caption，常配合 CFG Dropout 使用", ["ss_caption_dropout_rate"], ["caption_dropout_rate", "caption.dropout_rate"]),
    ("caption_tag_dropout_rate", "tags", "单标签丢弃率", "按概率随机丢弃单个标签，防止触发词与特征死绑定", ["ss_caption_tag_dropout_rate"], ["caption_tag_dropout_rate"]),
    ("caption_dropout_every_n_epochs", "tags", "每 N 轮丢弃标签", "每隔指定轮数执行一次标签丢弃", ["ss_caption_dropout_every_n_epochs"], ["caption_dropout_every_n_epochs"]),
    ("flip_aug", "tags", "水平翻转增强", "训练时对图片做随机水平翻转", ["ss_flip_aug"], ["flip_aug", "augment.flip", "datasets.flip"]),
    ("color_aug", "tags", "颜色增强", "训练时随机调整色相/亮度等颜色属性", ["ss_color_aug"], ["color_aug", "augment.color"]),
    ("random_crop", "tags", "随机裁剪", "训练时使用随机裁剪代替中心裁剪", ["ss_random_crop"], ["random_crop"]),

    ("noise_offset", "noise", "噪声偏移 (Noise Offset)", "噪声偏移量参数（影响暗部/阴影分布）", ["ss_noise_offset"], ["noise_offset", "noise.noise_offset"]),
    ("adaptive_noise_scale", "noise", "自适应噪声缩放", "按时间步自适应调整噪声偏移强度", ["ss_adaptive_noise_scale"], ["adaptive_noise_scale"]),
    ("min_snr_gamma", "noise", "最小信噪比 Gamma", "Min-SNR 损失加权系数", ["ss_min_snr_gamma"], ["min_snr_gamma", "min_snr_gamma_value"]),
    ("ip_noise_gamma", "noise", "IP 噪声 Gamma", "输入微扰噪声强度", ["ss_ip_noise_gamma"], ["ip_noise_gamma"]),
    ("debiased_estimation", "noise", "去偏估计损失", "开启去偏噪声估计损失", ["ss_debiased_estimation_loss"], ["debiased_estimation_loss"]),
    ("huber_c", "noise", "Huber 损失 C 参数", "Huber / Smooth L1 损失的阈值参数", ["ss_huber_c"], ["huber_c"]),

    ("base_model_version", "other", "基础模型版本声明", "内嵌元数据中的底模版本标识", ["ss_base_model_version"], []),
    ("sd_model_name", "other", "基础模型文件名记录", "训练时使用的底模文件名", ["ss_sd_model_name"], []),
    ("config_model_arch", "other", "模型架构标识", "内嵌字段或内嵌配置中记录的模型架构标识", ["model_arch", "arch"], ["model.arch", "model_arch", "arch", "model_type"]),
    ("config_base_model", "other", "底模路径或仓库记录", "内嵌字段或内嵌配置中记录的底模路径或仓库名（仅展示末段名称）", ["base_model", "base_model_name_or_path"], ["model.name_or_path", "base_model_name_or_path", "model.base", "pretrained_model_name_or_path", "base_model"]),
]

CANON_META_MAP: dict[str, str] = {}
CANON_INFO: dict[str, dict[str, Any]] = {}
CFG_KEY_MAP: dict[str, str] = {}

for _cid, _grp, _label, _note, _mkeys, _ckeys in CANON_SPECS:
    CANON_INFO[_cid] = {"group": _grp, "label": _label, "note": _note}
    for _mk in _mkeys:
        CANON_META_MAP[_mk] = _cid
        # 去掉 ss_ 前缀后的 Kohya TOML 配置键也自动映射到同一标准参数
        if _mk.startswith("ss_"):
            CFG_KEY_MAP.setdefault(_mk[3:].lower(), _cid)
    for _ck in _ckeys:
        CFG_KEY_MAP[_ck.lower()] = _cid

# 固定不拆散的复杂对象，保留原样展示
COMPLEX_KEEP_KEYS = {"network_args", "optimizer_args", "bucket_info", "dataset_dirs", "target_modules"}

# 组内自定义展示顺序权重
_CANON_ORDER = {spec[0]: idx for idx, spec in enumerate(CANON_SPECS)}


def _norm_path(p: str) -> str:
    return os.path.normcase(os.path.abspath(os.path.expanduser(p)))


def _safe_json_load(val: Any) -> Any:
    if isinstance(val, (dict, list)):
        return val
    if isinstance(val, str):
        s = val.strip()
        if s.startswith("{") or s.startswith("["):
            try:
                return json.loads(s)
            except Exception:
                return val
    return val


def _is_present(v: Any) -> bool:
    if v is None:
        return False
    if isinstance(v, str) and v.strip() == "":
        return False
    return True


def _fmt_num(v: float) -> str:
    if v == 0:
        return "0"
    av = abs(v)
    if 1e-6 <= av < 0.01 or av >= 1e6:
        s = f"{v:.3e}"
        mant, exp = s.split("e")
        mant = mant.rstrip("0").rstrip(".")
        sign = "+" if exp.startswith("+") else ("-" if exp.startswith("-") else "")
        exp_num = exp.lstrip("+")
        exp_num = exp_num.lstrip("-").lstrip("0") or "0"
        return f"{mant}e{sign}{exp_num}"
    if float(v).is_integer():
        return str(int(v))
    return f"{v:.6g}"


def fmt_display(v: Any) -> str:
    if v is None:
        return "未设置"
    if isinstance(v, bool):
        return "开启 (True)" if v else "关闭 (False)"
    if isinstance(v, float):
        return _fmt_num(v)
    if isinstance(v, int):
        return str(v)
    if isinstance(v, list):
        if all(not isinstance(x, (dict, list)) for x in v):
            return ", ".join(fmt_display(x) for x in v)
        return json.dumps(v, ensure_ascii=False, separators=(",", ":"))
    if isinstance(v, dict):
        return json.dumps(v, ensure_ascii=False, separators=(",", ":"))
    s = str(v)
    # Kohya 时间戳字符串等原样返回
    return s


def fmt_compare(v: Any) -> str:
    """用于跨来源一致性比较的稳定字符串。"""
    if v is None:
        return ""
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    if isinstance(v, (dict, list)):
        return json.dumps(v, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return str(v).strip()


def label_for_key(k: str) -> str:
    if k in FIELD_LABELS:
        return FIELD_LABELS[k]
    # ss_xxx_yyy 兜底可读名
    if k.startswith("ss_"):
        tail = k[3:].replace("_", " ")
        return tail
    return k


# ---------------- 旁车配置探测与安全解析 ----------------

def _list_sibling_models(folder: str) -> list[str]:
    out = []
    try:
        for fn in os.listdir(folder):
            if fn.lower().endswith((".safetensors", ".gguf")):
                out.append(fn)
    except OSError:
        pass
    return out


_DISCOVER_CFG_CACHE: dict[tuple[str, str], tuple[float, tuple[list[dict[str, Any]], str, str, str]]] = {}
_PARSE_CFG_CACHE: dict[tuple[str, int, int], tuple[dict[str, Any] | None, str]] = {}
_CFG_CACHE_LOCK = threading.RLock()


def discover_config_files(model_path: str, manual_config: str | None = None) -> tuple[list[dict[str, Any]], str, str, str]:
    """发现旁车配置文件（轻量 stat 实时发现保证新鲜；昂贵的 YAML/TOML 解析由 parse_config_file 按 mtime 缓存）。"""
    return _discover_config_files_impl(model_path, manual_config)


def _discover_config_files_impl(model_path: str, manual_config: str | None = None) -> tuple[list[dict[str, Any]], str, str, str]:
    """发现旁车配置文件并选出默认生效项。

    返回 (candidates_list, active_path, source_kind, warning_text)。
    source_kind: manual / same_stem / auto_common / none（用户手动选择但文件不存在时回退自动项并在 warning 说明）。
    """
    folder = os.path.dirname(os.path.abspath(model_path))
    base = os.path.basename(model_path)
    stem = os.path.splitext(base)[0]
    candidates: list[dict[str, Any]] = []
    seen: set[str] = set()

    def add(path: str, kind_label: str) -> None:
        key = _norm_path(path)
        if key in seen or not os.path.isfile(path):
            return
        if not path.lower().endswith(CONFIG_EXTS):
            return
        seen.add(key)
        candidates.append({"path": os.path.abspath(path), "name": os.path.basename(path), "kind_label": kind_label})

    # 1. 同名配置（最精准）
    for ext in CONFIG_EXTS:
        p = os.path.join(folder, stem + ext)
        if os.path.isfile(p):
            add(p, "同名配置")

    # 2. 通用旁车配置（PEFT adapter_config.json、目录级 config.yaml / train.toml 等）
    common_names = [
        ("adapter_config.json", "PEFT/Edit 配置"),
        ("config.yaml", "目录级 YAML 配置"),
        ("config.yml", "目录级 YAML 配置"),
        ("train.toml", "目录级 TOML 配置"),
        ("training.toml", "目录级 TOML 配置"),
        ("config.json", "目录级 JSON 配置"),
    ]
    for fn, label in common_names:
        add(os.path.join(folder, fn), label)

    active_path = ""
    source_kind = "none"
    warning = ""

    if manual_config:
        mc = os.path.abspath(os.path.expanduser(str(manual_config)))
        if os.path.isfile(mc):
            if _norm_path(mc) not in seen:
                # 手动关联了目录外的配置文件
                candidates.insert(0, {"path": mc, "name": os.path.basename(mc), "kind_label": "手动关联"})
            else:
                for c in candidates:
                    if _norm_path(c["path"]) == _norm_path(mc):
                        c["kind_label"] = "手动关联"
            active_path = mc
            source_kind = "manual"
        else:
            warning = f"之前手动关联的配置文件已不存在：{mc}（已回退自动探测，可重新关联）"

    if active_path:
        return candidates, active_path, source_kind, warning

    # 自动选择：
    # a) 有同名配置直接用第一个同名项（优先级按 CONFIG_EXTS 顺序）
    for ext in CONFIG_EXTS:
        target = _norm_path(os.path.join(folder, stem + ext))
        for c in candidates:
            if _norm_path(c["path"]) == target:
                return candidates, c["path"], "same_stem", warning

    # b) 无同名配置时：仅当同目录模型文件不多（<=5 个，通常就是单个模型的训练输出目录）才自动使用通用配置，
    #    避免把 50 个不同 LoRA 混放在同一文件夹时误把某个 config.yaml 套到所有模型上。
    sibling_count = len(_list_sibling_models(folder))
    is_adapter_stem = stem.lower() in ("adapter_model", "adapter_model_fp16", "lora", "pytorch_lora_weights")
    if candidates and (sibling_count <= 5 or is_adapter_stem):
        # 优先 adapter_config.json
        for c in candidates:
            if c["name"].lower() == "adapter_config.json":
                return candidates, c["path"], "auto_common", warning
        return candidates, candidates[0]["path"], "auto_common", warning

    if candidates and not warning:
        warning = f"同目录检测到 {len(candidates)} 个非同名配置文件（当前目录共有 {sibling_count} 个模型），为避免误配未自动套用，可点击选择关联。"
    return candidates, "", "none", warning


def parse_config_file(path: str) -> tuple[dict[str, Any] | None, str]:
    """安全解析配置文件（带按大小+mtime 的缓存，返回浅拷贝防污染）。"""
    if not path:
        return None, ""
    try:
        st = os.stat(path)
    except OSError as e:
        return None, f"无法读取配置文件属性：{e}"
    ck = (_norm_path(path), st.st_size, st.st_mtime_ns)
    with _CFG_CACHE_LOCK:
        hit = _PARSE_CFG_CACHE.get(ck)
        if hit is not None:
            data, err = hit
            return (dict(data) if isinstance(data, dict) else None), err
    data, err = _parse_config_file_impl(path)
    with _CFG_CACHE_LOCK:
        if len(_PARSE_CFG_CACHE) > 64:
            _PARSE_CFG_CACHE.clear()
        _PARSE_CFG_CACHE[ck] = (dict(data) if isinstance(data, dict) else None, err)
    return (dict(data) if isinstance(data, dict) else None), err


def _parse_config_file_impl(path: str) -> tuple[dict[str, Any] | None, str]:
    """安全解析配置文件，返回 (dict, 错误信息)。绝不读取二进制权重文件。"""
    if not path:
        return None, ""
    ext = os.path.splitext(path)[1].lower()
    if ext not in CONFIG_EXTS:
        return None, f"不支持的配置文件格式 {ext or '(无后缀)'}（仅支持 .yaml / .yml / .toml / .json，不读取 .bin）"
    try:
        size = os.path.getsize(path)
    except OSError as e:
        return None, f"无法读取配置文件属性：{e}"
    if size > MAX_CONFIG_BYTES:
        return None, f"配置文件体积 {size // 1024} KB 超过 2MB 上限，已停止读取"
    try:
        with open(path, "r", encoding="utf-8-sig") as f:
            text = f.read()
    except UnicodeDecodeError:
        try:
            with open(path, "r", encoding="gbk") as f:
                text = f.read()
        except Exception as e:
            return None, f"配置文件编码无法识别（非 UTF-8）：{e}"
    except OSError as e:
        return None, f"读取配置文件失败：{e}"

    try:
        if ext in (".yaml", ".yml"):
            import yaml
            data = yaml.safe_load(text)
        elif ext == ".toml":
            import tomllib
            data = tomllib.loads(text)
        else:
            data = json.loads(text)
    except ImportError:
        return None, "当前环境缺少 PyYAML 组件，无法解析 YAML 配置"
    except Exception as e:
        return None, f"{ext[1:].upper()} 解析失败：{str(e)[:180]}"

    if data is None:
        return {}, ""
    if not isinstance(data, dict):
        return {"value": data}, ""
    return data, ""


def flatten_config(obj: dict[str, Any]) -> dict[str, Any]:
    """拍平嵌套配置字典为点分路径。标量列表合并为值，字典列表保留在父键下做结构化摘要。"""
    flat: dict[str, Any] = {}

    def walk(node: Any, prefix: str) -> None:
        if isinstance(node, dict):
            if not node:
                if prefix:
                    flat[prefix] = {}
                return
            for k, v in node.items():
                ks = str(k).strip()
                p = f"{prefix}.{ks}" if prefix else ks
                walk(v, p)
        elif isinstance(node, list):
            if not node:
                if prefix:
                    flat[prefix] = []
            elif all(not isinstance(x, (dict, list)) for x in node):
                if prefix:
                    flat[prefix] = node
            else:
                # 字典列表保留在父键下；同时若为 AI-Toolkit 的 process 训练器配置列表，额外展开索引子键供参数匹配合并
                if prefix:
                    flat[prefix] = node
                    leaf = prefix.split(".")[-1].lower()
                    if leaf == "process":
                        for idx, item in enumerate(node[:8]):
                            if isinstance(item, dict):
                                walk(item, f"{prefix}.{idx}")
        else:
            if prefix:
                flat[prefix] = node

    walk(obj, "")
    return flat


def _candidate_keys(flat_key: str) -> list[str]:
    k = flat_key.lower().strip()
    out = [k]
    cur = k
    for _ in range(12):
        nxt = None
        for pfx in ("config.", "job.", "training_config.", "trainer."):
            if cur.startswith(pfx):
                nxt = cur[len(pfx):]
                break
        if nxt is None:
            m = re.match(r"^process\.\d+\.", cur)
            if m:
                nxt = cur[m.end():]
        if nxt is None:
            for pfx in ("train.", "training."):
                if cur.startswith(pfx):
                    nxt = cur[len(pfx):]
                    break
        if not nxt or nxt == cur:
            break
        cur = nxt
        if cur not in out:
            out.append(cur)
    return out


def match_config_canon(flat_key: str) -> str | None:
    for cand in _candidate_keys(flat_key):
        if cand in CFG_KEY_MAP:
            return CFG_KEY_MAP[cand]
    return None


def _clean_config_val_for_display(canon: str, v: Any) -> Any:
    if canon in COMPLEX_KEEP_KEYS and canon not in ("network_args",):
        return v
    if canon == "network_args":
        return _safe_json_load(v)
    if canon in ("optimizer", "lr_scheduler", "config_model_arch") and isinstance(v, dict):
        # AI-Toolkit 等有时把 optimizer 写成 {name: 'adamw8bit', ...}
        for k in ("name", "type", "optimizer"):
            if k in v and isinstance(v[k], (str, int)):
                return v[k]
    if canon == "config_base_model" and isinstance(v, str):
        # 隐私保护：不展示长本地路径，只显示末段仓库名/文件名
        parts = re.split(r"[\\/]+", v.rstrip("\\/"))
        tail = parts[-1] if parts else v
        if len(parts) >= 2 and parts[-2] and ("huggingface" not in v.lower() or "/" in v) and not v.startswith("http"):
            # HF 格式 org/repo 保留两段，本地路径只保留文件名
            if re.match(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", v):
                return v
        return tail
    if canon == "config_model_arch" and isinstance(v, list):
        return ", ".join(str(x) for x in v)
    return v


# ---------------- 给 inspect_file 提供轻量配置线索（结构识别与概览增强） ----------------

def get_config_hints(model_path: str) -> dict[str, Any]:
    try:
        from .annotations import get_annotation
        ann = get_annotation(model_path)
        manual_cfg = ann.get("config_file") or ""
    except Exception:
        manual_cfg = ""
    cands, active, kind, warn = discover_config_files(model_path, "" if manual_cfg == "none" else manual_cfg)
    if manual_cfg == "none":
        return {"config_path": "", "config_source_kind": "disabled"}
    hints: dict[str, Any] = {"config_path": active, "config_source_kind": kind}
    if not active:
        return hints
    cfg, err = parse_config_file(active)
    if not cfg or err:
        return hints
    flat = flatten_config(cfg)
    for fk, fv in flat.items():
        canon = match_config_canon(fk)
        if canon == "config_model_arch" and fv is not None and not hints.get("model_arch"):
            hints["model_arch"] = str(fv)
        elif canon in ("config_base_model", "resolution") and not hints.get("base_model"):
            if canon == "config_base_model":
                hints["base_model"] = str(_clean_config_val_for_display(canon, fv))
        if canon == "dim" and "dim" not in hints and isinstance(fv, (int, float)):
            hints["dim"] = int(fv) if float(fv).is_integer() else fv
        if canon == "alpha" and "alpha" not in hints and isinstance(fv, (int, float)):
            hints["alpha"] = int(fv) if float(fv).is_integer() else fv

    # PEFT / DiffSynth 顶层没有 model.arch 时，若发现目标模块带典型 Krea 2 / MOSS 标识也如实记录
    tm = None
    for fk, fv in flat.items():
        if match_config_canon(fk) == "target_modules" and fv:
            tm = fv if isinstance(fv, list) else [str(x) for x in re.split(r"[,，\s]+", str(fv)) if x]
            break
    if tm:
        tset = " ".join(str(x).lower() for x in tm)
        if "txtmlp" in tset or "tmlp" in tset or "tproj" in tset:
            hints.setdefault("arch_module_hint", "krea2")
        elif "ffn_up_gate" in tset:
            hints.setdefault("arch_module_hint", "moss")
        hints["target_modules"] = tm
    return hints


# ---------------- 训练参数主组装函数 ----------------

def _parse_number(v: Any) -> float | None:
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip().replace(",", "")
    if not s:
        return None
    try:
        return float(s)
    except ValueError:
        return None


def _is_meta_val_str_true(v: Any) -> bool:
    if isinstance(v, bool):
        return v
    if isinstance(v, (int, float)):
        return bool(v)
    return str(v).strip().lower() in ("true", "1", "yes")


def _infer_group_for_unknown_key(key: str, is_meta: bool) -> str:
    kl = key.lower()
    if is_meta and kl.startswith("ss_bucket"):
        return "dataset"
    if kl.startswith("ss_lr") or "scheduler" in kl or "optimizer" in kl or "warmup" in kl or "lr_" in kl:
        return "optim"
    if any(w in kl for w in ("noise", "snr", "huber", "loss", "sigma", "timestep", "shift")):
        return "noise"
    if any(w in kl for w in ("caption", "tag", "shuffle", "keep_tokens", "dropout_every")) and "network" not in kl:
        return "tags"
    if any(w in kl for w in ("resolution", "bucket", "token_length", "clip_skip", "vae", "dataset", "aspect")):
        return "dataset"
    if any(w in kl for w in ("epoch", "steps", "batch", "fp16", "bf16", "precision", "checkpoint", "seed")):
        return "steps"
    if any(w in kl for w in ("network", "dim", "alpha", "rank", "lora", "conv", "lycoris", "dora")) and not kl.startswith("modelspec"):
        return "network"
    return "other"


# 非 ss_ 内嵌元数据/内嵌配置同义键映射（MOSS、Krea 2、PEFT、AI-Toolkit 内存配置串等）
EXTRA_EMBEDDED_ALIASES: dict[str, str] = {
    "dim": "dim", "rank": "dim", "network_dim": "dim", "network_rank": "dim", "lora_rank": "dim", "r": "dim", "linear": "dim",
    "alpha": "alpha", "lora_alpha": "alpha", "network_alpha": "alpha", "linear_alpha": "alpha",
    "network_module": "network_module", "network_type": "network_module",
    "network_dropout": "network_dropout", "lora_dropout": "network_dropout", "dropout": "network_dropout",
    "conv_dim": "conv_dim", "conv_alpha": "conv_alpha", "network_args": "network_args",
    "target_modules": "target_modules", "lora_target_modules": "target_modules", "scale_weight_norms": "scale_weight_norms",
    "learning_rate": "lr", "lr": "lr", "unet_lr": "unet_lr", "self_attn_lr": "self_attn_lr", "cross_attn_lr": "cross_attn_lr",
    "mlp_lr": "mlp_lr", "llm_adapter_lr": "llm_adapter_lr", "text_encoder_lr": "te_lr", "te_lr": "te_lr",
    "text_encoder_learning_rate": "te_lr",
    "optimizer": "optimizer", "optimizer_type": "optimizer", "optim_type": "optimizer",
    "lr_scheduler": "lr_scheduler", "lr_scheduler_type": "lr_scheduler", "scheduler": "lr_scheduler",
    "lr_warmup_steps": "lr_warmup_steps", "warmup_steps": "lr_warmup_steps",
    "lr_warmup_ratio": "lr_warmup_ratio", "warmup_ratio": "lr_warmup_ratio",
    "optimizer_args": "optimizer_args",
    "max_train_steps": "max_train_steps", "max_steps": "max_train_steps", "steps": "max_train_steps",
    "num_epochs": "num_epochs", "max_train_epochs": "num_epochs", "epochs": "num_epochs", "num_train_epochs": "num_epochs",
    "epoch": "saved_epoch",
    "batch_size": "batch_size", "train_batch_size": "batch_size", "batch_size_per_device": "batch_size",
    "per_device_train_batch_size": "batch_size",
    "gradient_accumulation_steps": "grad_accum", "gradient_accumulation": "grad_accum", "grad_accum_steps": "grad_accum",
    "mixed_precision": "mixed_precision", "precision": "mixed_precision",
    "gradient_checkpointing": "grad_checkpoint", "full_fp16": "full_fp16", "seed": "seed",
    "resolution": "resolution", "train_resolution": "resolution", "enable_bucket": "enable_bucket",
    "bucket_no_upscale": "bucket_no_upscale", "max_token_length": "max_token_length", "clip_skip": "clip_skip",
    "vae": "vae_name", "vae_path": "vae_name", "dataset_dirs": "dataset_dirs",
    "keep_tokens": "keep_tokens", "shuffle_caption": "shuffle_caption", "caption_dropout_rate": "caption_dropout_rate",
    "caption_tag_dropout_rate": "caption_tag_dropout_rate", "caption_dropout_every_n_epochs": "caption_dropout_every_n_epochs",
    "flip_aug": "flip_aug", "color_aug": "color_aug", "random_crop": "random_crop",
    "noise_offset": "noise_offset", "adaptive_noise_scale": "adaptive_noise_scale", "min_snr_gamma": "min_snr_gamma",
    "ip_noise_gamma": "ip_noise_gamma", "debiased_estimation_loss": "debiased_estimation", "huber_c": "huber_c",
    "base_model_version": "base_model_version", "sd_model_name": "sd_model_name",
    "model_name_or_path": "config_base_model", "pretrained_model_name_or_path": "config_base_model",
    "model_type": "config_model_arch", "architecture": "config_model_arch",
}

EMBEDDED_CANON_MAP: dict[str, str] = {}
for _cid, _grp, _label, _note, _mkeys, _ckeys in CANON_SPECS:
    for _ck in _ckeys:
        if "." not in _ck:
            EMBEDDED_CANON_MAP[_ck.lower()] = _cid
EMBEDDED_CANON_MAP.update(EXTRA_EMBEDDED_ALIASES)
EMBEDDED_CANON_MAP.update(CANON_META_MAP)

_EMBED_SKIP_KEYS = {
    "ss_network_args", "network_args", "ss_dataset_dirs", "dataset_dirs", "ss_datasets",
    "ss_bucket_info", "bucket_info", "ss_tag_frequency", "ss_training_comment",
}

_EXTRA_EMBED_PREFIXES = (
    "model.", "optimizer.", "optim.", "network.", "dataset.", "data.",
    "train.", "training.", "job.", "config.", "trainer.",
)


def _embedded_candidate_keys(flat_key: str) -> list[str]:
    cands = list(_candidate_keys(flat_key))
    cur_list = list(cands)
    for base in cur_list:
        cur = base
        for _ in range(10):
            nxt = None
            for pfx in _EXTRA_EMBED_PREFIXES:
                if cur.startswith(pfx):
                    nxt = cur[len(pfx):]
                    break
            if nxt is None:
                m = re.match(r"^(?:datasets|process)\.\d+\.", cur)
                if m:
                    nxt = cur[m.end():]
            if not nxt or nxt == cur or nxt in cands:
                break
            cands.append(nxt)
            cur = nxt
    return cands


def _match_embedded_canon(flat_key: str) -> str | None:
    for cand in _embedded_candidate_keys(flat_key):
        if cand in EMBEDDED_CANON_MAP:
            return EMBEDDED_CANON_MAP[cand]
    return None


def _try_load_yaml_text(s: str) -> Any:
    try:
        import yaml  # type: ignore
    except Exception:
        return None
    try:
        obj = yaml.safe_load(s)
        return obj if isinstance(obj, dict) else None
    except Exception:
        return None


def _unwrap_json_string(v: Any) -> Any:
    cur = v
    for _ in range(3):
        if isinstance(cur, str):
            nxt = _safe_json_load(cur)
            if nxt is cur:
                break
            cur = nxt
        else:
            break
    return cur


def _extract_embedded_config_leaves(parsed_meta: dict[str, Any]) -> list[tuple[str, str, Any, str]]:
    """从 LoRA 内嵌字段中的 dict 或 JSON/YAML 字符串（仅内存解析）提取可识别的标准训练参数叶子。"""
    out: list[tuple[str, str, Any, str]] = []
    seen_triplets: set[tuple[str, str]] = set()
    for k, raw_v in (parsed_meta or {}).items():
        kl = str(k).lower()
        if kl in _EMBED_SKIP_KEYS or kl.startswith("modelspec"):
            continue
        if kl.startswith(("ss_", "ssh")) and not isinstance(raw_v, dict):
            # ss_ 标量键本身已单独成行；ss_ JSON 对象（如特殊工具自定义配置）若是 dict 仍允许展开
            if not isinstance(raw_v, (dict, list)) and not (isinstance(raw_v, str) and raw_v.strip().startswith(("{", "["))):
                continue
        v = _unwrap_json_string(raw_v)
        obj: Any = None
        if isinstance(v, dict):
            obj = v
        elif isinstance(v, list) and v and all(isinstance(x, dict) for x in v):
            obj = {"process": v[:4]} if any(isinstance(x, dict) and ("process" not in x) for x in v) else v
        elif isinstance(raw_v, str) and 8 <= len(raw_v) <= 200000 and ":" in raw_v:
            if any(w in kl for w in ("config", "param", "args", "setting", "hparam", "hyperparam", "yaml", "train")):
                if not any(w in kl for w in ("comment", "name", "dir", "tag", "trigger")):
                    obj = _try_load_yaml_text(raw_v)
        if not isinstance(obj, dict) or not obj:
            continue
        flat = flatten_config(obj)
        matched_here = 0
        for fk, fv in flat.items():
            canon = _match_embedded_canon(fk)
            if not canon or fv is None or fv == "":
                continue
            # datasets.0.resolution 等子集列表内的局部参数不要污染全局同名参数行
            if re.search(r"(?:^|\.)(?:datasets|subsets)\.\d+\.", fk.lower()):
                continue
            dedup = (origin_norm := k.lower(), f"{canon}::{fk.lower()}")
            if dedup in seen_triplets:
                continue
            seen_triplets.add(dedup)
            out.append((k, fk, fv, canon))
            matched_here += 1
    return out


def _build_rows(
    parsed_meta: dict[str, Any],
    config_flat: dict[str, Any],
    analysis: dict[str, Any],
) -> list[dict[str, Any]]:
    """合并内嵌元数据、配置文件与结构推断，产出按分组排好的行。"""
    # canon_key 或原始 key -> 条目容器
    entries: dict[str, dict[str, Any]] = {}

    # 1. 收集内嵌元数据（排除不参与训练参数的普通身份字段）
    skip_meta_prefixes = ("sshs_",)
    skip_meta_exact = {"modelspec.triggers", "modelspec.trigger_phrase"}  # 触发词在概览与对比页专门展示
    for k, v in parsed_meta.items():
        if not _is_present(v):
            continue
        kl = k.lower()
        if any(kl.startswith(p) for p in skip_meta_prefixes) or kl in skip_meta_exact:
            continue
        canon = CANON_META_MAP.get(k) or EMBEDDED_CANON_MAP.get(kl)
        entry_key = f"canon::{canon}" if canon else f"meta::{k}"
        if entry_key not in entries:
            cid = canon or k
            grp = CANON_INFO[canon]["group"] if canon else _infer_group_for_unknown_key(k, True)
            label = CANON_INFO[canon]["label"] if canon else label_for_key(k)
            note = CANON_INFO[canon]["note"] if canon else FIELD_DESCRIPTIONS.get(k, "")
            entries[entry_key] = {
                "key": k,
                "canonical": cid,
                "group": grp,
                "label": label,
                "hint": note,
                "_meta": v,
                "_cfg": None,
                "_infer": None,
                "source_keys": [k],
            }
        else:
            e = entries[entry_key]
            if k not in e["source_keys"]:
                e["source_keys"].append(k)
            # 若同一 canon 有多个内嵌键，主值用第一个，不同则在附加说明列出
            if canon and e.get("_meta") is not None and fmt_compare(v) != fmt_compare(e["_meta"]):
                extra = f"另一内嵌字段 {k} 记录为 {fmt_display(v)}"
                e["_meta_note"] = (e.get("_meta_note") + "；" if e.get("_meta_note") else "") + extra

    # 1.5 内嵌 JSON/YAML 配置包叶子匹配（仅内存解析内嵌字段本身，绝不读取外部配置文件）
    for origin_k, fk, fv, canon in _extract_embedded_config_leaves(parsed_meta):
        entry_key = f"canon::{canon}"
        val = _clean_config_val_for_display(canon, fv)
        if entry_key not in entries:
            cinfo = CANON_INFO[canon]
            first_mk = next((s[4][0] for s in CANON_SPECS if s[0] == canon and s[4]), k)
            entries[entry_key] = {
                "key": first_mk,
                "config_key": fk,
                "canonical": canon,
                "group": cinfo["group"],
                "label": cinfo["label"],
                "hint": cinfo["note"],
                "_meta": None,
                "_cfg": val,
                "_infer": None,
                "_from_embedded_cfg": True,
                "source_keys": [],
                "config_keys": [fk],
            }
        else:
            e = entries[entry_key]
            if e.get("_meta") is not None:
                if fmt_compare(_safe_json_load(e["_meta"]) if isinstance(e["_meta"], str) else e["_meta"]) != fmt_compare(val):
                    extra = f"内嵌配置项 {fk} 另记为 {fmt_display(val)}"
                    e["_meta_note"] = (e.get("_meta_note") + "；" if e.get("_meta_note") else "") + extra
            elif e.get("_cfg") is None:
                e["_cfg"] = val
                e["_from_embedded_cfg"] = True
                e["config_key"] = fk
                if fk not in e.setdefault("config_keys", []):
                    e["config_keys"].append(fk)
            elif e.get("_from_embedded_cfg") and fmt_compare(e["_cfg"]) != fmt_compare(val):
                extra = f"内嵌配置项 {fk} 另记为 {fmt_display(val)}"
                e["_cfg_note"] = (e.get("_cfg_note") + "；" if e.get("_cfg_note") else "") + extra

    # 2. 收集配置文件拍平字段
    for fk, fv in config_flat.items():
        canon = match_config_canon(fk)
        # datasets 字典列表整体作为数据集组摘要展示
        is_datasets_list = fk.lower().endswith("datasets") or fk.lower() == "datasets" or re.search(r"(?:^|[._])datasets(?:\[0\])?$", fk.lower())
        if canon:
            entry_key = f"canon::{canon}"
            val = _clean_config_val_for_display(canon, fv)
        else:
            # 跳过纯内部配置簿记键（如 output_dir、logging_dir、sample_every 等在 other 保留即可，不跳过——计划要求零遗漏！）
            # 但 dataset 列表内部子键已在 flatten 里聚合成列表，此处不会重复出现
            entry_key = f"cfg::{fk}"
            val = fv
        if entry_key not in entries:
            cid = canon or fk
            grp = CANON_INFO[canon]["group"] if canon else "other"
            label = CANON_INFO[canon]["label"] if canon else fk
            note = CANON_INFO[canon]["note"] if canon else "来自旁车配置文件的字段"
            entries[entry_key] = {
                "key": CANON_SPECS[[s[0] for s in CANON_SPECS].index(canon)][4][0] if canon and CANON_SPECS[[s[0] for s in CANON_SPECS].index(canon)][4] else (cid if canon else fk),
                "config_key": fk,
                "canonical": cid,
                "group": grp,
                "label": label,
                "hint": note,
                "_meta": None,
                "_cfg": val,
                "_infer": None,
                "source_keys": [],
            }
        else:
            e = entries[entry_key]
            if not is_datasets_list:
                if e.get("_cfg") is None:
                    e["_cfg"] = val
                elif fmt_compare(e["_cfg"]) != fmt_compare(val):
                    # 配置文件里多个不同子集/段落映射到同一标准参数：主值保留首个，补充说明列出其余值
                    extra = f"配置项 {fk} 另记为 {fmt_display(val)}"
                    e["_cfg_note"] = (e.get("_cfg_note") + "；" if e.get("_cfg_note") else "") + extra
            if fk not in e.setdefault("config_keys", []):
                e["config_keys"].append(fk)

    # 3. 结构实测补位与推断项（独立字段，绝不与文件内嵌事实混写）
    infer_items = []
    rank = analysis.get("rank")
    dim_entry = entries.get("canon::dim")
    dim_has_val = bool(dim_entry and (dim_entry.get("_meta") is not None or dim_entry.get("_cfg") is not None))
    if rank is not None and not dim_has_val:
        # 内嵌未记录 Rank 时，直接把权重张量实测 Rank 填进标准 Rank 行（标明张量实测来源）
        if dim_entry is None:
            cinfo = CANON_INFO["dim"]
            entries["canon::dim"] = {
                "key": "ss_network_dim",
                "canonical": "dim",
                "group": cinfo["group"],
                "label": cinfo["label"],
                "hint": cinfo["note"],
                "_meta": None, "_cfg": None, "_infer": None,
                "source_keys": [],
            }
            dim_entry = entries["canon::dim"]
        rank_txt = f"{rank}" + ("（多档混合主秩）" if analysis.get("rank_mixed") else "（权重矩阵形状实测）")
        dim_entry["_infer"] = rank
        dim_entry["infer_text"] = f"{rank}"
        dim_entry["_infer_label"] = "张量实测"
        dim_entry["_infer_note"] = rank_txt
    elif rank is not None:
        infer_items.append(("inferred_rank", "network", "结构实测 Rank", f"{rank}" + ("（多档混合）" if analysis.get("rank_mixed") else "（由权重矩阵形状直接测得）")))

    alpha_val = analysis.get("alpha")
    alpha_entry = entries.get("canon::alpha")
    alpha_has_val = bool(alpha_entry and (alpha_entry.get("_meta") is not None or alpha_entry.get("_cfg") is not None))
    if alpha_val is not None and not alpha_has_val:
        if alpha_entry is None:
            cinfo = CANON_INFO["alpha"]
            entries["canon::alpha"] = {
                "key": "ss_network_alpha",
                "canonical": "alpha",
                "group": cinfo["group"],
                "label": cinfo["label"],
                "hint": cinfo["note"],
                "_meta": None, "_cfg": None, "_infer": None,
                "source_keys": [],
            }
            alpha_entry = entries["canon::alpha"]
        alpha_entry["_infer"] = alpha_val
        alpha_entry["infer_text"] = fmt_display(alpha_val)
        alpha_entry["_infer_label"] = "张量实测"
        alpha_entry["_infer_note"] = analysis.get("alpha_source") or "文件内 alpha 张量实测"
    net_type = analysis.get("network_type")
    if net_type:
        extra_net = f" · 实测 Rank 为 {rank}" if rank else ""
        infer_items.append(("inferred_network_type", "network", "网络算法结构判定", f"{net_type}{extra_net}"))
    lora_plus = analysis.get("is_lora_plus")
    if lora_plus:
        r = analysis.get("loraplus_ratio")
        infer_items.append(("inferred_loraplus", "optim", "LoRA+ 非对称学习率", f"启用（B 侧学习率倍率 = {r}）" if r is not None else "启用"))

    for ik, grp, label, txt in infer_items:
        entries[f"infer::{ik}"] = {
            "key": ik,
            "canonical": ik,
            "group": grp,
            "label": label,
            "hint": "由本地权重张量结构或网络参数解析得出",
            "_meta": None,
            "_cfg": None,
            "_infer": txt,
            "source_keys": [],
            "infer_text": txt,
        }

    # 4. 合并输出
    grouped: dict[str, list[dict[str, Any]]] = {gid: [] for gid, _ in GROUPS_ORDER}

    for entry_key, e in entries.items():
        has_m = e["_meta"] is not None
        has_c = e["_cfg"] is not None
        has_i = e["_infer"] is not None

        source = ""
        source_label = ""
        val = None
        conflict_text = ""
        has_conflict = False

        if has_m:
            val = e["_meta"]
            if has_c:
                mc = fmt_compare(_safe_json_load(val)) if isinstance(val, str) and val.strip().startswith(("{", "[")) else fmt_compare(val)
                cval = _clean_config_val_for_display(e["canonical"], e["_cfg"])
                cc = fmt_compare(_safe_json_load(cval)) if isinstance(cval, str) and cval.strip().startswith(("{", "[")) else fmt_compare(cval)
                if mc == cc:
                    source = "both"
                    source_label = "内嵌+配置"
                else:
                    source = "meta"
                    source_label = "内嵌元数据"
                    has_conflict = True
                    conflict_text = f"配置文件记录为 {fmt_display(e['_cfg']) if not isinstance(e['_cfg'], (dict, list)) else (json.dumps(e['_cfg'], ensure_ascii=False)[:80] + ('…' if len(fmt_display(e['_cfg'])) > 80 else ''))}（可能为续训配置或后续修改）"
            else:
                source = "meta"
                source_label = "内嵌元数据"
        elif has_c:
            val = e["_cfg"]
            if e.get("_from_embedded_cfg"):
                source = "meta"
                source_label = "内嵌配置"
            else:
                source = "config"
                source_label = "配置文件"
        elif has_i:
            val = e["infer_text"]
            source = "infer"
            source_label = e.get("_infer_label") or "结构推断"
        else:
            continue

        # 复杂结构拆成小表（kv），文本用简洁摘要
        kv_table = None
        display_val = val
        if isinstance(val, str) and val.strip().startswith(("{", "[")):
            parsed_v = _safe_json_load(val)
            if isinstance(parsed_v, (dict, list)):
                display_val = parsed_v
                val = parsed_v
        if isinstance(val, dict):
            items_kv = list(val.items())[:80]
            kv_table = [{"k": str(k), "v": fmt_display(v)} for k, v in items_kv]
            vtext = f"共 {len(val)} 项子参数（点击展开查看）"
            value_text = vtext
        elif isinstance(val, list):
            if all(isinstance(x, dict) for x in val) and val:
                # datasets 列表逐子集展开小表
                kv_table = []
                for idx, item in enumerate(val[:30]):
                    sub = ", ".join(f"{k}={fmt_display(v)}" for k, v in list(item.items())[:8]) if isinstance(item, dict) else str(item)
                    kv_table.append({"k": f"子集 {idx + 1}", "v": sub})
                value_text = f"共 {len(val)} 个数据子集配置（点击展开查看）"
            else:
                value_text = fmt_display(val)
        else:
            value_text = fmt_display(val)

        # 隐私保护：路径类字段只显示文件夹名/文件名（全名可悬停查看仅限非隐私字段，此处统一不暴露完整目录树）
        full_value_text = value_text
        if isinstance(val, str) and ("dataset_dir" in e["key"].lower() or "base_model" in e["canonical"].lower() or e["key"].lower() == "ss_vae_name"):
            parts = re.split(r"[\\/]+", val.replace("\\", "/").rstrip("/"))
            if len(parts) > 1 and parts[-1]:
                # 本地绝对路径（盘符或含多层目录）只留末段
                if re.match(r"^[a-zA-Z]:", val) or val.startswith("\\\\") or (val.startswith("/") and "/" in val[1:]):
                    value_text = parts[-1] + "（仅显示末级名称）"

        order_w = _CANON_ORDER.get(e["canonical"], 1000)
        row = {
            "key": e["key"],
            "canonical": e["canonical"],
            "label": e["label"],
            "hint": e["hint"],
            "value_text": value_text,
            "compare_text": fmt_compare(val) if not isinstance(val, (dict, list)) else json.dumps(val, ensure_ascii=False, sort_keys=True),
            "full_value_text": full_value_text if len(full_value_text) < 2000 else full_value_text[:2000] + "…",
            "raw": val if isinstance(val, (int, float, str, bool)) else None,
            "kv": kv_table,
            "source": source,
            "source_label": source_label,
            "has_conflict": has_conflict,
            "conflict_text": conflict_text,
            "extra_note": "；".join(x for x in (e.get("_meta_note"), e.get("_cfg_note"), e.get("_infer_note")) if x),
            "source_field_key": (e["source_keys"][0] if e["source_keys"] else (e.get("config_key") or "")),
        }
        grouped[e["group"]].append((order_w, row))

    out_groups = []
    for gid, title in GROUPS_ORDER:
        rows = [r for _, r in sorted(grouped[gid], key=lambda item: (item[0], item[1]["label"]))]
        out_groups.append({"id": gid, "title": title, "count": len(rows), "rows": rows})
    return out_groups


# ---------------- 自动体检与参考区间 ----------------

def _get_row_val(rows_flat: list[dict[str, Any]], canon: str) -> tuple[Any, str]:
    for r in rows_flat:
        if r["canonical"] == canon and r["source"] in ("meta", "both", "config"):
            return r.get("raw"), r["source"]
    return None, ""


def _get_row_any(rows_flat: list[dict[str, Any]], canon: str) -> Any:
    for r in rows_flat:
        if r["canonical"] == canon:
            if r.get("raw") is not None:
                return r["raw"]
            # infer 类型从 compare_text / value_text 取数字
            if r["source"] == "infer" and canon == "inferred_rank":
                return r.get("compare_text")
    return None


def build_checkup(
    arch_key: str,
    category: str,
    groups: list[dict[str, Any]],
    analysis: dict[str, Any],
) -> dict[str, Any]:
    rows_flat = [r for g in groups for r in g["rows"]]
    ref = REFERENCE_PROFILES.get(arch_key)

    # 提取参数值与来源
    dim_raw = _get_row_any(rows_flat, "dim")
    dim_val = _parse_number(dim_raw)
    dim_src = "内嵌/配置" if dim_val is not None else ""
    rank_infer = _parse_number(_get_row_any(rows_flat, "inferred_rank"))
    if dim_val is None and rank_infer is not None:
        dim_val = rank_infer
        dim_src = "结构实测"

    alpha_val = _parse_number(_get_row_any(rows_flat, "alpha"))
    lr_val = _parse_number(_get_row_any(rows_flat, "lr"))
    lr_key_used = "主学习率"
    if lr_val is None:
        lr_val = _parse_number(_get_row_any(rows_flat, "unet_lr"))
        lr_key_used = "UNet 学习率"

    opt_raw = _get_row_any(rows_flat, "optimizer")
    opt_str = str(opt_raw or "").lower()

    is_adaptive = any(tok in opt_str for tok in ADAPTIVE_OPTIMIZER_TOKENS)
    is_muon = "muon" in opt_str

    steps_val = _parse_number(_get_row_any(rows_flat, "max_train_steps"))
    steps_estimated = False
    epochs_val = _parse_number(_get_row_any(rows_flat, "num_epochs"))
    batch_val = _parse_number(_get_row_any(rows_flat, "batch_size"))
    accum_val = _parse_number(_get_row_any(rows_flat, "grad_accum"))

    is_distill = category == "加速/蒸馏" or any(w in opt_str for w in ("distill", "dmd", "lcm", "lightning"))
    if is_distill:
        # 名称中含蒸馏关键词的架构也识别
        bf = str(analysis.get("base_family") or "").lower()
        if "turbo" in bf and arch_key == "Krea 2":
            is_distill = True

    metrics: list[dict[str, Any]] = []

    # 1. Alpha / Dim 等效缩放
    if alpha_val is not None and dim_val is not None and dim_val > 0:
        ratio = alpha_val / dim_val
        r_txt = f"{ratio:.2f}"
        if 0.4 <= ratio <= 1.25:
            metrics.append({
                "key": "alpha_ratio", "label": "Alpha ÷ Dim 缩放比",
                "value_text": f"{r_txt}（Alpha {fmt_display(alpha_val)} / Dim {fmt_display(dim_val)}）",
                "badge_text": "常见区间", "tone": "green",
                "note": "LoRA 常见配置为 Alpha ≈ 0.5~1.0 × Dim，推理缩放适中。",
            })
        elif ratio < 0.4:
            metrics.append({
                "key": "alpha_ratio", "label": "Alpha ÷ Dim 缩放比",
                "value_text": f"{r_txt}（Alpha {fmt_display(alpha_val)} / Dim {fmt_display(dim_val)}）",
                "badge_text": "缩放偏低 · 参考", "tone": "orange",
                "note": "等效缩放低于常见 0.5~1.0 范围；不代表训练有错，可能作者采用了较低缩放配合更大学习率。",
            })
        else:
            metrics.append({
                "key": "alpha_ratio", "label": "Alpha ÷ Dim 缩放比",
                "value_text": f"{r_txt}（Alpha {fmt_display(alpha_val)} / Dim {fmt_display(dim_val)}）",
                "badge_text": "缩放偏高 · 参考", "tone": "orange",
                "note": "Alpha 高于常见 1.0 × Dim 水平，推理时适度调低权重（如 0.7~0.9）可能更易控制。",
            })
    else:
        metrics.append({
            "key": "alpha_ratio", "label": "Alpha ÷ Dim 缩放比",
            "value_text": "未完整记录",
            "badge_text": "信息缺失", "tone": "gray",
            "note": "文件内嵌与旁车配置未同时给出 Alpha 和 Dim（不擅自填入默认 Alpha）。",
        })

    # 2. 学习率
    if lr_val is not None:
        lr_txt = fmt_display(lr_val)
        suffix = f"（取自{lr_key_used}）" if lr_key_used != "主学习率" else ""
        if is_muon:
            metrics.append({
                "key": "lr_check", "label": "学习率检查",
                "value_text": lr_txt + suffix,
                "badge_text": "Muon 体系", "tone": "blue",
                "note": "检测到 Muon 优化器（或其组合）：Muon 学习率量级（常见约 1e-3~1e-2）与 AdamW 体系不同，已豁免常规区间误报。",
            })
        elif is_adaptive:
            metrics.append({
                "key": "lr_check", "label": "学习率检查",
                "value_text": lr_txt + suffix,
                "badge_text": "自适应优化器", "tone": "blue",
                "note": f"检测到优化器「{opt_raw}」（Prodigy / DAdapt / Automagic 等自适应学习率机制），lr=1 或较大基准值属于正常设定，不做区间误报。",
            })
        elif ref and ref.get("lr"):
            lo, hi = ref["lr"]
            if lo <= lr_val <= hi:
                metrics.append({
                    "key": "lr_check", "label": "学习率检查",
                    "value_text": lr_txt + suffix,
                    "badge_text": "常见区间", "tone": "green",
                    "note": f"{ref['label']}常见参考区间：{fmt_display(lo)} ~ {fmt_display(hi)}（本地参考值，非硬性标准）。",
                })
            else:
                direction = "偏低" if lr_val < lo else "偏高"
                metrics.append({
                    "key": "lr_check", "label": "学习率检查",
                    "value_text": lr_txt + suffix,
                    "badge_text": f"略{direction} · 参考", "tone": "orange",
                    "note": f"参考区间 {fmt_display(lo)} ~ {fmt_display(hi)} 之外。特殊微调、续训或微调特定层时偏离参考区间很常见。",
                })
        else:
            metrics.append({
                "key": "lr_check", "label": "学习率检查",
                "value_text": lr_txt + suffix,
                "badge_text": "已记录", "tone": "gray",
                "note": "当前底模家族未配置专属学习率参考区间，如实展示原始数值。",
            })
    else:
        metrics.append({
            "key": "lr_check", "label": "学习率检查",
            "value_text": "未记录",
            "badge_text": "未记录", "tone": "gray",
            "note": "内嵌元数据与旁车配置中均未找到学习率记录，可在上方关联训练配置文件补齐。",
        })

    # 3. Rank / Dim
    if dim_val is not None:
        dim_txt = f"{fmt_display(dim_val)}" + (f"（{dim_src}）" if dim_src == "结构实测" else "")
        if ref and ref.get("dim"):
            lo, hi = ref["dim"]
            ok = lo <= dim_val <= hi
            metrics.append({
                "key": "dim_check", "label": "Rank / 网络维度",
                "value_text": dim_txt,
                "badge_text": "常见范围" if ok else "超常见范围 · 参考",
                "tone": "green" if ok else "orange",
                "note": f"{ref['label']}常见 Rank 参考 {int(lo)}~{int(hi)}。人物/复杂画风常需更高 Rank，小物件概念低 Rank 即可。",
            })
        else:
            metrics.append({
                "key": "dim_check", "label": "Rank / 网络维度",
                "value_text": dim_txt,
                "badge_text": "已获取", "tone": "gray",
                "note": "如实展示当前 Rank 数值。",
            })
    else:
        metrics.append({
            "key": "dim_check", "label": "Rank / 网络维度",
            "value_text": "未识别",
            "badge_text": "信息缺失", "tone": "gray",
            "note": "未找到低秩矩阵，可在概览核对模型是否为标准 LoRA。",
        })

    # 4. 训练步数
    if steps_val is not None or epochs_val is not None:
        steps_txt = f"{int(steps_val)} 步" if steps_val is not None else f"{int(epochs_val)} Epoch（未记录步数）"
        if steps_estimated:
            steps_txt += "（估算）"
        if is_distill:
            metrics.append({
                "key": "steps_check", "label": "训练步数",
                "value_text": steps_txt,
                "badge_text": "加速/蒸馏训练", "tone": "blue",
                "note": "加速/蒸馏类 LoRA 旨在让模型减少推理步数，训练步数与损失曲线和普通概念 LoRA 不同，不做步数区间比较。",
            })
        elif steps_val is not None and ref and ref.get("steps"):
            lo, hi = ref["steps"]
            ok = lo <= steps_val <= hi
            metrics.append({
                "key": "steps_check", "label": "训练步数",
                "value_text": steps_txt,
                "badge_text": "常见区间" if ok else "偏离参考 · 留意过拟合",
                "tone": "green" if ok else "orange",
                "note": f"{ref['label']}常见参考步数约 {int(lo)}~{int(hi)}。步数偏多时测试图可留意触发词权重是否过高。",
            })
        else:
            metrics.append({
                "key": "steps_check", "label": "训练步数",
                "value_text": steps_txt,
                "badge_text": "已记录", "tone": "gray",
                "note": "如实展示文件或配置记录的训练轮次/步数。",
            })
    else:
        metrics.append({
            "key": "steps_check", "label": "训练步数",
            "value_text": "未记录",
            "badge_text": "未记录", "tone": "gray",
            "note": "未找到步数或轮数记录，可关联旁车训练配置补全。",
        })

    # 5. 有效批次（辅助项）
    eff_batch = None
    if batch_val is not None:
        eff_batch = int(batch_val * (accum_val if accum_val and accum_val > 0 else 1))
    metrics.append({
        "key": "eff_batch", "label": "有效批次估算",
        "value_text": f"{eff_batch}（Batch {fmt_display(batch_val)}" + (f" × 累积 {fmt_display(accum_val)}" if accum_val and accum_val > 1 else "") + "）" if eff_batch else "未记录",
        "badge_text": "辅助参考" if eff_batch else "未记录",
        "tone": "gray" if not eff_batch else ("blue" if (eff_batch <= 16) else "orange"),
        "note": "有效批次 = 批大小 × 梯度累积步数。大批次通常配合更高学习率或更长预热。" if eff_batch else "未找到批大小记录。",
    })

    ref_summary = None
    if ref:
        ref_summary = {
            "label": ref["label"],
            "lr_text": f"{fmt_display(ref['lr'][0])} ~ {fmt_display(ref['lr'][1])}",
            "dim_text": f"{ref['dim'][0]} ~ {ref['dim'][1]}",
            "steps_text": f"{ref['steps'][0]} ~ {ref['steps'][1]}",
            "note": ref.get("note") or "",
            "source_note": ref.get("source_note") or "",
        }

    return {
        "reference": ref_summary,
        "metrics": metrics,
        "optimizer_text": str(opt_raw) if opt_raw is not None else "",
        "is_adaptive_optimizer": is_adaptive,
    }


# ---------------- 分桶与标签透视 ----------------

def _parse_resolution_pair(val: Any) -> tuple[int, int] | None:
    if isinstance(val, (list, tuple)) and len(val) >= 2:
        try:
            return int(float(val[0])), int(float(val[1]))
        except Exception:
            return None
    if isinstance(val, str):
        m = re.search(r"(\d{2,5})\s*[,x×\s]\s*(\d{2,5})", val)
        if m:
            return int(m.group(1)), int(m.group(2))
    return None


def build_buckets(parsed_meta: dict[str, Any]) -> dict[str, Any]:
    raw = _safe_json_load(parsed_meta.get("ss_bucket_info"))
    items: list[dict[str, Any]] = []
    total = 0
    if isinstance(raw, dict) and isinstance(raw.get("buckets"), (dict, list)):
        bs = raw["buckets"]
        seq = bs.items() if isinstance(bs, dict) else enumerate(bs)
        for _, binfo in seq:
            if not isinstance(binfo, dict):
                continue
            pair = _parse_resolution_pair(binfo.get("resolution"))
            if not pair:
                continue
            cnt = _to_int_or_zero(binfo.get("img_count", binfo.get("count", 0)))
            items.append({"width": pair[0], "height": pair[1], "label": f"{pair[0]} × {pair[1]}", "count": cnt})
            total += cnt
    # 按分辨率聚合
    merged: dict[tuple[int, int], int] = {}
    for it in items:
        merged[(it["width"], it["height"])] = merged.get((it["width"], it["height"]), 0) + it["count"]
    rows = [
        {
            "label": f"{w} × {h}",
            "width": w,
            "height": h,
            "count": cnt,
            "ratio": round(cnt * 100.0 / total, 1) if total > 0 else 0.0,
        }
        for (w, h), cnt in sorted(merged.items(), key=lambda kv: -kv[1])
    ]
    return {"available": bool(rows), "total": total, "items": rows[:60], "note": "来自内嵌 ss_bucket_info 的真实训练分桶记录"}


def _to_int_or_zero(v: Any) -> int:
    try:
        return max(0, int(float(v)))
    except Exception:
        return 0


def build_dataset_summary(parsed_meta: dict[str, Any], config_raw: dict[str, Any] | None, batch_size: Any) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    bs = _parse_number(batch_size) or 1
    bs = max(1, int(bs))

    def add(name: str, rep: int, cnt: int, origin: str) -> None:
        key = name.lower()
        if not name or key in seen:
            return
        seen.add(key)
        rep = max(1, rep)
        eff_imgs = cnt * rep if cnt > 0 else 0
        steps_est = math.ceil(eff_imgs / bs) if eff_imgs > 0 else None
        out.append({
            "name": name,
            "repeat": rep,
            "img_count": cnt if cnt > 0 else None,
            "epoch_samples": eff_imgs if eff_imgs > 0 else None,
            "steps_per_epoch_est": steps_est,
            "origin": origin,
        })

    dd = _safe_json_load(parsed_meta.get("ss_dataset_dirs"))
    if isinstance(dd, dict):
        for p, info in dd.items():
            if isinstance(info, dict):
                nm = re.split(r"[\\/]+", str(p).replace("\\", "/").rstrip("/"))[-1]
                rep = _to_int_or_zero(info.get("n_repeats", info.get("repeat", 1))) or 1
                cnt = _to_int_or_zero(info.get("img_count", 0))
                add(nm, rep, cnt, "内嵌元数据")
            else:
                nm = re.split(r"[\\/]+", str(p).replace("\\", "/").rstrip("/"))[-1]
                add(nm, 1, 0, "内嵌元数据")
    elif isinstance(dd, list):
        for item in dd:
            if isinstance(item, dict):
                p = item.get("path") or item.get("dir") or item.get("folder") or ""
                nm = re.split(r"[\\/]+", str(p).replace("\\", "/").rstrip("/"))[-1]
                rep = _to_int_or_zero(item.get("n_repeats", item.get("repeat", item.get("num_repeats", 1)))) or 1
                add(nm, rep, _to_int_or_zero(item.get("img_count", 0)), "内嵌元数据")

    ds = _safe_json_load(parsed_meta.get("ss_datasets"))
    if isinstance(ds, list):
        for item in ds:
            if isinstance(item, dict):
                p = item.get("dir") or item.get("path") or ""
                nm = re.split(r"[\\/]+", str(p).replace("\\", "/").rstrip("/"))[-1]
                rep = _to_int_or_zero(item.get("num_repeats", item.get("n_repeats", 1))) or 1
                add(nm, rep, _to_int_or_zero(item.get("img_count", 0)), "内嵌元数据")

    # 严格单文件原则：只使用 LoRA 内嵌记录，不读取外部配置中的 datasets 列表
    return out[:80]


def _num_positive(v: Any) -> float | None:
    n = _parse_number(v)
    if n is not None and n > 0:
        return n
    return None


def _first_meta_number(meta: dict[str, Any], keys: tuple[str, ...]) -> float | None:
    for k in keys:
        if k in meta and _is_present(meta[k]):
            n = _num_positive(meta[k])
            if n is not None:
                return n
    return None


def _extract_embedded_subsets(parsed_meta: dict[str, Any]) -> list[dict[str, Any]]:
    """仅从 LoRA 内嵌 ss_dataset_dirs / ss_datasets 提取子集名称、repeat 与张数字段（绝不访问目录）。"""
    subs: list[dict[str, Any]] = []

    def parse_item(key_hint: str, info: Any) -> None:
        if isinstance(info, dict):
            path_str = str(info.get("path") or info.get("dir") or info.get("folder") or key_hint or "")
            rep = (
                _num_positive(info.get("n_repeats"))
                or _num_positive(info.get("num_repeats"))
                or _num_positive(info.get("repeat"))
                or _num_positive(info.get("repeats"))
            )
            cnt: int | None = None
            for ck in ("img_count", "image_count", "num_images", "num_imgs", "image_num"):
                if ck in info and _is_present(info[ck]):
                    try:
                        ci = int(float(str(info[ck]).strip()))
                        if ci > 0:
                            cnt = ci
                            break
                    except (TypeError, ValueError):
                        continue
        else:
            path_str = str(key_hint or "")
            rep = None
            cnt = None
        nm = re.split(r"[\\/]+", path_str.replace("\\", "/").rstrip("/"))[-1] if path_str else f"子集 {len(subs) + 1}"
        subs.append({
            "name": nm or f"子集 {len(subs) + 1}",
            "repeat": int(rep) if rep is not None else None,
            "img_count": cnt,
        })

    dd = _unwrap_json_string(parsed_meta.get("ss_dataset_dirs"))
    if isinstance(dd, dict):
        for p, info in list(dd.items())[:80]:
            parse_item(str(p), info)
    elif isinstance(dd, list):
        for item in dd[:80]:
            if isinstance(item, dict):
                parse_item(str(item.get("path") or item.get("dir") or item.get("folder") or ""), item)

    if not subs:
        ds = _unwrap_json_string(parsed_meta.get("ss_datasets"))
        seq = ds if isinstance(ds, list) else (list(ds.values()) if isinstance(ds, dict) else [])
        for item in seq[:80]:
            if isinstance(item, dict):
                parse_item(str(item.get("dir") or item.get("path") or item.get("name") or ""), item)
    return subs


def build_sample_scale(parsed_meta: dict[str, Any], model_path: str = "") -> dict[str, Any]:
    """只凭 LoRA 内嵌字段与文件名数字给出有把握的数据集规模；算不出来明确标未记录。"""
    meta = parsed_meta or {}
    subs = _extract_embedded_subsets(meta)

    # repeat：优先顶层标量；否则要求所有子集 repeat 均记录且一致
    repeat = _first_meta_number(meta, ("ss_num_repeats", "num_repeats", "ss_repeat", "repeat"))
    if repeat is not None:
        repeat = int(repeat)
    else:
        sub_reps = [s["repeat"] for s in subs]
        if sub_reps and all(r is not None and r > 0 for r in sub_reps) and len(set(sub_reps)) == 1:
            repeat = int(sub_reps[0])
        else:
            repeat = None

    batch_raw = _first_meta_number(meta, ("ss_batch_size_per_device", "batch_size_per_device", "ss_train_batch_size", "train_batch_size", "batch_size"))
    batch_assumed = batch_raw is None
    batch_size = batch_raw if batch_raw is not None else 1

    ga_raw = _first_meta_number(meta, ("ss_gradient_accumulation_steps", "gradient_accumulation_steps", "gradient_accumulation"))
    ga_assumed = ga_raw is None
    grad_accum = ga_raw if ga_raw is not None else 1

    # 当前文件保存步数（仅作展示，不与单独一个轮数或步数硬凑）
    s_cur = _first_meta_number(meta, ("ss_steps", "saved_steps"))
    fname = os.path.basename(model_path or "")
    m_fs = re.search(r"[-_]step[-_]?(\d+)", fname, re.I)
    if s_cur is None and m_fs:
        s_cur = float(m_fs.group(1))
    if s_cur is None:
        m_tail = re.search(r"[-_](\d{5,7})(?:[-_.]|$)", fname)
        if m_tail:
            s_cur = float(m_tail.group(1))
    saved_steps = int(s_cur) if s_cur is not None and s_cur > 0 else None

    # 每轮更新步数：A) 当前步数/当前轮数  B) 计划总步数/计划轮数  C) 文件名同时含步数与轮数才配对
    steps_per_epoch = None
    spe_basis = ""
    e_cur = _first_meta_number(meta, ("ss_epoch", "saved_epoch", "epoch"))
    if s_cur is not None and s_cur > 0 and e_cur is not None and e_cur > 0 and (meta.get("ss_steps") is not None or meta.get("ss_epoch") is not None):
        # 只有当 ss_steps / ss_epoch 内嵌键本身存在（而非文件名回退的 s_cur）时才用 A
        s_meta = _first_meta_number(meta, ("ss_steps", "saved_steps"))
        if s_meta is not None:
            steps_per_epoch = s_meta / e_cur
            spe_basis = f"内嵌步数 {_fmt_num(s_meta)} ÷ 内嵌轮数 {_fmt_num(e_cur)}"
    if steps_per_epoch is None:
        mx = _first_meta_number(meta, ("ss_max_train_steps", "max_train_steps"))
        ep = _first_meta_number(meta, ("ss_num_epochs", "num_epochs", "max_train_epochs"))
        if mx is not None and ep is not None and ep > 0:
            steps_per_epoch = mx / ep
            spe_basis = f"内嵌计划总步数 {_fmt_num(mx)} ÷ 内嵌计划轮数 {_fmt_num(ep)}"
    if steps_per_epoch is None and fname:
        m_s = re.search(r"[-_]step[-_]?(\d+)", fname, re.I)
        m_e = re.search(r"[-_](?:e|epoch)[-_]?(\d+)(?![0-9])", fname, re.I)
        if m_s and m_e:
            fs_step = int(m_s.group(1))
            fs_epoch = int(m_e.group(1))
            if fs_step > 0 and fs_epoch > 0:
                steps_per_epoch = fs_step / fs_epoch
                spe_basis = f"文件名步数 {fs_step} ÷ 文件名轮数 {fs_epoch}"

    bs_txt = f"批次 {_fmt_num(batch_size)}" + ("（未记录按 1 计）" if batch_assumed else "")
    ga_txt = f"梯度累积 {_fmt_num(grad_accum)}" + ("（未记录按 1 计）" if ga_assumed else "")
    epoch_samples = None
    epoch_calc = ""
    if steps_per_epoch is not None and steps_per_epoch > 0:
        epoch_samples = steps_per_epoch * batch_size * grad_accum
        epoch_calc = f"{spe_basis} × {bs_txt} × {ga_txt} ≈ {_fmt_num(round(epoch_samples))} 样本/轮"

    all_sub_have_cnt = bool(subs) and all(s["img_count"] for s in subs)
    if all_sub_have_cnt:
        total_rec = sum(int(s["img_count"]) for s in subs)
        images: int | None = total_rec
        images_kind = "recorded"
        images_label = "内嵌直接记录"
        parts = " + ".join(f"{s['name']}: {s['img_count']} 张" for s in subs[:6])
        calc = f"{parts} = {total_rec} 张（来自内嵌子集张数记录）"
        if epoch_samples is None and repeat is not None:
            epoch_samples = total_rec * repeat
            epoch_calc = f"原图 {total_rec} 张 × repeat {repeat} = {_fmt_num(epoch_samples)} 样本/轮"
    elif epoch_samples is not None and epoch_samples > 0 and repeat is not None and repeat > 0:
        est = int(round(epoch_samples / repeat))
        images = est if est > 0 else None
        images_kind = "estimated" if est > 0 else "unknown"
        images_label = "按步数推算" if est > 0 else "未记录"
        calc = f"{epoch_calc}；原图张数 = 每轮样本 {_fmt_num(round(epoch_samples))} ÷ repeat {repeat} ≈ {est} 张"
    elif epoch_samples is not None and epoch_samples > 0:
        images = None
        images_kind = "epoch_only"
        images_label = "仅知每轮样本数"
        calc = f"{epoch_calc}；repeat 未记录或各子集不一致，不折算原图张数"
    else:
        images = None
        images_kind = "unknown"
        images_label = "未记录"
        calc = "内嵌字段与文件名中均缺少完整的张数记录或可配对的步数/轮数数字"

    out_subs = []
    for s in subs[:60]:
        out_subs.append({
            "name": s["name"],
            "repeat": s["repeat"],
            "img_count": s["img_count"],
            "epoch_samples": (s["img_count"] * s["repeat"]) if (s["img_count"] and s["repeat"]) else None,
        })

    return {
        "available": True,
        "images": images,
        "images_kind": images_kind,
        "images_label": images_label,
        "epoch_samples": int(round(epoch_samples)) if epoch_samples is not None and epoch_samples > 0 else None,
        "batch_size": int(batch_size) if float(batch_size).is_integer() else batch_size,
        "batch_assumed": batch_assumed,
        "grad_accum": int(grad_accum) if float(grad_accum).is_integer() else grad_accum,
        "grad_accum_assumed": ga_assumed,
        "repeat": repeat,
        "saved_steps": saved_steps,
        "calc": calc,
        "epoch_calc": epoch_calc,
        "subsets": out_subs,
    }


def build_tag_insight(tags_info: dict[str, Any] | None) -> dict[str, Any]:
    t = tags_info or {}
    items = []
    for it in (t.get("items") or [])[:2000]:
        items.append({
            "tag": it["tag"],
            "count": it.get("count", 0),
            "epoch_exposures": it.get("repeat_weighted_count", it.get("count", 0)),
            "coverage": it.get("coverage"),
            "folders": it.get("folders", 0),
            "candidate": bool(it.get("candidate")),
            "blacklisted": bool(it.get("blacklisted")),
        })
    folders = t.get("folders") or []
    has_repeats = any((f.get("repeat") or 1) > 1 for f in folders)
    return {
        "available": bool(items),
        "items": items,
        "total_unique_tags": t.get("total_unique_tags", 0),
        "candidate_count": t.get("candidate_count", 0),
        "threshold": t.get("threshold", 80),
        "has_repeats": has_repeats,
        "folders_summary": [
            {"name": f.get("basename") or f.get("folder"), "img_count": f.get("img_count"), "repeat": f.get("repeat") or 1}
            for f in folders
        ],
    }


# ---------------- 总入口 ----------------

def build_training_panel(
    model_path: str,
    parsed_meta: dict[str, Any],
    analysis: dict[str, Any],
    tags_info: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """训练页数据组装：严格只读当前 LoRA 内嵌元数据与权重张量结构，不读取任何外部配置。"""
    groups = _build_rows(parsed_meta or {}, {}, analysis or {})

    # 样本规模（只用内嵌字段与文件名数字推算有把握的数）与内嵌分桶
    sample_scale = build_sample_scale(parsed_meta or {}, model_path)
    buckets = build_buckets(parsed_meta or {})
    datasets = build_dataset_summary(parsed_meta or {}, {}, _get_row_any([r for g in groups for r in g["rows"]], "batch_size"))
    tag_insight = build_tag_insight(tags_info)

    return {
        "ok": True,
        "path": model_path,
        "train_base": analysis.get("train_base") or "",
        "train_base_info": analysis.get("train_base_info") or {},
        "arch_family": analysis.get("arch_family") or analysis.get("base_arch_family") or "",
        "display_subnote": analysis.get("display_subnote") or "",
        "patch_kind": analysis.get("patch_kind") or "",
        "extra_tips": [],
        "config_file": "",
        "config_file_name": "",
        "config_source_kind": "disabled",
        "config_candidates": [],
        "config_error": "",
        "config_warning": "",
        "config_key_count": 0,
        "meta_key_count": len([k for k, v in (parsed_meta or {}).items() if _is_present(v)]),
        "groups": groups,
        "checkup": {"metrics": [], "reference": None},
        "sample_scale": sample_scale,
        "buckets": buckets,
        "datasets": datasets,
        "tag_insight": tag_insight,
        "rank_distribution": analysis.get("rank_distribution") or [],
        "module_groups": analysis.get("module_groups") or {},
        "base_family": analysis.get("base_family") or "",
        "network_type": analysis.get("network_type") or "",
        "analysis": {
            "rank": analysis.get("rank"),
            "rank_mixed": analysis.get("rank_mixed"),
            "alpha": analysis.get("alpha"),
            "alpha_source": analysis.get("alpha_source"),
            "dtype_counts": analysis.get("dtype_counts") or {},
            "dtype_params": analysis.get("dtype_params") or {},
            "adapter_param_count": analysis.get("adapter_param_count"),
            "adapter_param_text": analysis.get("adapter_param_text"),
            "total_param_count": analysis.get("total_param_count"),
            "total_param_text": analysis.get("total_param_text"),
            "tensor_count": analysis.get("tensor_count"),
            "conv_module_count": analysis.get("conv_module_count"),
            "has_conv_lora": analysis.get("has_conv_lora"),
            "is_adapter": analysis.get("is_adapter"),
            "network_evidence": analysis.get("network_evidence") or [],
        },
    }
