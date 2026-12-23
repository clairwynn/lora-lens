"""模型生态档案、底模家族与用途分类识别。

三层设计：
- base_family：对外展示的底模标签，严格对齐 CivitAI 官方 baseModel 字符串
  （例如 Anima、ZImageTurbo、Flux.2 Klein 4B-base、MOSS Image、Illustrious 等）。
  在线卡片返回的 baseModel 原字符串原样展示；本地结构推断给出当前官方标准标签。
- arch_family（兼容键 base_arch_family）：张量结构互通族（例如 Anima 28 块为 Anima、
  40 块为 Anima-2.9B、52 块为 Anima-3.8B；Illustrious / NoobAI / Pony 均为 SDXL；
  Pony V7 为 AuraFlow）。只有 arch_family 相同才代表本地 LoRA 权重键结构互通。
- arch_key：训练参考区间档案键（对应 REFERENCE_PROFILES）。

标签原名基准：CivitAI monorepo packages/civitai-shared/src/catalogue/explicit/data.ts
（baseModel 与 baseModelSupport 表，核对日期 2026-12-23；defaultUploadBaseModel = Anima）。
"""

from __future__ import annotations

import re
from typing import Any, Iterable


CATEGORY_OPTIONS = [
    "角色人物",
    "画风风格",
    "服装穿搭",
    "动作姿势",
    "场景背景",
    "概念特效",
    "图像编辑",
    "加速/蒸馏",
    "工具增强",
    "未分类",
]

# 用途分类关键词（打分制，避免单个弱词误判）
_CATEGORY_RULES: list[tuple[str, list[str]]] = [
    ("角色人物", ["character", "chara", "person", "girl", "boy", "idol", "actor", "role", "oc", "角色", "人物", "真人", "明星"]),
    ("画风风格", ["style", "artstyle", "painterly", "sketch", "watercolor", "anime style", "画风", "风格", "插画", "笔触", "质感"]),
    ("服装穿搭", ["outfit", "dress", "clothes", "clothing", "uniform", "suit", "costume", "kimono", "服装", "穿搭", "裙子", "制服", "衣服"]),
    ("动作姿势", ["pose", "gesture", "action pose", "sitting pose", "动作", "姿势", "姿态"]),
    ("场景背景", ["background", "scene", "scenery", "landscape", "environment", "backdrop", "场景", "背景", "风景"]),
    ("概念特效", ["concept", "effect", "magic", "glow", "lightning", "fire", "water effect", "特效", "光效", "魔法", "粒子"]),
    ("图像编辑", ["edit", "inpaint", "outpaint", "fill", "kontext", "controlnet", "control", "inpainting", "编辑", "重绘", "局部重绘", "扩图", "换脸"]),
    ("加速/蒸馏", ["turbo", "lightning", "hyper", "lcm", "dmd", "distill", "distilled", "fast", "加速", "蒸馏"]),
    ("工具增强", ["detail", "detailer", "skin", "texture", "sharpness", "quality", "fix", "enhancer", "tool", "lllite", "细节", "画质", "皮肤", "增强", "工具"]),
]


# ---------------- 训练参考区间档案（按 arch_key 索引） ----------------

REFERENCE_PROFILES: dict[str, dict[str, Any]] = {
    "SD1": {
        "label": "SD 1.5 / 1.4",
        "lr": (1e-5, 1e-4),
        "dim": (4, 128),
        "steps": (600, 6000),
        "note": "SD 1.x UNet 微调生态成熟，常见 lr 1e-5~5e-5、Dim 8~64；文本编码器 lr 通常为 UNet 的 1/2~1/10 或不训。",
        "source_note": "参考 Kohya sd-scripts / A1111 训练生态长期社区共识区间（本地整理参考，非官方硬性规定）。",
    },
    "SD2": {
        "label": "SD 2.x",
        "lr": (1e-5, 8e-5),
        "dim": (4, 128),
        "steps": (800, 6000),
        "note": "SD 2.x 与 1.5 的 UNet 层宽与注意力维度不同（含 768/1024 分辨率版本），LoRA 与 SD 1.5 不通用。",
        "source_note": "参考 Kohya sd-scripts 与社区 2.x 微调实践（本地整理参考）。",
    },
    "SDXL": {
        "label": "SDXL（含 Illustrious / NoobAI / Pony）",
        "lr": (5e-6, 1e-4),
        "dim": (8, 128),
        "steps": (800, 6000),
        "note": "SDXL 双文本编码器（TE1+TE2），TE 学习率常显著低于 UNet（如 5e-6 或冻结 TE）；Illustrious / NoobAI / Pony 同属 SDXL 权重结构，但各自训练标签体系不同。",
        "source_note": "参考 Kohya sd-scripts SDXL 训练指南与 Illustrious/NoobAI/Pony 社区训练共识（本地整理参考）。",
    },
    "Flux.1": {
        "label": "Flux.1（dev / schnell / Krea / Kontext / Chroma）",
        "lr": (5e-5, 2e-4),
        "dim": (16, 64),
        "steps": (1000, 4000),
        "note": "Flux.1 DiT 对 AdamW 学习率相对敏感，常见 1e-4 量级；AI-Toolkit / SimpleTuner 常用 linear: 16~32、alpha 等于或半于 dim。",
        "source_note": "参考 ostris AI-Toolkit、SimpleTuner 与 DiffSynth-Studio 的 FLUX.1 LoRA 示例配置（本地整理参考）。",
    },
    "Flux.2": {
        "label": "Flux.2 D（dev）",
        "lr": (3e-5, 1.5e-4),
        "dim": (16, 64),
        "steps": (1000, 3500),
        "note": "Flux.2 dev 为 8 双流块 + 48 单流块（hidden 6144），采用 Mistral3 文本编码器与全局 double_stream_modulation 调制；与 Klein 4B/9B 结构不互通。",
        "source_note": "参考 SimpleTuner FLUX.2 文档与 AI-Toolkit flux2 架构默认（本地整理参考，非官方硬性规定）。",
    },
    "Krea 2": {
        "label": "Krea 2",
        "lr": (5e-5, 1.5e-4),
        "dim": (16, 64),
        "steps": (800, 3000),
        "note": "Krea 2 为独立 12B 单流 DiT（hidden 6144、28 单流块，特有 tmlp/txtmlp/tproj 模块），与 Flux.1 Krea 完全不互通；Turbo 为加速蒸馏版，训 Turbo 常需保持低 CFG 特性。",
        "source_note": "参考 AI-Toolkit krea2 与 SimpleTuner Krea 2 训练文档（本地整理参考）。",
    },
    "MOSS-Image": {
        "label": "MOSS Image",
        "lr": (2e-5, 1e-4),
        "dim": (16, 64),
        "steps": (800, 3000),
        "note": "MOSS Image 每层常见 6 投影（q/k/v/o/ffn_up_gate/ffn_down）；Turbo 版本出图 CFG 1、约 8 步。",
        "source_note": "参考 AI-Toolkit moss_image 与 OpenMOSS 社区微调实践（本地整理参考）。",
    },
    "Qwen-Image": {
        "label": "Qwen（Qwen-Image 20B / 2512 / Edit）",
        "lr": (1e-5, 1e-4),
        "dim": (16, 64),
        "steps": (1000, 3500),
        "note": "Qwen 一代为 20B DiT（hidden 3072），文本编码器为 Qwen2.5-VL；与 7B 的 Qwen 2.1 结构不同，权重不互通。",
        "source_note": "参考 AI-Toolkit qwen_image / qwen_image_edit 与 DiffSynth-Studio 示例（本地整理参考）。",
    },
    "SD3": {
        "label": "SD 3 / SD 3.5",
        "lr": (5e-6, 8e-5),
        "dim": (8, 64),
        "steps": (800, 3500),
        "note": "SD3/SD3.5 采用 MMDiT joint_blocks 结构，常见 rank 16~32；SD 3.5 Medium（2B）与 Large（8B）结构不同。",
        "source_note": "参考 Stability AI / Kohya sd-scripts SD3 微调文档（本地整理参考）。",
    },
    # ===== 新增家族参考档案（均有文档或官方参数来源，不编造） =====
    "Anima": {
        "label": "Anima（28 块官方基座）",
        "lr": (1e-5, 1e-4),
        "dim": (16, 64),
        "steps": (800, 3000),
        "note": "Anima DiT 28 块（hidden 2048）。提示词：半角空格分隔不用下划线（score_* 除外），画师名前加 @，安全标签 safe/sensitive/nsfw/explicit。",
        "source_note": "来源：AI-Toolkit Anima 文档（ostris.com/docs/ai-toolkit/models/anima）与 CircleStone/Comfy Org 官方训练说明；区间含社区微调常见值，非硬性标准。",
    },
    "Anima Turbo": {
        "label": "Anima Turbo（蒸馏加速版）",
        "lr": (1e-5, 8e-5),
        "dim": (16, 64),
        "steps": (800, 3000),
        "note": "Anima Turbo 为 28 块蒸馏加速版，蒸馏少步采样结构（CivitAI 采样参考 steps 默认 8）。",
        "source_note": "来源：CivitAI Anima Turbo 官方底模采样参数（cfg 1~2 默认 1，steps 1~15 默认 8）与 Anima 基础训练参数。",
    },
    "Z-Image": {
        "label": "Z-Image Base / 标准版",
        "lr": (1e-5, 1e-4),
        "dim": (16, 64),
        "steps": (1000, 3000),
        "note": "Z-Image 为 6.15B 单流 S3-DiT（30 个主层 layers.0~29 + 2 noise_refiner + 2 context_refiner，hidden 3840，文本编码 Qwen3-4B，VAE 同 Flux.1）。Base 支持 CFG（CivitAI 采样参考 cfg 默认 4、steps 默认 20），适合标准 LoRA 微调。",
        "source_note": "来源：CivitAI ZImageBase 官方参数与 AI-Toolkit / DiffSynth-Studio Z-Image 文档。",
    },
    "Z-Image Turbo": {
        "label": "Z-Image Turbo（蒸馏版）",
        "lr": (1e-5, 1e-4),
        "dim": (16, 64),
        "steps": (800, 2500),
        "note": "Z-Image Turbo 推理 CFG 1、8~9 步。若在 Turbo 上训练 LoRA，AI-Toolkit 使用 model.arch: zimage:turbo 并常配合去蒸馏训练适配器（zimage_turbo_training_adapter / assistant_lora）以保留加速特性。",
        "source_note": "来源：AI-Toolkit Z-Image Turbo 文档（ostris.com/docs/ai-toolkit/models/zimage-turbo）与 CivitAI ZImageTurbo 采样参数（cfg 1、steps 默认 9）。",
    },
    "Flux.2 Klein": {
        "label": "Flux.2 Klein（4B / 9B）",
        "lr": (3e-5, 2e-4),
        "dim": (16, 64),
        "steps": (1000, 3000),
        "note": "Klein 4B 为 5 双流 + 20 单流块（hidden 3072，文本编码 Qwen3-4B），Klein 9B 为 8 双流 + 24 单流块（hidden 4096，文本编码 Qwen3-8B），二者 LoRA 不互通；Klein 无 guidance 嵌入。",
        "source_note": "来源：AI-Toolkit flux2_klein_4b / flux2_klein_9b 配置与 SimpleTuner FLUX.2 文档。",
    },
    "Flux.3 Klein": {
        "label": "Flux.3 Klein",
        "lr": (3e-5, 1.5e-4),
        "dim": (16, 64),
        "steps": (1000, 3000),
        "note": "Flux.3 Image Klein（5.6B DiT + Qwen3-VL-4B 文本编码器），官方训练支持挂在 Flux.3 Klein-base（CivitAI 官方采样参考 cfg 默认 3.5、steps 默认 50，AI-Toolkit flux3 示例 steps 28）。",
        "source_note": "来源：CivitAI Flux.3 Klein-base 官方参数与 AI-Toolkit ARCH_REGISTRY（flux3）示例配置。",
    },
    "Qwen 2.1": {
        "label": "Qwen 2.1（7B DiT）",
        "lr": (1e-5, 1e-4),
        "dim": (16, 64),
        "steps": (1000, 3000),
        "note": "Qwen 2.1 为 7B DiT + Qwen3-VL 文本编码器（Qwen Research 非商用许可），与 Qwen 一代 20B 架构不同。CivitAI 采样参考：cfg 范围 0~30 默认 1、steps 1~150 默认 25（Turbo 版 cfg 1）。",
        "source_note": "来源：CivitAI Qwen 2.1 官方 baseModelSupport 参数。",
    },
    "AuraFlow": {
        "label": "AuraFlow / Pony V7",
        "lr": (4e-5, 2.5e-4),
        "dim": (8, 128),
        "steps": (800, 10000),
        "note": "注意：Pony V7 自发布起改用 AuraFlow 架构（约 7B DiT，CivitAI AIR 段也是 auraflow），与 SDXL 架构的 Pony V6（标签 Pony）权重完全不兼容！推理参考分辨率 768~1536、步数 30~50、CFG 3.5~4。",
        "source_note": "来源：SimpleTuner AuraFlow 训练文档与 Pony V7 官方架构说明。",
    },
    "HiDream": {
        "label": "HiDream",
        "lr": (2e-5, 1e-4),
        "dim": (16, 64),
        "steps": (800, 3000),
        "note": "AI-Toolkit hidream 架构采样参考 steps 28、cfg 5（CivitAI HiDream 标签支持本地 LORA）。",
        "source_note": "来源：AI-Toolkit ARCH_REGISTRY（hidream）默认采样参数。",
    },
    "HiDream-O1": {
        "label": "HiDream-O1",
        "lr": (2e-5, 1e-4),
        "dim": (16, 64),
        "steps": (800, 3000),
        "note": "HiDream-O1 为 8B 像素级 Transformer（无独立 VAE），CivitAI 官方开启本地 LORA 与 training 支持；AI-Toolkit hidream_o1 采样参考 steps 28、cfg 5。",
        "source_note": "来源：CivitAI baseModelSupport（HiDream-O1）与 AI-Toolkit ARCH_REGISTRY（hidream_o1）。",
    },
    "Ernie": {
        "label": "ERNIE-Image（Ernie）",
        "lr": (1e-5, 1e-4),
        "dim": (16, 64),
        "steps": (800, 3000),
        "note": "百度 ERNIE-Image 8B（AI-Toolkit arch: ernie_image），官方支持本地 LORA 与 training。CivitAI 采样参考 Ernie cfg 4、steps 20；Ernie Turbo cfg 1、steps 8。",
        "source_note": "来源：CivitAI Ernie 官方参数与 AI-Toolkit ARCH_REGISTRY（ernie_image）。",
    },
    "Fibo 2.0": {
        "label": "Fibo 2.0",
        "lr": (3e-5, 1.5e-4),
        "dim": (16, 64),
        "steps": (800, 3000),
        "note": "Bria Fibo 2.0（8B），CivitAI 官方开启 training 支持（AI-Toolkit arch: fibo2），采样参考 cfg 5、steps 30（Turbo 版 cfg 1、steps 4）。",
        "source_note": "来源：CivitAI Fibo 2.0 官方参数与 AI-Toolkit ARCH_REGISTRY（fibo2）。",
    },
    "Boogu": {
        "label": "Boogu",
        "lr": (3e-5, 1.5e-4),
        "dim": (16, 64),
        "steps": (800, 3000),
        "note": "Boogu 图像模型（AI-Toolkit arch: boogu_image），CivitAI 官方支持 training，采样参考 cfg 4、steps 35（Boogu Turbo cfg 1、steps 4）。生态较新，区间仅作参考。",
        "source_note": "来源：CivitAI Boogu 官方参数与 AI-Toolkit ARCH_REGISTRY（boogu_image）。",
    },
    "MageFlow": {
        "label": "MageFlow",
        "lr": (3e-5, 1.5e-4),
        "dim": (16, 64),
        "steps": (800, 3000),
        "note": "微软 MageFlow（AI-Toolkit arch: mageflow），CivitAI 官方支持 training，采样参考 cfg 5、steps 30（MageFlow Turbo cfg 1、steps 4）。生态较新，区间仅作参考。",
        "source_note": "来源：CivitAI MageFlow 官方参数与 AI-Toolkit ARCH_REGISTRY（mageflow）。",
    },
}

ADAPTIVE_OPTIMIZER_TOKENS = (
    "prodigy", "dadapt", "d-adapt", "automagic", "adafactor", "came", "sophia", "muon",
)


# ---------------- CivitAI 官方生图 baseModel 标签目录 ----------------
# 每一项：官方精确 key -> (arch_family, arch_key, local_supported, group, air)
# local_supported=False 表示闭源在线 API 或 CivitAI 未开本地 LORA，仅做标签原样展示与 arch 提示，不套本地训练参考区间。
_CATALOG_ROWS: list[tuple[str, str, str | None, bool, str, str]] = [
    # Anima 系（Anima 2.9B / 3.8B 在 CivitAI 官方标签中也归属 Anima，靠本地块数与层数小灰字区分）
    ("Anima", "Anima", "Anima", True, "Anima 系", "anima"),
    ("Anima Turbo", "Anima", "Anima Turbo", True, "Anima 系", "anima"),
    # Z-Image 系（CivitAI 官方 key 无连字符）
    ("ZImageBase", "Z-Image", "Z-Image", True, "Z-Image 系", "zimagebase"),
    ("ZImageTurbo", "Z-Image", "Z-Image Turbo", True, "Z-Image 系", "zimageturbo"),
    # Flux.1 系
    ("Flux.1 D", "Flux.1", "Flux.1", True, "Flux.1 / Chroma 系", "flux1"),
    ("Flux.1 S", "Flux.1", "Flux.1", True, "Flux.1 / Chroma 系", "flux1"),
    ("Flux.1 Krea", "Flux.1", "Flux.1", True, "Flux.1 / Chroma 系", "fluxkrea"),
    ("Flux.1 Kontext", "Flux.1", "Flux.1", True, "Flux.1 / Chroma 系", "flux1kontext"),
    ("Chroma", "Flux.1", "Flux.1", True, "Flux.1 / Chroma 系", "chroma"),
    # Flux.2 系
    ("Flux.2 D", "Flux.2", "Flux.2", True, "Flux.2 系", "flux2"),
    ("Flux.2 Klein 4B", "Flux.2 Klein 4B", "Flux.2 Klein", True, "Flux.2 系", "flux2"),
    ("Flux.2 Klein 4B-base", "Flux.2 Klein 4B", "Flux.2 Klein", True, "Flux.2 系", "flux2"),
    ("Flux.2 Klein 9B", "Flux.2 Klein 9B", "Flux.2 Klein", True, "Flux.2 系", "flux2"),
    ("Flux.2 Klein 9B-base", "Flux.2 Klein 9B", "Flux.2 Klein", True, "Flux.2 系", "flux2"),
    # Flux.3 系
    ("Flux.3", "Flux.3", None, False, "纯在线 / 闭源标签", "flux3"),
    ("Flux.3 Klein", "Flux.3 Klein", "Flux.3 Klein", True, "Flux.3 Klein 系", "flux3klein"),
    ("Flux.3 Klein-base", "Flux.3 Klein", "Flux.3 Klein", True, "Flux.3 Klein 系", "flux3klein_base"),
    # Krea 系
    ("Krea 2", "Krea 2", "Krea 2", True, "Krea 系", "krea2"),
    ("Krea 2 Turbo", "Krea 2", "Krea 2", True, "Krea 系", "krea2"),
    ("Krea 3", "Krea 3", None, False, "纯在线 / 闭源标签", "krea3"),
    # Qwen 系
    ("Qwen", "Qwen", "Qwen-Image", True, "Qwen 系", "qwen"),
    ("Qwen 2", "Qwen 2", None, False, "纯在线 / 闭源标签", "qwen2"),
    ("Qwen 2.1", "Qwen 2.1", "Qwen 2.1", True, "Qwen 系", "qwen21"),
    ("Qwen 2.1 Turbo", "Qwen 2.1", "Qwen 2.1", True, "Qwen 系", "qwen21"),
    ("Qwen 3", "Qwen 3", None, False, "纯在线 / 闭源标签", "qwen3"),
    # MOSS / 新兴 DiT
    ("MOSS Image", "MOSS-Image", "MOSS-Image", True, "MOSS / 新兴 DiT", "mossimage"),
    ("MOSS Image Turbo", "MOSS-Image", "MOSS-Image", True, "MOSS / 新兴 DiT", "mossimage"),
    ("HiDream", "HiDream", "HiDream", True, "MOSS / 新兴 DiT", "hidream"),
    ("HiDream-O1", "HiDream-O1", "HiDream-O1", True, "MOSS / 新兴 DiT", "hidreamo1"),
    ("Ernie", "ERNIE-Image", "Ernie", True, "MOSS / 新兴 DiT", "ernie"),
    ("Ernie Turbo", "ERNIE-Image", "Ernie", True, "MOSS / 新兴 DiT", "ernie"),
    ("Fibo 2.0", "Fibo 2.0", "Fibo 2.0", True, "MOSS / 新兴 DiT", "fibo2"),
    ("Fibo 2.0 Turbo", "Fibo 2.0", "Fibo 2.0", True, "MOSS / 新兴 DiT", "fibo2"),
    ("Lens", "Lens", None, True, "MOSS / 新兴 DiT", "lens"),
    ("Lens Turbo", "Lens", None, True, "MOSS / 新兴 DiT", "lens"),
    ("Boogu", "Boogu", "Boogu", True, "MOSS / 新兴 DiT", "boogu"),
    ("Boogu Turbo", "Boogu", "Boogu", True, "MOSS / 新兴 DiT", "boogu"),
    ("MageFlow", "MageFlow", "MageFlow", True, "MOSS / 新兴 DiT", "mageflow"),
    ("MageFlow Turbo", "MageFlow", "MageFlow", True, "MOSS / 新兴 DiT", "mageflow"),
    # AuraFlow / SD3 / 老牌 DiT
    ("AuraFlow", "AuraFlow", "AuraFlow", True, "AuraFlow / SD3 / 其它 DiT", "auraflow"),
    ("SD 3", "SD3", "SD3", True, "AuraFlow / SD3 / 其它 DiT", "sd3"),
    ("SD 3.5", "SD3", "SD3", True, "AuraFlow / SD3 / 其它 DiT", "sd3"),
    ("SD 3.5 Large", "SD3", "SD3", True, "AuraFlow / SD3 / 其它 DiT", "sd3"),
    ("SD 3.5 Large Turbo", "SD3", "SD3", True, "AuraFlow / SD3 / 其它 DiT", "sd3"),
    ("SD 3.5 Medium", "SD3 Medium", "SD3", True, "AuraFlow / SD3 / 其它 DiT", "sd3_5m"),
    ("Kolors", "Kolors", None, True, "AuraFlow / SD3 / 其它 DiT", "kolors"),
    ("Lumina", "Lumina", None, True, "AuraFlow / SD3 / 其它 DiT", "lumina"),
    ("PixArt a", "PixArt", None, True, "AuraFlow / SD3 / 其它 DiT", "pixarta"),
    ("PixArt E", "PixArt", None, True, "AuraFlow / SD3 / 其它 DiT", "pixarte"),
    ("Hunyuan 1", "Hunyuan-DiT", None, True, "AuraFlow / SD3 / 其它 DiT", "hunyuan1"),
    ("Playground v2", "Playground v2", None, True, "AuraFlow / SD3 / 其它 DiT", "playgroundv2"),
    ("Stable Cascade", "Stable Cascade", None, True, "AuraFlow / SD3 / 其它 DiT", "stablecascade"),
    # SDXL 系（Illustrious / NoobAI / Pony 均为官方独立标签，权重结构同属 SDXL）
    ("Illustrious", "SDXL", "SDXL", True, "SDXL 系", "sdxl"),
    ("NoobAI", "SDXL", "SDXL", True, "SDXL 系", "sdxl"),
    ("Pony", "SDXL", "SDXL", True, "SDXL 系", "sdxl"),
    ("Pony V7", "AuraFlow", "AuraFlow", True, "AuraFlow / SD3 / 其它 DiT", "auraflow"),
    ("SDXL 1.0", "SDXL", "SDXL", True, "SDXL 系", "sdxl"),
    ("SDXL 0.9", "SDXL", "SDXL", True, "SDXL 系", "sdxl"),
    ("SDXL Lightning", "SDXL", "SDXL", True, "SDXL 系", "sdxl"),
    ("SDXL Hyper", "SDXL", "SDXL", True, "SDXL 系", "sdxl"),
    ("SDXL 1.0 LCM", "SDXL", "SDXL", True, "SDXL 系", "sdxl"),
    ("SDXL Turbo", "SDXL", "SDXL", True, "SDXL 系", "sdxl"),
    ("SDXL Distilled", "SDXL", "SDXL", True, "SDXL 系", "sdxldistilled"),
    # SD 1.x / 2.x
    ("SD 1.4", "SD1", "SD1", True, "SD 1.x / 2.x 系", "sd1"),
    ("SD 1.5", "SD1", "SD1", True, "SD 1.x / 2.x 系", "sd1"),
    ("SD 1.5 LCM", "SD1", "SD1", True, "SD 1.x / 2.x 系", "sd1"),
    ("SD 1.5 Hyper", "SD1", "SD1", True, "SD 1.x / 2.x 系", "sd1"),
    ("SD 2.0", "SD2", "SD2", True, "SD 1.x / 2.x 系", "sd2"),
    ("SD 2.0 768", "SD2", "SD2", True, "SD 1.x / 2.x 系", "sd2"),
    ("SD 2.1", "SD2", "SD2", True, "SD 1.x / 2.x 系", "sd2"),
    ("SD 2.1 768", "SD2", "SD2", True, "SD 1.x / 2.x 系", "sd2"),
    ("SD 2.1 Unclip", "SD2", "SD2", True, "SD 1.x / 2.x 系", "sd2"),
    # 纯在线 / 闭源或其它官方图像标签（原样透传显示，不进本地训练区间）
    ("Wan Image 2.7", "Wan Image", None, False, "纯在线 / 闭源标签", "wanimage"),
    ("Seedream", "Seedream", None, False, "纯在线 / 闭源标签", "seedream"),
    ("Imagen4", "Imagen", None, False, "纯在线 / 闭源标签", "imagen4"),
    ("Nano Banana", "Nano Banana", None, False, "纯在线 / 闭源标签", "nanobanana"),
    ("OpenAI", "OpenAI", None, False, "纯在线 / 闭源标签", "openai"),
    ("MAI", "MAI", None, False, "纯在线 / 闭源标签", "mai"),
    ("Reve", "Reve", None, False, "纯在线 / 闭源标签", "reve"),
    ("Muse Image", "Muse Image", None, False, "纯在线 / 闭源标签", "museimage"),
    ("Grok", "Grok", None, False, "纯在线 / 闭源标签", "grok"),
    ("Ideogram 4.0", "Ideogram", None, False, "纯在线 / 闭源标签", "ideogram"),
    ("Ideogram 4.5", "Ideogram", None, False, "纯在线 / 闭源标签", "ideogram"),
    ("Ideogram 4.6", "Ideogram", None, False, "纯在线 / 闭源标签", "ideogram"),
    ("Ming Image Design 0.1", "Ming Image", None, False, "纯在线 / 闭源标签", "mingimage"),
    ("Ming Image Design Layer 0.1", "Ming Image", None, False, "纯在线 / 闭源标签", "mingimage"),
    ("MiniMax H3 Image", "MiniMax Image", None, False, "纯在线 / 闭源标签", "minimaximage"),
    ("Upscaler", "Upscaler", None, False, "纯在线 / 闭源标签", "upscaler"),
    ("Other", "Other", None, False, "纯在线 / 闭源标签", "other"),
]

CIVITAI_IMAGE_CATALOG: dict[str, dict[str, Any]] = {
    key: {
        "air": air,
        "arch_family": arch_f,
        "arch_key": arch_k,
        "local_supported": local_ok,
        "group": grp,
    }
    for key, arch_f, arch_k, local_ok, grp, air in _CATALOG_ROWS
}

# 手动家族选择预设：全部使用 CivitAI 官方标签原名（本地支持 LoRA 的生图标签）
FAMILY_PRESETS: list[dict[str, Any]] = [
    {
        "value": key,
        "arch": info["arch_family"],
        "arch_family": info["arch_family"],
        "arch_key": info["arch_key"],
        "group": info["group"],
    }
    for key, info in CIVITAI_IMAGE_CATALOG.items()
    if info["local_supported"] and key not in ("Pony V7",)  # Pony V7 保留在下方官方位置即可，无需重复
]
# 把 Pony V7 放回 SDXL 之后方便查找（去重保护）
_seen_vals = {p["value"] for p in FAMILY_PRESETS}
if "Pony V7" not in _seen_vals:
    FAMILY_PRESETS.append({
        "value": "Pony V7", "arch": "AuraFlow", "arch_family": "AuraFlow",
        "arch_key": "AuraFlow", "group": "AuraFlow / SD3 / 其它 DiT",
    })
# 排除纯在线标签里混进来的辅助非 LoRA 标签（Upscaler 等 local_supported 已标 False）
FAMILY_PRESETS = [p for p in FAMILY_PRESETS if p["value"] not in ("Upscaler", "Other")]

# 旧预设/历史标签值 -> 用于推断内部结构族的兼容别名（不改变用户手动输入的显示字符串）
LEGACY_FAMILY_TO_ARCH: dict[str, tuple[str, str | None]] = {
    "SDXL": ("SDXL", "SDXL"),
    "Flux.1": ("Flux.1", "Flux.1"),
    "Flux.2": ("Flux.2", "Flux.2"),
    "SD 2.x": ("SD2", "SD2"),
    "Qwen-Image": ("Qwen", "Qwen-Image"),
    "MOSS-Image": ("MOSS-Image", "MOSS-Image"),
    "MOSS-Image SFT": ("MOSS-Image", "MOSS-Image"),
    "MOSS-Image Base": ("MOSS-Image", "MOSS-Image"),
    "MOSS-Image Edit": ("MOSS-Image", "MOSS-Image"),
    "SDXL · Illustrious": ("SDXL", "SDXL"),
    "SDXL · Pony": ("SDXL", "SDXL"),
    "SDXL · NoobAI": ("SDXL", "SDXL"),
    "Kolors 可图": ("Kolors", None),
    "Krea 2 Raw": ("Krea 2", "Krea 2"),
}


def resolve_arch_for_family(label: str) -> tuple[str, str | None]:
    """根据任意官方标签/历史标签字符串解析内部 (arch_family, arch_key)。"""
    s = str(label or "").strip()
    if not s:
        return "未知架构", None
    if s in CIVITAI_IMAGE_CATALOG:
        info = CIVITAI_IMAGE_CATALOG[s]
        return info["arch_family"], info["arch_key"]
    if s in LEGACY_FAMILY_TO_ARCH:
        return LEGACY_FAMILY_TO_ARCH[s]
    hit = family_from_text(s, allow_short_qwen=True)
    if hit:
        return hit["arch_family"], hit["arch_key"]
    return s, None


def _pack(
    label: str,
    arch_family: str,
    arch_key: str | None,
    variant: str = "",
    evidence: str = "",
) -> dict[str, Any]:
    return {
        "base_family": label,
        "base_variant": variant,
        "arch_family": arch_family,
        "arch_key": arch_key,
        "evidence": evidence or label,
    }


# AI-Toolkit model.arch -> CivitAI 官方标签字符串（含注释中的特殊映射说明）
MODEL_ARCH_TO_OFFICIAL: dict[str, str] = {
    "anima": "Anima",
    "zimage": "ZImageBase",
    "zimage:turbo": "ZImageTurbo",
    "zimage_base": "ZImageBase",
    "zimage_edit": "ZImageBase",
    "flux2": "Flux.2 D",
    "flux2_klein_4b": "Flux.2 Klein 4B-base",
    "flux2_klein_9b": "Flux.2 Klein 9B-base",
    "flux3": "Flux.3 Klein-base",  # AI-Toolkit flux3 默认模型为 flux-3-image-klein-base
    "flux": "Flux.1 D",
    "flux1": "Flux.1 D",
    "flux_dev": "Flux.1 D",
    "flux_schnell": "Flux.1 S",
    "flux_kontext": "Flux.1 Kontext",
    "chroma": "Chroma",
    "chroma_radiance": "Chroma",
    "krea2": "Krea 2",
    "moss_image": "MOSS Image",
    "moss_image:base": "MOSS Image",
    "moss_image:edit": "MOSS Image",
    "moss_image:base_edit": "MOSS Image",
    "qwen_image": "Qwen",
    "qwen_image_edit": "Qwen",
    "qwen_image_edit_plus": "Qwen",
    "ernie_image": "Ernie",
    "hidream": "HiDream",
    "hidream_e1": "HiDream",
    "hidream_o1": "HiDream-O1",
    "boogu_image": "Boogu",
    "boogu_image_edit": "Boogu",
    "mageflow": "MageFlow",
    "mageflow_edit": "MageFlow",
    "fibo2": "Fibo 2.0",
    "sd1": "SD 1.5",
    "sdxl": "SDXL 1.0",
}

# 纯在线闭源图像 model.arch -> 官方标签（识别出来但不给本地训练区间）
MODEL_ARCH_ONLINE_ONLY: dict[str, str] = {
    "ideogram4": "Ideogram 4.0",
    "ideogram4.6": "Ideogram 4.6",
}


def _has_any(t: str, words: Iterable[str]) -> bool:
    return any(w in t for w in words)


def family_from_text(text: str, allow_short_qwen: bool = False) -> dict[str, Any] | None:
    """从文本（元数据字段值、文件名、model.arch、在线标签）识别底模家族。

    返回 base_family（严格官方标签原名）、arch_family（内部结构互通族）、arch_key。
    """
    raw = str(text or "").strip()
    if not raw:
        return None

    # 1. AI-Toolkit model.arch 精确字符串优先（含冒号变体）
    low_raw = raw.lower()
    if low_raw in MODEL_ARCH_TO_OFFICIAL:
        official = MODEL_ARCH_TO_OFFICIAL[low_raw]
        arch_f, arch_k = CIVITAI_IMAGE_CATALOG[official]["arch_family"], CIVITAI_IMAGE_CATALOG[official]["arch_key"]
        var = "Turbo" if "turbo" in low_raw else ""
        return _pack(official, arch_f, arch_k, var, f"model.arch={raw}")
    if low_raw in MODEL_ARCH_ONLINE_ONLY:
        official = MODEL_ARCH_ONLINE_ONLY[low_raw]
        return _pack(official, CIVITAI_IMAGE_CATALOG[official]["arch_family"], None, "OnlineOnly", f"model.arch={raw}（在线/特殊架构）")

    # 2. 若原文本就是 CivitAI 官方标签（精确匹配），直接返回官方映射（Qwen 受 allow_short_qwen 约束）
    if raw in CIVITAI_IMAGE_CATALOG and not (raw.lower() == "qwen" and not allow_short_qwen):
        info = CIVITAI_IMAGE_CATALOG[raw]
        return _pack(raw, info["arch_family"], info["arch_key"], "", f"官方底模标签 {raw}")

    compact = re.sub(r"[\s_\-\.]+", "", low_raw)
    # 注意 compact 会把 flux.2 变成 flux2，而文本的紧凑串也可能消除 .5 中的点（如 SD1.5 -> sd15），分别保留两套匹配
    nospace = re.sub(r"[\s_\-]+", "", low_raw)  # 保留小数点：qwen2.1 / anima2.9b / 3.8b 不会丢点

    # --- Krea 系（最高优先之一，防 Krea 2 与 FLUX.1 Krea 混淆） ---
    if "krea" in compact:
        if _has_any(compact, ("krea2", "krea2raw", "krea2turbo")) or re.search(r"krea[\s_\-]*2", low_raw):
            if "turbo" in compact or "lightning" in compact:
                return _pack("Krea 2 Turbo", "Krea 2", "Krea 2", "Turbo")
            if "raw" in compact and "krea2raw" in compact:
                # 保留旧有 Raw 细分提示（在 train_base 也会体现 Raw 基底）
                return _pack("Krea 2 Raw", "Krea 2", "Krea 2", "Raw")
            return _pack("Krea 2", "Krea 2", "Krea 2")
        if "flux" in compact or "krea" in compact:
            # Flux.1 Krea 衍生（flux1_krea / flux.1 krea / fluxkrea）
            return _pack("Flux.1 Krea", "Flux.1", "Flux.1", "Krea")

    # --- MOSS Image 系 ---
    if "moss" in compact:
        if "turbo" in compact:
            return _pack("MOSS Image Turbo", "MOSS-Image", "MOSS-Image", "Turbo")
        var = "Edit" if "edit" in compact else ("SFT" if "sft" in compact else "")
        return _pack("MOSS Image", "MOSS-Image", "MOSS-Image", var, "MOSS Image 关键词")

    # --- Anima 系（在通用 Flux/Qwen 之前；兼容 anima2.9b / anima-3.8b / pro52） ---
    if "anima" in compact or re.search(r"\banima\b", low_raw):
        # 3.8B / Pro52
        if re.search(r"3[\.\-_ ]?8b", low_raw) or "pro52" in compact or "52layer" in compact:
            return {
                **_pack("Anima", "Anima-3.8B", "Anima", "3.8B", "Anima 3.8B（52 块扩展布局）"),
                "block_layout": 52, "subnote": "52层",
            }
        # 2.9B
        if re.search(r"2[\.\-_ ]?9b", low_raw) or "pro40" in compact or "40layer" in compact:
            return {
                **_pack("Anima", "Anima-2.9B", "Anima", "2.9B", "Anima 2.9B（40 块扩展布局）"),
                "block_layout": 40, "subnote": "40层",
            }
        if "turbo" in compact or "distill" in compact:
            return {**_pack("Anima Turbo", "Anima", "Anima Turbo", "Turbo"), "block_layout": 28, "subnote": "28层"}
        # 注意 Anima 的文本编码器叫 Qwen3-0.6B，只要命中 Anima 就在这里返回，不会落入 Qwen 家族
        sub_var = "Aesthetic" if "aesthetic" in compact else ""
        return {**_pack("Anima", "Anima", "Anima", sub_var), "block_layout": 28, "subnote": "28层"}

    # --- Z-Image 全系 ---
    if "zimage" in compact or "zimageturbo" in compact or "zimagebase" in compact:
        if "turbo" in compact:
            return _pack("ZImageTurbo", "Z-Image", "Z-Image Turbo", "Turbo", "Z-Image Turbo 关键词")
        var = "Edit" if "edit" in compact else ("Omni" if "omni" in compact else "")
        return _pack("ZImageBase", "Z-Image", "Z-Image", var, "Z-Image Base / 标准版关键词")

    # --- Flux.3 Klein（在 Flux 宽泛匹配之前） ---
    if ("flux3" in compact or "flux3klein" in compact) and "klein" in compact:
        if "base" in compact:
            return _pack("Flux.3 Klein-base", "Flux.3 Klein", "Flux.3 Klein", "Base")
        return _pack("Flux.3 Klein", "Flux.3 Klein", "Flux.3 Klein")
    if compact in ("flux3", "flux3image"):
        return _pack("Flux.3", "Flux.3", None, "OnlineOnly")

    # --- Flux.2 Klein 与 Flux.2 D（在 Flux.1 之前，防 flux2_klein 被吞成 Flux.1 或 Flux.2） ---
    if "klein" in compact and ("flux" in compact or "4b" in compact or "9b" in compact or "f2" in compact):
        is_base = "base" in compact and "distilled" not in compact and "turbo" not in compact
        is_distill = "distilled" in compact or "distill" in compact
        if "9b" in compact:
            lbl = "Flux.2 Klein 9B-base" if (is_base and not is_distill) else "Flux.2 Klein 9B"
            return _pack(lbl, "Flux.2 Klein 9B", "Flux.2 Klein", "Base" if lbl.endswith("-base") else "")
        # 默认 4B（显式 4b 或泛称 klein 4b）
        lbl = "Flux.2 Klein 4B-base" if (is_base and not is_distill) else "Flux.2 Klein 4B"
        return _pack(lbl, "Flux.2 Klein 4B", "Flux.2 Klein", "Base" if lbl.endswith("-base") else "")

    # --- Pony V7 / AuraFlow（必须在 Pony 之前拦截！） ---
    if "auraflow" in compact or "aura" in compact and "flow" in compact:
        return _pack("AuraFlow", "AuraFlow", "AuraFlow")
    if "pony" in compact:
        if re.search(r"\bv7\b", low_raw) or re.search(r"\bv\s*7\b", low_raw) or "ponyv7" in compact or "pony7" in compact:
            return _pack("Pony V7", "AuraFlow", "AuraFlow", "V7", "Pony V7（AuraFlow DiT 架构，非 SDXL）")
        return _pack("Pony", "SDXL", "SDXL", "V6")

    # --- Qwen 系（区分 Qwen 一代 20B 官方标签 Qwen 与 Qwen 2.1 7B；防 TE Qwen3-VL 误判） ---
    is_qwen21 = bool(re.search(r"qwen[\s_\-\.]*2[\.\-_ ]?1", low_raw)) or "qwen21" in compact or "qwenimage21" in compact or "qwenimage2_1" in low_raw
    if is_qwen21:
        if "turbo" in compact or "lightning" in compact:
            return _pack("Qwen 2.1 Turbo", "Qwen 2.1", "Qwen 2.1", "Turbo")
        return _pack("Qwen 2.1", "Qwen 2.1", "Qwen 2.1")
    if re.search(r"qwen[\s_\-\.]*2(?![\.\d])", low_raw) and "image" not in compact:
        # Qwen 2（apiOnly 闭源标签），注意别误伤 Qwen2.5-VL 文本编码器
        if not re.search(r"qwen[\s_\-]*2[\.\-]5", low_raw):
            return _pack("Qwen 2", "Qwen 2", None, "OnlineOnly")
    # 明确排除纯文本编码器标识（如 Qwen3-VL-4B / Qwen3-8B / Qwen3-0.6B）
    is_qwen_te_only = bool(re.search(r"qwen[\s_\-]*3", low_raw)) and ("vl" in compact or "text" in compact or re.search(r"qwen3[\s_\-]*(0\.6|4b|8b|32b)", low_raw))
    if not is_qwen_te_only:
        if "qwenimage" in compact or ("qwen" in compact and "image" in compact):
            var = "Edit" if "edit" in compact else ""
            return _pack("Qwen", "Qwen", "Qwen-Image", var, "Qwen-Image 关键词 → 官方标签 Qwen")
        if allow_short_qwen and low_raw.strip() in ("qwen", "qwen-20b"):
            return _pack("Qwen", "Qwen", "Qwen-Image", "", "CivitAI 官方标签 Qwen")

    # --- 其它已注册本地训练生图 DiT（AI-Toolkit arch 同款关键词） ---
    if "ernie" in compact:
        if "turbo" in compact or "lightning" in compact:
            return _pack("Ernie Turbo", "ERNIE-Image", "Ernie", "Turbo")
        return _pack("Ernie", "ERNIE-Image", "Ernie")
    if "hidream" in compact:
        if "o1" in compact:
            return _pack("HiDream-O1", "HiDream-O1", "HiDream-O1", "O1")
        return _pack("HiDream", "HiDream", "HiDream")
    if "boogu" in compact:
        return _pack("Boogu Turbo" if "turbo" in compact else "Boogu", "Boogu", "Boogu", "Turbo" if "turbo" in compact else "")
    if "mageflow" in compact or "mage-flow" in low_raw or "mage_flow" in low_raw:
        return _pack("MageFlow Turbo" if "turbo" in compact else "MageFlow", "MageFlow", "MageFlow", "Turbo" if "turbo" in compact else "")
    if "fibo" in compact:
        return _pack("Fibo 2.0 Turbo" if "turbo" in compact else "Fibo 2.0", "Fibo 2.0", "Fibo 2.0", "Turbo" if "turbo" in compact else "")
    if re.search(r"\blens\b", low_raw) and ("turbo" in compact or "lora" in compact or low_raw == "lens"):
        return _pack("Lens Turbo" if "turbo" in compact else "Lens", "Lens", None)

    # --- Illustrious / NoobAI ---
    if "illustrious" in compact:
        return _pack("Illustrious", "SDXL", "SDXL")
    if "noobai" in compact or "noob" in compact and "xl" in compact:
        return _pack("NoobAI", "SDXL", "SDXL")

    # --- Flux.1 系（含 Chroma） ---
    if "chroma" in compact:
        return _pack("Chroma", "Flux.1", "Flux.1")
    if "flux" in compact or re.search(r"\bf1\b", compact):
        if "kontext" in compact:
            return _pack("Flux.1 Kontext", "Flux.1", "Flux.1", "Kontext")
        if "schnell" in compact or "flux1s" in compact:
            return _pack("Flux.1 S", "Flux.1", "Flux.1", "Schnell")
        return _pack("Flux.1 D", "Flux.1", "Flux.1")

    # --- SD3 / SD 3.5 ---
    if "sd3" in compact or "sd35" in compact or "stable diffusion 3" in low_raw or "stable-diffusion-3" in low_raw or re.search(r"\bsd[\s_\-]?3", low_raw):
        if "medium" in compact or "3.5m" in low_raw:
            return _pack("SD 3.5 Medium", "SD3 Medium", "SD3")
        if "turbo" in compact:
            return _pack("SD 3.5 Large Turbo", "SD3", "SD3")
        if "large" in compact or "sd35" in compact or "3.5" in low_raw:
            return _pack("SD 3.5 Large" if "large" in compact else "SD 3.5", "SD3", "SD3")
        return _pack("SD 3", "SD3", "SD3")

    # --- SDXL ---
    if "sdxl" in compact or "sd_xl" in low_raw or "stable diffusion xl" in low_raw or "sdxl_base" in low_raw:
        if "turbo" in compact:
            return _pack("SDXL Turbo", "SDXL", "SDXL")
        if "lightning" in compact:
            return _pack("SDXL Lightning", "SDXL", "SDXL")
        if "hyper" in compact:
            return _pack("SDXL Hyper", "SDXL", "SDXL")
        if "lcm" in compact:
            return _pack("SDXL 1.0 LCM", "SDXL", "SDXL")
        if "distilled" in compact:
            return _pack("SDXL Distilled", "SDXL", "SDXL")
        if "0.9" in low_raw or "sdxl0_9" in low_raw:
            return _pack("SDXL 0.9", "SDXL", "SDXL")
        return _pack("SDXL 1.0", "SDXL", "SDXL")

    # --- SD 1.x / 2.x ---
    if "sd15" in compact or "sd14" in compact or "sd21" in compact or "sd20" in compact or re.search(r"sd[\s_\-]*[12][\._][0-9]", low_raw) or "sd_v1" in low_raw or "sd_v2" in low_raw or re.search(r"\bsd\s?[12](?:\s|$)", low_raw):
        if compact.startswith("sd2") or "sd21" in compact or "sd20" in compact or re.search(r"sd[\s_\-]*2", low_raw):
            if "unclip" in compact:
                return _pack("SD 2.1 Unclip", "SD2", "SD2")
            if "768" in compact:
                return _pack("SD 2.1 768" if "2.1" in low_raw else "SD 2.0 768", "SD2", "SD2")
            return _pack("SD 2.1" if ("2.1" in low_raw or "sd21" in compact) else "SD 2.0", "SD2", "SD2")
        if "1.4" in low_raw or "sd14" in compact or "v1_4" in low_raw:
            return _pack("SD 1.4", "SD1", "SD1")
        if "lcm" in compact:
            return _pack("SD 1.5 LCM", "SD1", "SD1")
        if "hyper" in compact:
            return _pack("SD 1.5 Hyper", "SD1", "SD1")
        return _pack("SD 1.5", "SD1", "SD1")

    # --- 其它本地生图标签文本映射 ---
    if "kolors" in compact or "可图" in raw:
        return _pack("Kolors", "Kolors", None)
    if "lumina" in compact:
        return _pack("Lumina", "Lumina", None)
    if "pixart" in compact:
        return _pack("PixArt E" if re.search(r"pixart[\s_\-]*e", low_raw) else "PixArt a", "PixArt", None)
    if "hunyuan" in compact and "video" not in compact:
        return _pack("Hunyuan 1", "Hunyuan-DiT", None)
    if "playground" in compact and ("v2" in compact or "2" in compact):
        return _pack("Playground v2", "Playground v2", None)
    if "stablecascade" in compact or ("cascade" in compact and "stable" in compact):
        return _pack("Stable Cascade", "Stable Cascade", None)

    # 纯在线图像标签的模糊文本匹配（仅原样映射，不给训练区间）
    for official_key, info in CIVITAI_IMAGE_CATALOG.items():
        if not info["local_supported"] and low_raw == official_key.lower():
            return _pack(official_key, info["arch_family"], None, "OnlineOnly")

    return None


# ---------------- 结构统计 → 底模家族候选 ----------------

def _is_anima_keys(low_keys: list[str], block_stats: dict[str, Any]) -> bool:
    """判断张量键是否为 Anima / Cosmos-Predict2 结构（区别于 SD/Flux 等）。"""
    if block_stats.get("is_lllite"):
        return True
    if block_stats.get("has_output_proj") and not block_stats.get("double_blocks_max", -1) >= 0:
        # output_proj 是 Anima/Cosmos 特征命名；SD 用 to_out.0，Flux 用 to_out.0 或 linear2
        if block_stats.get("dit_blocks_max", -1) >= 0 or block_stats.get("has_self_cross_attn"):
            return True
    # 有 self_attn 与 cross_attn 且 mlp.layer1/layer2，非 UNet down_blocks
    if block_stats.get("has_mlp_layer12") and block_stats.get("dit_blocks_max", -1) >= 0 and not block_stats.get("has_input_blocks"):
        return True
    return False


def _anima_hit_from_layout(
    layout_blocks: int,
    text_turbo: bool,
    evidence: str,
) -> dict[str, Any]:
    if layout_blocks >= 52:
        return {
            **_pack("Anima", "Anima-3.8B", "Anima", "3.8B", evidence),
            "display_subnote": "52层",
            "block_layout": 52,
        }
    if layout_blocks >= 40:
        return {
            **_pack("Anima", "Anima-2.9B", "Anima", "2.9B", evidence),
            "display_subnote": "40层",
            "block_layout": 40,
        }
    lbl = "Anima Turbo" if text_turbo else "Anima"
    akey = "Anima Turbo" if text_turbo else "Anima"
    return {
        **_pack(lbl, "Anima", akey, "Turbo" if text_turbo else "", evidence),
        "display_subnote": "28层",
        "block_layout": 28,
    }


def _is_anima_turbo_text(texts: Iterable[str]) -> bool:
    for t in texts:
        s = str(t or "").lower()
        if "anima" in s and ("turbo" in s or "distill" in s):
            return True
    return False


def _is_base_variant_text(texts: Iterable[str]) -> bool:
    for t in texts:
        s = str(t or "").lower()
        if "base" in s and "base_model" not in s and "base_model_version" not in s and "base_model_hash" not in s:
            return True
    return False


def _detect_klein_struct(block_stats: dict[str, Any], hint_texts: list[str], meta: dict[str, Any]) -> dict[str, Any] | None:
    """按 double_blocks / single_blocks 块索引与 hidden 宽度识别 Flux.2 Klein 4B/9B 与 Flux.2 D。

    黄金判据：必须存在 Flux.2 独有的全局调制键（double_stream_modulation / single_stream_modulation），
    或文本/元数据明确含 klein / flux2，避免把只训练了前几个块的普通 Flux.1 LoRA 误判成 Klein 4B。
    """
    dmax = block_stats.get("double_blocks_max", -1)
    smax = block_stats.get("single_blocks_max", -1)
    hidden = block_stats.get("hidden_width", 0)
    joined = " ".join(str(x or "") for x in hint_texts).lower()
    has_flux2_mod = bool(block_stats.get("has_flux2_modulation"))
    has_klein_text = "klein" in joined
    has_flux2_text = bool(re.search(r"flux[\s_\-\.]?2", joined)) and "klein" not in joined

    if dmax < 0 and smax < 0:
        return None
    if not (has_flux2_mod or has_klein_text or has_flux2_text):
        return None

    is_base = False
    for src in (joined, str(meta.get("model.arch") or "").lower()):
        if "base" in src and "distilled" not in src and "turbo" not in src:
            is_base = True
    # model.arch = flux2_klein_4b 官方默认底模为 base 版（flux-2-klein-base-4b）
    ma = str(block_stats.get("model_arch") or meta.get("model.arch") or meta.get("model_arch") or "").lower()
    if ma in ("flux2_klein_4b", "flux2_klein_9b") and "distilled" not in joined and "turbo" not in joined:
        is_base = True

    # Klein 4B：hidden 3072（且非 Flux.1 19+38 完整块布局），或块数上限匹配 4+19
    if has_klein_text or has_flux2_mod:
        if "9b" in compact_lower(joined):
            is_base_9 = is_base and has_klein_text
            lbl = "Flux.2 Klein 9B-base" if (is_base_9 or (not has_klein_text and is_base)) else "Flux.2 Klein 9B"
            # 若纯宽度证据（4096）且无 base/distill 标记，默认主标签
            if hidden == 4096 and not is_base:
                lbl = "Flux.2 Klein 9B"
            return {
                **_pack(lbl, "Flux.2 Klein 9B", "Flux.2 Klein", "Base" if lbl.endswith("-base") else ""),
                "block_note": f"实测双流块至 {dmax}、单流块至 {smax}、宽度 {hidden or '未知'} → Klein 9B（8 双流 + 24 单流块）",
            }
        if hidden == 4096 and (dmax >= 0 or smax >= 0):
            lbl = "Flux.2 Klein 9B-base" if is_base else "Flux.2 Klein 9B"
            return {
                **_pack(lbl, "Flux.2 Klein 9B", "Flux.2 Klein", "Base" if is_base else ""),
                "block_note": f"双流/单流注意力输入宽度 4096（Klein 9B hidden 4096）→ Klein 9B（8+24 块）",
            }
        if hidden == 3072:
            # 若是 Flux.1 明确文本（非 klein）且无 flux2 调制键，不判 Klein
            if not (has_flux2_mod or has_klein_text):
                return None
            lbl = "Flux.2 Klein 4B-base" if is_base else "Flux.2 Klein 4B"
            return {
                **_pack(lbl, "Flux.2 Klein 4B", "Flux.2 Klein", "Base" if lbl.endswith("-base") else ""),
                "block_note": f"实测双流块至 {dmax}、单流块至 {smax}、宽度 3072（Klein 4B hidden 3072）→ Klein 4B（5 双流 + 20 单流块）",
            }
        if dmax <= 4 and 17 <= smax <= 19 and has_klein_text:
            lbl = "Flux.2 Klein 4B-base" if is_base else "Flux.2 Klein 4B"
            return {**_pack(lbl, "Flux.2 Klein 4B", "Flux.2 Klein"), "block_note": f"块索引 double={dmax}, single={smax} 对应 Klein 4B（5+20）"}

    if has_flux2_mod or has_flux2_text:
        if hidden == 6144 or smax >= 40:
            return _pack("Flux.2 D", "Flux.2", "Flux.2", "", f"含 Flux.2 全局调制特征、宽度 {hidden} / 单流块至 {smax} → Flux.2 D（8 双流 + 48 单流块）")
        # Flux.2 系但宽度不足以区分 Klein 时：若有 klein 字样归 Klein，否则 Flux.2 D
        if has_klein_text and (smax <= 23 or dmax <= 4):
            lbl = "Flux.2 Klein 4B" if ("4b" in compact_lower(joined) or smax <= 19) else "Flux.2 Klein 9B"
            af = "Flux.2 Klein 4B" if lbl.endswith("4B") else "Flux.2 Klein 9B"
            return _pack(lbl, af, "Flux.2 Klein")
        if has_flux2_mod:
            return _pack("Flux.2 D", "Flux.2", "Flux.2")
    return None


def compact_lower(s: str) -> str:
    return re.sub(r"[\s_\-\.]+", "", str(s or "").lower())


def has_flux2_text_or_mod(bstats: dict[str, Any], texts: list[str]) -> bool:
    if bstats.get("has_flux2_modulation"):
        return True
    return bool(re.search(r"flux[\s_\-\.]?2", " ".join(str(t or "") for t in texts).lower()))


def identify_base_profile(
    keys: Iterable[str] | dict[str, Any],
    meta: dict[str, Any],
    online_card: dict[str, Any] | None = None,
    manual_family: str | None = None,
    extra_text: str = "",
    config_text: str = "",
    file_path: str = "",
    block_stats: dict[str, Any] | None = None,
    config_hints: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """综合张量块数、内嵌元数据、旁车配置、在线标签与文件名识别底模家族。

    兼容两种调用方式：keys 可传张量名可迭代对象或 {name: info} 字典；
    config_hints 为 get_config_hints 输出的字典（含 model_arch、base_model 等）。
    """
    bstats = dict(block_stats or {})
    cfg_h = config_hints or {}
    if cfg_h.get("model_arch") and not bstats.get("model_arch"):
        bstats["model_arch"] = str(cfg_h.get("model_arch") or "")
    if not extra_text:
        extra_text = " ".join(str(cfg_h.get(k) or "") for k in ("model_arch", "base_model", "arch_module_hint") if cfg_h.get(k))
    all_keys = [str(k) for k in (keys.keys() if isinstance(keys, dict) else keys)]
    low_keys = [k.lower() for k in all_keys]
    fname = str(file_path or "").replace("\\", "/").split("/")[-1]
    texts = [
        str(meta.get("ss_base_model_version") or ""),
        str(meta.get("modelspec.architecture") or ""),
        str(meta.get("ss_sd_model_name") or ""),
        str(meta.get("model_name") or ""),
        str(meta.get("ss_base_model_name") or ""),
        str(extra_text or ""),
        str(config_text or ""),
        fname,
    ]

    def _mk_out(
        label: str,
        arch_f: str,
        arch_key: str | None,
        conf: str,
        evs: list[str],
        manual: bool = False,
        subnote: str = "",
        variant: str = "",
        stated_base: str = "",
    ) -> dict[str, Any]:
        online_base = str((online_card or {}).get("base_model") or "").strip()
        return {
            "base_family": label,
            "base_variant": variant,
            "base_arch_family": arch_f,   # 兼容旧字段
            "arch_family": arch_f,        # 标准内部结构互通族
            "arch_key": arch_key,         # 参考区间键
            "profile_id": arch_key or "",
            "profile_id": arch_key or "",
            "base_confidence": conf,
            "base_evidence": evs,
            "base_consistent_note": "",
            "stated_base": stated_base,
            "stated_sd_file": str(meta.get("ss_sd_model_name") or ""),
            "manual_override": manual,
            "display_subnote": subnote,
            "patch_kind": bstats.get("patch_kind", ""),
            "block_layout": bstats.get("anima_layout_blocks") if arch_f.startswith("Anima") else None,
        }

    # 0. 手动指定优先：显示值尊重用户所选/输入字符串（下拉预设全是官方名），内部 arch 自动映射
    if manual_family and str(manual_family).strip():
        mf = str(manual_family).strip()
        af, ak = resolve_arch_for_family(mf)
        sub = ""
        # 若本地实测有 Anima 层数块索引，附属层数提示依然有价值
        dit_max = bstats.get("dit_blocks_max", -1)
        if af.startswith("Anima"):
            if dit_max >= 40 or bstats.get("anima_layout_blocks", 0) >= 52:
                sub = "52层"
            elif dit_max >= 28 or bstats.get("anima_layout_blocks", 0) == 40:
                sub = "40层"
            elif dit_max > 0 or bstats.get("anima_layout_blocks", 0) == 28:
                sub = "28层"
        return _mk_out(mf, af, ak, "stated", ["用户手动指定底模家族（本地记忆覆盖）"], manual=True, subnote=sub)

    online_base = str((online_card or {}).get("base_model") or "").strip()
    model_arch_cfg = str(bstats.get("model_arch") or "")
    # model_arch 也可从 meta 直接拿（AI-Toolkit 内嵌或调用方传入）
    if not model_arch_cfg:
        model_arch_cfg = str(meta.get("model.arch") or meta.get("model_arch") or "")
    stated_version = str(meta.get("ss_base_model_version") or "")
    arch_spec = str(meta.get("modelspec.architecture") or "")

    # 1. Anima LLLite 模型补丁优先识别（非标准 LoRA，文件小，走 ModelPatchLoader）
    fname_ll = fname.lower()
    is_lllite = bool(bstats.get("is_lllite")) or "lllite" in fname_ll or any("lllite" in k for k in low_keys)
    if is_lllite:
        sub_evs = ["识别为 Anima LLLite 控制补丁（kohya ControlNet-LLLite），非标准低秩 LoRA"]
        if "lllite" in fname_ll:
            sub_evs.append(f"文件名含 lllite：{fname}")
        sub_evs.append("加载位置：ComfyUI/models/model_patches/（Load Model Patch 节点）")
        sub_evs.append("LoRA 权重键结构与 28 块 Anima 主干对应，徽章归属官方标签 Anima")
        return _mk_out("Anima", "Anima", "Anima", "high", sub_evs, subnote="LLLite", variant="LLLite")

    # 文本中是否提到 anima 及其 turbo/2.9B/3.8B 细分
    text_blob = " ".join(t for t in texts if t).lower()
    is_anima_turbo = _is_anima_turbo_text(texts)
    explicit_anima_variant_hit = None
    for t in texts:
        if t and "anima" in str(t).lower():
            h = family_from_text(str(t), allow_short_qwen=True)
            if h and h.get("arch_family", "").startswith("Anima") and h.get("block_layout") in (40, 52):
                explicit_anima_variant_hit = h
                break

    # 2. 结构级硬证据：Anima 张量布局（output_proj / mlp.layer1 等）或文本明确 anima + 实测块索引
    dit_max = bstats.get("dit_blocks_max", -1)
    struct_anima = _is_anima_keys(low_keys, bstats)
    text_anima = "anima" in text_blob

    if struct_anima or text_anima:
        # 先决定实测块数对应的层数布局（只把「覆盖到索引>=28」视为已实测超出 28 块范围）
        measured_layout = None
        exceeded_28 = dit_max >= 28
        if dit_max >= 40:
            measured_layout = 52
        elif dit_max >= 28:
            measured_layout = 40

        if measured_layout in (40, 52):
            # 若文本明确写了更大变体（如 3.8B）而实测只到 40 块，按用户拍板「实测覆盖到新增块即反映实测」仍以实测为主
            label = "Anima Turbo" if is_anima_turbo else "Anima"
            arch_f = "Anima-2.9B" if measured_layout == 40 else "Anima-3.8B"
            akey = "Anima Turbo" if is_anima_turbo else "Anima"
            layout_txt = "40 块（对应 2.9B 层扩展布局）" if measured_layout == 40 else "52 块（对应 3.8B / Pro52 扩展布局）"
            evs = [
                f"张量实测 DiT 最大块索引 {dit_max}（布局达 {layout_txt}），内部结构族定为 {arch_f}（与 28 块不互通）",
            ]
            if stated_version:
                evs.append(f"内嵌 ss_base_model_version 记录为「{stated_version}」，层数以实测块索引为准")
            elif online_base:
                evs.append(f"在线标签记录为「{online_base}」，层数以实测块索引为准")
            return _mk_out(label, arch_f, akey, "high", evs, subnote=f"{measured_layout}层", variant="2.9B" if measured_layout == 40 else "3.8B", stated_base=stated_version or model_arch_cfg)

        # 未覆盖到第 28 块索引之后（dit_max < 28 或无块索引）
        # 若文本明确标了 2.9B / 3.8B（例如只训练了前部块的特调变体 LoRA），按文本变体并如实注明实测覆盖范围
        if explicit_anima_variant_hit and not exceeded_28:
            lbl = explicit_anima_variant_hit["base_family"]
            af = explicit_anima_variant_hit["arch_family"]
            sub = explicit_anima_variant_hit.get("subnote", "")
            layout_n = explicit_anima_variant_hit.get("block_layout", 28)
            evs = [f"文本/元数据明确标明 {explicit_anima_variant_hit['evidence']}"]
            if dit_max >= 0:
                evs.append(f"张量实测覆盖 DiT 块索引至 {dit_max}（共覆盖 {bstats.get('dit_blocks_count', 0)} 个不同块，未超出 {layout_n} 块完整范围，按声明变体归类）")
            else:
                evs.append(f"未从张量键解析出 DiT 块索引，依据文本标识判定层数布局")
            return _mk_out(lbl, af, "Anima", "high" if (dit_max >= 0 or struct_anima) else "medium", evs, subnote=sub, variant=explicit_anima_variant_hit.get("base_variant", ""))

        label = "Anima Turbo" if is_anima_turbo else "Anima"
        akey = "Anima Turbo" if is_anima_turbo else "Anima"
        evs = []
        if struct_anima:
            evs.append("张量含 Anima/Cosmos 特征子层（self_attn/cross_attn 下 output_proj、q/k/v_proj 或 mlp.layer1/layer2）")
        if dit_max >= 0:
            evs.append(f"实测 DiT 块索引 0~{dit_max}（未覆盖 28 块之后的扩展块），对应官方 28 块布局")
        if stated_version:
            evs.append(f"内嵌 ss_base_model_version = {stated_version}")
        if is_anima_turbo:
            evs.append("名称/元数据含 turbo 标识，对应官方 Anima Turbo（蒸馏加速版）")
        if online_base and online_base.lower().startswith("anima"):
            evs.append(f"CivitAI 在线底模标签：{online_base}")
        return _mk_out(label, "Anima", akey, "high" if (struct_anima or dit_max >= 0) else "medium", evs, subnote="28层" if (dit_max >= 0 or struct_anima) else "", stated_base=stated_version or model_arch_cfg)

    # 3. model.arch（旁车配置中显式声明的框架架构标识）优先
    arch_text_hit = None
    if model_arch_cfg:
        arch_text_hit = family_from_text(model_arch_cfg, allow_short_qwen=True)
        # 若 model.arch 只写了 anima / flux2 等泛值，但张量实测能细分 Klein 4B/9B，则继续往下用结构细分
        if model_arch_cfg.lower().startswith("klein"):
            arch_text_hit = None

    # 4. 内嵌版本字段（ss_base_model_version / modelspec.architecture）
    stated_hit = None
    stated_label = ""
    for st in (stated_version, arch_spec):
        if not st:
            continue
        h = family_from_text(st, allow_short_qwen=True)
        if h:
            stated_hit = h
            stated_label = st
            break

    # 5. 结构指纹（Klein 4B / 9B / Flux.2 D、Z-Image、Krea 2、MOSS、Flux.1、SD3 等）
    struct_hit = None
    struct_ev = ""

    klein_struct = _detect_klein_struct(bstats, texts, meta)
    if klein_struct:
        # 若文本明确标注了 Klein 的具体规格（如 klein-9b）而纯索引模糊匹配不一致，文本精确规格优先
        txt_klein_hit = None
        for t in (fname, stated_version, extra_text, model_arch_cfg):
            if t and "klein" in str(t).lower():
                hk = family_from_text(str(t))
                if hk and hk["arch_family"].startswith("Flux.2 Klein"):
                    txt_klein_hit = hk
                    break
        if txt_klein_hit:
            # 宽度冲突检查：如果 hidden=4096 而文本写 4b，信宽度并给提示；一般一致时合并证据
            if not (bstats.get("hidden_width") == 4096 and txt_klein_hit["arch_family"] == "Flux.2 Klein 4B"):
                klein_struct = {**txt_klein_hit, "block_note": f"文件名/配置标识 {txt_klein_hit['evidence']}；{klein_struct.get('block_note', '块结构匹配 Flux.2 单双流 DiT')}"}
        struct_hit = klein_struct
        struct_ev = klein_struct.get("block_note") or "Flux.2 双流/单流块结构匹配"

    # Z-Image 张量结构：noise_refiner / context_refiner 或 layers.<n> + w1/w2/w3 / 宽度 3840
    if struct_hit is None:
        is_zimage_struct = bool(bstats.get("has_zimage_refiner")) or (
            bstats.get("has_w123_ffn") and (bstats.get("hidden_width") == 3840 or bstats.get("max_in_dim_2560"))
        )
        if is_zimage_struct:
            txt_z = None
            for t in (stated_version, model_arch_cfg, fname, extra_text):
                if t and "zimage" in str(t).lower().replace("-", "").replace("_", ""):
                    txt_z = family_from_text(str(t))
                    break
            is_turbo = (txt_z and txt_z["base_family"] == "ZImageTurbo") or "turbo" in fname.lower()
            lbl = "ZImageTurbo" if is_turbo else "ZImageBase"
            akey = "Z-Image Turbo" if is_turbo else "Z-Image"
            ev = "张量含 Z-Image S3-DiT 特征（noise_refiner/context_refiner 或 w1/w2/w3 SwiGLU 与 3840 隐藏宽）"
            struct_hit = _pack(lbl, "Z-Image", akey, "Turbo" if is_turbo else "", ev)
            struct_ev = ev

    # 兼容原有 krea2 / moss / sd3 / flux1 及 SD1 / SDXL 结构特征
    if struct_hit is None and low_keys:
        has_double = any("double_blocks" in k for k in low_keys)
        has_single = any("single_blocks" in k for k in low_keys)
        has_joint = any("joint_blocks" in k for k in low_keys)
        has_tx = any("txtmlp" in k or "tmlp" in k for k in low_keys)
        has_moss_ffn = bool(bstats.get("has_moss_ffn")) or any("ffn_up_gate" in k for k in low_keys)
        if has_double and not bstats.get("has_flux2_modulation"):
            if not has_tx:
                struct_hit = _pack("Flux.1 D", "Flux.1", "Flux.1")
                struct_ev = "含 double_blocks 双流块（无 Flux.2 全局调制与 Krea2 txtmlp）→ Flux.1 结构族"
        if struct_hit is None and has_double and has_flux2_text_or_mod(bstats, texts):
            struct_hit = _pack("Flux.2 D", "Flux.2", "Flux.2")
            struct_ev = "含 Flux.2 调制结构（未达到 Klein 块数/宽度特征）→ Flux.2 D"
        if struct_hit is None and has_joint:
            struct_hit = _pack("SD 3", "SD3", "SD3")
            struct_ev = "含 SD3/3.5 特征 joint_blocks 键"
        if struct_hit is None and (bstats.get("has_krea2_tmlp") or (has_tx and not has_double)):
            struct_hit = _pack("Krea 2", "Krea 2", "Krea 2")
            struct_ev = "含 Krea 2 特有 tmlp/txtmlp/tproj 调制投影且无 double_blocks"
        if struct_hit is None and has_moss_ffn:
            struct_hit = _pack("MOSS Image", "MOSS-Image", "MOSS-Image")
            struct_ev = "含 MOSS Image 特有 ffn_up_gate / ffn_down 键"
        # SD UNet 结构（无 DiT 特征时）：te2 / cross_dim=2048 → SDXL；cross_dim=768 且 UNet 键 → SD 1.5
        if struct_hit is None and not has_double and not has_single and not has_joint:
            has_unet = any(k.startswith("lora_unet") or "input_blocks" in k or "down_blocks" in k for k in low_keys)
            has_te2 = any("lora_te2" in k or "text_encoder_2" in k or "conditioner.embedders.1" in k for k in low_keys)
            cross_dims = bstats.get("cross_dims") or {}
            has_2048_ctx = False
            has_768_ctx = False
            if isinstance(cross_dims, dict):
                has_2048_ctx = str(2048) in cross_dims or 2048 in cross_dims
                has_768_ctx = str(768) in cross_dims or 768 in cross_dims
            else:
                try:
                    vals = [int(x[0]) for x in cross_dims]
                    has_2048_ctx = 2048 in vals
                    has_768_ctx = 768 in vals
                except Exception:
                    pass
            if has_unet and (has_te2 or has_2048_ctx):
                struct_hit = _pack("SDXL 1.0", "SDXL", "SDXL")
                struct_ev = "UNet 含双文本编码器特征（te2 / 2048 交叉注意力维度）→ SDXL"
            elif has_unet and has_768_ctx and not has_te2:
                struct_hit = _pack("SD 1.5", "SD1", "SD1")
                struct_ev = "UNet 交叉注意力输入宽度 768（SD 1.x CLIP 文本特征维度）→ SD 1.5"

    # 6. 旁车 config_text（非 model.arch 的其它底模路径字段）
    config_hit = None
    if config_text:
        for line in str(config_text).splitlines():
            if any(w in line.lower() for w in ("pretrained_model_name_or_path", "base_model", "checkpoint", "name_or_path", "model_path")):
                h = family_from_text(line)
                if h and h.get("arch_key"):
                    config_hit = h
                    break

    # 7. 文件名 / 额外文本匹配（注意防 TE 干扰）
    file_hits: list[tuple[dict[str, Any], str]] = []
    for label_src, src_kind in ((fname, "文件名"), (extra_text, "附加线索")):
        h = family_from_text(label_src, allow_short_qwen=False)
        if h and h.get("arch_family"):
            # 排除纯 OnlineOnly 或语义极弱的误匹配
            file_hits.append((h, src_kind))

    # ---------- 决策合并 ----------
    evs: list[str] = []
    final_label = ""
    final_af = ""
    final_ak: str | None = None
    conf = "medium"
    subnote = ""
    variant = ""

    # 7.1 结构硬证据（Anima 已在上面处理，这里处理 Klein / Z-Image 等）
    if struct_hit and struct_hit["arch_family"].startswith(("Flux.2 Klein", "Z-Image")):
        # 内嵌 stated_version 若明确指向另一个非 Klein/Z-Image 家族，提示冲突并以内嵌精确值/结构宽度权衡
        chosen = struct_hit
        if stated_hit and stated_hit["arch_family"] != struct_hit["arch_family"]:
            # 若内嵌明确写了 klein 9b 等具体版本，与结构大体同族；若内嵌完全不同（如 sdxl），以结构硬证据为主并注明
            evs.append(f"注意：内嵌 ss_base_model_version 记录为「{stated_label}」，与张量结构特征不一致，已优先参考实测张量结构")
            if stated_hit["arch_family"].startswith(("Flux.2", "Flux.1")) and struct_hit["arch_family"].startswith("Flux.2 Klein"):
                # 例如内嵌只写 flux2 而实测是 Klein，采用 Klein 细分
                pass
        final_label = chosen["base_family"]
        final_af = chosen["arch_family"]
        final_ak = chosen["arch_key"]
        variant = chosen.get("base_variant", "")
        conf = "high"
        evs.append(chosen.get("block_note") or struct_ev)

    # 7.2 内嵌精确版本字段优先（除了与上面结构硬冲突的情况）
    if not final_label and stated_hit:
        final_label = stated_hit["base_family"]
        final_af = stated_hit["arch_family"]
        final_ak = stated_hit["arch_key"]
        variant = stated_hit.get("base_variant", "")
        subnote = stated_hit.get("subnote") or subnote
        conf = "high"
        evs.append(f"内嵌底模版本字段标明：{stated_label} → 官方标签 {final_label}（结构族 {final_af}）")
    # 若内嵌字段未命中但元数据里有 model.arch 字段（部分工具直接写在内嵌 __metadata__ 里）
    meta_ma = str(meta.get("model.arch") or meta.get("model_arch") or "")
    if not final_label and meta_ma:
        mh = family_from_text(meta_ma, allow_short_qwen=True)
        if mh:
            final_label = mh["base_family"]
            final_af = mh["arch_family"]
            final_ak = mh["arch_key"]
            conf = "high"
            evs.append(f"内嵌/配置 model.arch = {meta_ma} → 官方标签 {final_label}")

    # 7.3 旁车 model.arch
    if not final_label and arch_text_hit and arch_text_hit.get("arch_family"):
        final_label = arch_text_hit["base_family"]
        final_af = arch_text_hit["arch_family"]
        final_ak = arch_text_hit["arch_key"]
        conf = "high" if arch_text_hit.get("arch_key") else "medium"
        evs.append(f"旁车训练配置 model.arch = {model_arch_cfg} → 官方标签 {final_label}")

    # 7.4 高特异性结构指纹（Krea 2 / MOSS / SD3 等；泛 Flux.1 D 结构仅作兜底，避免盖过文件名里的 Flux.1 Krea 等细分）
    if not final_label and struct_hit and struct_hit["base_family"] != "Flux.1 D":
        final_label = struct_hit["base_family"]
        final_af = struct_hit["arch_family"]
        final_ak = struct_hit["arch_key"]
        conf = "high"
        evs.append(struct_ev)

    # 7.5 在线卡片官方 baseModel：若存在且与本地无冲突，直接原样采用官方字符串显示！
    if online_base:
        o_hit = family_from_text(online_base, allow_short_qwen=True)
        if final_label:
            # 比较结构族是否兼容
            same_arch = o_hit and (o_hit["arch_family"] == final_af or (final_af.startswith("Anima") and o_hit["arch_family"].startswith("Anima")))
            # Flux.1 vs Flux.1 D 同结构
            if same_arch:
                # 若本地是 Anima 已带 28/40/52 层小灰字，保留显示 subnote，显示文字用在线官方字符串（如 Anima Turbo）
                if final_af.startswith("Anima") and online_base.lower().startswith("anima"):
                    final_label = online_base
                    final_ak = o_hit["arch_key"] or final_ak
                    evs.append(f"CivitAI 在线官方标签：{online_base}（与本地识别一致）")
                elif o_hit["base_family"] != final_label and online_base == o_hit["base_family"]:
                    # 采用在线官方标签（如在线标 Illustrious，本地只识别到 SDXL 1.0，在线标签更精准地指明 SDXL 特调家族）
                    if final_af in ("SDXL", "SD1", "Flux.1") or online_base in CIVITAI_IMAGE_CATALOG:
                        final_label = online_base
                        final_af = o_hit["arch_family"]
                        final_ak = o_hit["arch_key"]
                        evs.append(f"CivitAI 在线官方标签：{online_base}（结构族 {final_af}）")
            else:
                # 冲突：内嵌明确写 sdxl_base_v1 而在线标 Pony V7（AuraFlow）等，给提示并优先本地内嵌结构
                stated_strict = stated_version.lower() if stated_version else ""
                local_trustworthy = bool(stated_strict) and not any(w in stated_strict for w in ("unknown", "other"))
                if local_trustworthy and not (final_af == "AuraFlow" and o_hit and o_hit["arch_family"] == "SDXL"):
                    note = f"本地记录底模（{stated_label or final_label}）与在线卡片标注的 baseModel（{online_base}）不一致；已以本地信息为主，若为手动绑定的卡片可检查关联是否正确。"
                    evs.append(f"冲突提示：{note}")
                    # 存到返回的 base_consistent_note（下面统一赋值）
                    globals_note = note
                else:
                    # 采用在线官方字符串原样显示
                    final_label = online_base
                    if o_hit:
                        final_af = o_hit["arch_family"]
                        final_ak = o_hit["arch_key"]
                    else:
                        final_af, final_ak = resolve_arch_for_family(online_base)
                    conf = "stated"
                    evs.append(f"采用 CivitAI 在线卡片标明的官方 baseModel 标签：{online_base}")
        else:
            # 本地无结论时，在线标签是最权威来源
            final_label = online_base
            if o_hit:
                final_af = o_hit["arch_family"]
                final_ak = o_hit["arch_key"]
            else:
                final_af, final_ak = resolve_arch_for_family(online_base)
            conf = "stated"
            evs.append(f"采用 CivitAI 在线卡片标明的官方 baseModel 标签：{online_base}")

    # 7.6 旁车配置中的底模路径线索
    if not final_label and config_hit:
        final_label = config_hit["base_family"]
        final_af = config_hit["arch_family"]
        final_ak = config_hit["arch_key"]
        conf = "medium"
        evs.append(f"旁车训练配置底模路径线索：{config_hit['evidence']}")

    # 7.7 文件名线索
    if not final_label and file_hits:
        chosen, src_kind = file_hits[0]
        final_label = chosen["base_family"]
        final_af = chosen["arch_family"]
        final_ak = chosen["arch_key"]
        if struct_hit and chosen["arch_family"] == struct_hit["arch_family"]:
            conf = "high"
            evs.append(struct_ev)
        else:
            conf = "medium"
        evs.append(f"{src_kind}关键词匹配：{chosen['evidence']}")

    # 7.7b 泛 Flux.1 结构兜底（当文件名/内嵌/配置都未给出更精确细分时）
    if not final_label and struct_hit:
        final_label = struct_hit["base_family"]
        final_af = struct_hit["arch_family"]
        final_ak = struct_hit["arch_key"]
        conf = "high"
        evs.append(struct_ev)

    # 7.8 若已有结论但在线官方标签属于同 arch_family 且更具体（如本地 SDXL 1.0 vs 在线 Illustrious）在上面已处理；
    # 处理特定 display_subnote：Anima 系列若本地实测块数明确，附上对应层数小灰字
    if final_label.startswith("Anima") and not subnote:
        if final_af == "Anima-3.8B":
            subnote = "52层"
        elif final_af == "Anima-2.9B":
            subnote = "40层"
        else:
            subnote = "28层"

    if not final_label:
        return _mk_out("未知架构", "未知架构", None, "low", ["内嵌、旁车配置、张量结构与文件名均未命中已知生图底模家族，请手动指定或联网匹配"])

    # 非手动指定的本地推断结果统一归一为 CivitAI 官方标签（去掉 Raw 等非官方细分后缀）
    if final_label == "Krea 2 Raw":
        final_label = "Krea 2"

    out = _mk_out(final_label, final_af, final_ak, conf, evs, subnote=subnote, variant=variant, stated_base=stated_version or model_arch_cfg)
    # 附加结构冲突提示（若有）
    for ev in evs:
        if ev.startswith("冲突提示："):
            out["base_consistent_note"] = ev.replace("冲突提示：", "", 1)
            break
    # Anima 元数据与在线卡仅标 Anima 时的一致性说明
    return out


# ---------------- 用途分类推断 ----------------

def guess_lora_category(
    manual_category: str | None = None,
    file_path: str = "",
    parsed_meta: dict[str, Any] | None = None,
    online_card: dict[str, Any] | None = None,
    patch_kind: str = "",
) -> dict[str, Any]:
    """三维标签之一：用途分类（10 个固定类别），本地记忆持久化。"""
    if manual_category and str(manual_category).strip():
        mc = str(manual_category).strip()
        return {"category": mc, "category_source": "manual", "category_reason": "用户手动指定（本地记忆）"}

    # Anima LLLite 等控制模型补丁直接归入工具增强
    if patch_kind == "Anima-LLLite":
        return {"category": "工具增强", "category_source": "auto", "category_reason": "识别为 LLLite 控制补丁，归入工具增强"}

    pm = parsed_meta or {}
    scores: dict[str, list[str]] = {c: [] for c, _ in _CATEGORY_RULES}

    sources: list[tuple[str, str]] = []
    for k in ("ss_training_comment", "modelspec.description", "ss_sd_model_name"):
        v = str(pm.get(k) or "")
        if v:
            sources.append(("内嵌说明", v.lower()))
    fname = str(file_path or "").replace("\\", "/").split("/")[-1].lower()
    if fname:
        sources.append(("文件名", fname))
    if online_card:
        for k in ("name", "model_name", "version_name"):
            v = str(online_card.get(k) or "")
            if v:
                sources.append(("在线名称", v.lower()))
        tw = online_card.get("trained_words") or []
        if isinstance(tw, list) and tw:
            sources.append(("触发词", " ".join(str(x) for x in tw[:10]).lower()))
        tags = online_card.get("tags") or []
        if isinstance(tags, list) and tags:
            sources.append(("在线标签", " ".join(str(x) for x in tags).lower()))

    # 强特征：直接指向编辑/加速/控制的短语
    strong_map = {
        "图像编辑": ["inpaint", "kontext", "controlnet", "image edit", "图像编辑", "局部重绘"],
        "加速/蒸馏": ["turbo lora", "lightning lora", "hyper lora", "lcm lora", "dmd", "distillation", "加速 lora", "蒸馏 lora"],
    }
    for cat, kws in strong_map.items():
        for src_name, txt in sources:
            for kw in kws:
                if kw in txt:
                    return {"category": cat, "category_source": "auto", "category_reason": f"{src_name}含明确特征「{kw}」"}

    for cat, kws in _CATEGORY_RULES:
        for src_name, txt in sources:
            for kw in kws:
                if kw in txt:
                    scores[cat].append(f"{src_name}:{kw}")

    best_cat = "未分类"
    best_score = 0.0
    weights = {"内嵌说明": 1.2, "文件名": 2.0, "在线名称": 1.5, "触发词": 1.0, "在线标签": 1.2}
    for cat, reasons in scores.items():
        sc = sum(weights.get(r.split(":", 1)[0], 1.0) for r in reasons)
        # 去重加权
        uniq = {r.split(":", 1)[1] for r in reasons}
        sc = len(uniq) * 1.5
        if sc > best_score:
            best_score = sc
            best_cat = cat

    if best_score >= 3.0 and best_cat != "未分类":
        sample_reason = scores[best_cat][0]
        return {"category": best_cat, "category_source": "auto", "category_reason": f"关键词线索匹配（{sample_reason}）"}

    # CivitAI 官方标签归为加速/工具等时给个温和提示（仍保持未分类以免乱猜）
    if online_card:
        bm = str(online_card.get("base_model") or "").lower()
        if "lcm" in bm or "lightning" in bm or "turbo" in bm:
            return {"category": "加速/蒸馏", "category_source": "auto", "category_reason": f"CivitAI 底模标签为加速蒸馏系（{online_card.get('base_model')}）"}

    return {"category": "未分类", "category_source": "none", "category_reason": "无明显用途关键词，保持未分类可手动指定"}
