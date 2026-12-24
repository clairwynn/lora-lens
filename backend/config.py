"""配置管理与本地数据目录（%APPDATA%\\LoRALens）。"""

from __future__ import annotations

import copy
import json
import os
import tempfile
import threading
from pathlib import Path
from typing import Any

_LOCK = threading.RLock()

DEFAULT_BLACKLIST = (
    "1girl,1boy,solo,looking at viewer,smile,open mouth,closed mouth,blush,"
    "standing,sitting,portrait,upper body,cowboy shot,full body,simple background,"
    "white background,masterpiece,best quality,highres,ultra-detailed,absurdres,"
    "score_9,score_8_up,source_anime,very aesthetic"
)

DEFAULT_SUMMARY_FIELDS = (
    "ss_base_model_version,modelspec.architecture,ss_network_module,ss_network_dim,"
    "ss_network_alpha,ss_resolution,ss_learning_rate,ss_unet_lr,ss_text_encoder_lr,"
    "ss_optimizer,ss_lr_scheduler,ss_num_epochs,ss_max_train_steps,ss_train_batch_size,"
    "ss_training_comment"
)

DEFAULT_CONFIG: dict[str, Any] = {
    # 外观与展示
    "theme": "system",  # system / light / dark
    "windowTitleBar": "frameless",  # 窗口标题栏模式：frameless（无边框右上角窗控）/ native（系统原生标题栏）
    "restoreQueueOnStartup": True,
    "autoSyncSourceFolders": False,
    "uiDensity": "comfortable",
    "reduceMotion": False,          # 减少动态效果（开启后关闭非必要过渡与位移）
    "sidebarWidth": 296,
    "showStatusBar": True,
    "showUndefined": False,
    "summaryFields": DEFAULT_SUMMARY_FIELDS,
    "language": "zh-CN",
    # 哈希与在线查询
    "autoComputeHash": True,        # 后台异步算哈希（从不阻塞本地解析展示）
    "autoOnlineLookup": True,       # 有缓存或联网时自动查询在线资料；关闭则手动点击查询
    "proxyMode": "system",          # system / custom / direct
    "proxyUrl": "http://127.0.0.1:7890",
    "apiBaseUrl": "https://civitai.com/api/v1",
    "webBaseUrl": "https://civitai.com",
    "enableMirrorFallback": True,   # 官方不可达时自动回退镜像站
    "mirrorApiBaseUrl": "https://civitai.red/api/v1",   # 默认实测可用镜像（兼容 CivitAI API）
    "mirrorWebBaseUrl": "https://civitai.red",
    "apiKey": "",                   # CivitAI API Key
    "enableArcEnCiel": True,        # Arc En Ciel 备用源
    "arcEnCielEnabledFallback": True,
    "timeoutSec": 10,
    "nsfwBlur": True,               # NSFW 封面默认模糊保护
    "cacheTtlHours": 168,           # 在线缓存有效期（小时），过期后联网时刷新，离线仍可用
    # 标签与触发词
    "suggestedPromptCount": 20,
    "coverageThreshold": 80,        # 覆盖率 ≥ 该百分比视为高置信触发词候选
    "blacklistEnabled": True,
    "blacklistMethod": "partial",   # partial / exact / regex
    "blacklist": DEFAULT_BLACKLIST,
    # 保存与备份
    "autoBackup": True,             # 原位写回前自动备份为 .safetensors.bak
}


def get_data_dir() -> Path:
    """返回应用数据目录（优先环境变量 LENS_DATA_DIR 便于测试隔离）。"""
    custom = os.environ.get("LENS_DATA_DIR")
    if custom:
        p = Path(custom)
    else:
        appdata = os.environ.get("APPDATA")
        p = Path(appdata) / "LoRALens" if appdata else Path.home() / ".LoRALens"
    p.mkdir(parents=True, exist_ok=True)
    for sub in ("cache", "cache/http", "cache/images", "cache/covers"):
        (p / sub).mkdir(parents=True, exist_ok=True)
    return p


def get_cache_dir() -> Path:
    return get_data_dir() / "cache"


def _config_path() -> Path:
    return get_data_dir() / "config.json"


def _merge_defaults(data: dict[str, Any]) -> dict[str, Any]:
    merged = copy.deepcopy(DEFAULT_CONFIG)
    if isinstance(data, dict):
        for k, v in data.items():
            if k in merged:
                merged[k] = v
        # 旧版配置迁移：旧版没有 enableMirrorFallback 字段且默认 mirrorApiBaseUrl 为空，
        # 自动启用默认镜像回退；用户升级后若手动清空镜像或关闭开关，则尊重其选择。
        if "enableMirrorFallback" not in data:
            merged["enableMirrorFallback"] = True
            if not str(data.get("mirrorApiBaseUrl") or "").strip():
                merged["mirrorApiBaseUrl"] = DEFAULT_CONFIG["mirrorApiBaseUrl"]
                if not str(data.get("mirrorWebBaseUrl") or "").strip():
                    merged["mirrorWebBaseUrl"] = DEFAULT_CONFIG["mirrorWebBaseUrl"]
    return merged


def load_config() -> dict[str, Any]:
    with _LOCK:
        p = _config_path()
        if not p.exists():
            return copy.deepcopy(DEFAULT_CONFIG)
        try:
            with open(p, "r", encoding="utf-8") as f:
                return _merge_defaults(json.load(f))
        except Exception:
            # 配置文件损坏时保留原文件副本并使用默认配置，避免软件无法启动
            try:
                os.replace(str(p), str(p) + ".corrupt.bak")
            except OSError:
                pass
            return copy.deepcopy(DEFAULT_CONFIG)


def save_config(cfg: dict[str, Any]) -> dict[str, Any]:
    with _LOCK:
        merged = _merge_defaults(cfg)
        # 基本类型与边界校正
        try:
            merged["timeoutSec"] = max(2, min(120, int(merged["timeoutSec"])))
        except Exception:
            merged["timeoutSec"] = 10
        try:
            merged["coverageThreshold"] = max(1, min(100, int(merged["coverageThreshold"])))
        except Exception:
            merged["coverageThreshold"] = 80
        try:
            merged["suggestedPromptCount"] = max(1, min(500, int(merged["suggestedPromptCount"])))
        except Exception:
            merged["suggestedPromptCount"] = 20
        merged["apiBaseUrl"] = str(merged["apiBaseUrl"] or DEFAULT_CONFIG["apiBaseUrl"]).strip().rstrip("/")
        merged["webBaseUrl"] = str(merged["webBaseUrl"] or DEFAULT_CONFIG["webBaseUrl"]).strip().rstrip("/")
        merged["mirrorApiBaseUrl"] = str(merged["mirrorApiBaseUrl"] or "").strip().rstrip("/")
        merged["mirrorWebBaseUrl"] = str(merged["mirrorWebBaseUrl"] or "").strip().rstrip("/")
        if merged.get("windowTitleBar") not in ("frameless", "native"):
            merged["windowTitleBar"] = "frameless"
        merged["restoreQueueOnStartup"] = bool(merged.get("restoreQueueOnStartup", True))
        merged["autoSyncSourceFolders"] = bool(merged.get("autoSyncSourceFolders", False))
        if merged.get("uiDensity") not in ("comfortable", "compact"):
            merged["uiDensity"] = "comfortable"
        merged["reduceMotion"] = bool(merged.get("reduceMotion", False))
        try:
            merged["sidebarWidth"] = max(220, min(520, int(merged.get("sidebarWidth", 296))))
        except Exception:
            merged["sidebarWidth"] = 296
        merged["showStatusBar"] = bool(merged.get("showStatusBar", True))

        p = _config_path()
        fd, tmp = tempfile.mkstemp(dir=str(p.parent), prefix=".cfg_", suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(merged, f, ensure_ascii=False, indent=2)
            os.replace(tmp, str(p))
        finally:
            if os.path.exists(tmp):
                try:
                    os.remove(tmp)
                except OSError:
                    pass
        return merged


def reset_config() -> dict[str, Any]:
    return save_config(copy.deepcopy(DEFAULT_CONFIG))


def update_config(partial: dict[str, Any]) -> dict[str, Any]:
    current = load_config()
    for k, v in (partial or {}).items():
        if k in DEFAULT_CONFIG:
            current[k] = v
    return save_config(current)
