"""本地标注记忆与 API 集成测试：持久化生效、绝不改动模型文件哈希、reset_all 恢复自动。"""

import hashlib
import json
import os
from pathlib import Path

import pytest
from safetensors.numpy import save_file
import numpy as np

from backend.service import dispatch_api, inspect_file


@pytest.fixture
def isolated_env(tmp_path, monkeypatch):
    data_dir = tmp_path / "lens_appdata"
    data_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("LENS_DATA_DIR", str(data_dir))

    models_dir = tmp_path / "models"
    models_dir.mkdir()
    model_path = models_dir / "sample_style_lora.safetensors"
    tensors = {
        "lora_unet_input_blocks_0_1_transformer_blocks_0_attn1_to_q.lora_down.weight": np.zeros((16, 2048), dtype=np.float16),
        "lora_unet_input_blocks_0_1_transformer_blocks_0_attn1_to_q.lora_up.weight": np.zeros((2048, 16), dtype=np.float16),
    }
    save_file(tensors, str(model_path), metadata={"ss_base_model_version": "sdxl_base_v1", "ss_network_dim": "16"})
    return data_dir, model_path


def sha256_of(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def test_annotation_persistence_via_api_and_zero_model_mutation(isolated_env):
    data_dir, model_path = isolated_env
    before_hash = sha256_of(model_path)
    before_mtime = model_path.stat().st_mtime_ns

    # 初始识别为 SDXL，未手动分类
    initial = dispatch_api("files/inspect", {"path": str(model_path)})
    assert initial["analysis"]["base_family"] == "SDXL 1.0"
    assert initial["category"] in ("未分类", "画风风格")  # 文件名 style 可能触发画风预判，仅记录

    # 更新分类 + 自定义家族 + 手动关联配置文件
    cfg_path = model_path.parent / "custom_train_config.yaml"
    cfg_path.write_text("learning_rate: 0.0002\nnetwork_alpha: 8\n", encoding="utf-8")

    res = dispatch_api("annotations/update", {
        "path": str(model_path),
        "category": "角色人物",
        "base_family": "Krea 2",
        "config_file": str(cfg_path),
    })
    assert res["ok"] is True
    assert res["fresh"]["category"] == "角色人物"
    assert res["fresh"]["analysis"]["base_family"] == "Krea 2"
    assert res["fresh"]["analysis"]["base_manual_override"] is True

    # 模型文件 SHA-256 与 mtime 完全未变，也未生成 .txt 或 .bak
    assert sha256_of(model_path) == before_hash
    assert model_path.stat().st_mtime_ns == before_mtime
    assert not (model_path.parent / (model_path.stem + ".txt")).exists()
    assert not list(model_path.parent.glob("*.bak"))

    # 标注文件持久化存在
    ann_file = data_dir / "annotations.json"
    assert ann_file.is_file()
    saved = json.loads(ann_file.read_text(encoding="utf-8"))
    assert len(saved["items"]) == 1

    # 再次 inspect 保持标注；training/get 只读内嵌参数，不合并旁车配置文件
    again = dispatch_api("files/inspect", {"path": str(model_path)})
    assert again["category"] == "角色人物" and again["analysis"]["base_family"] == "Krea 2"
    tp = dispatch_api("training/get", {"path": str(model_path)})
    assert tp["ok"] is True and tp["config_file"] == "" and tp["config_file_name"] == ""

    # 只改分类不清除家族
    part = dispatch_api("annotations/update", {"path": str(model_path), "category": "服装穿搭"})
    assert part["fresh"]["analysis"]["base_family"] == "Krea 2"

    # reset_all 清除全部覆盖，恢复自动 SDXL 与自动分类
    rst = dispatch_api("annotations/update", {"path": str(model_path), "reset_all": True})
    assert rst["fresh"]["analysis"]["base_family"] == "SDXL 1.0"
    assert rst["fresh"]["analysis"]["base_manual_override"] is False
    assert json.loads(ann_file.read_text(encoding="utf-8"))["items"] == {}

    # 模型哈希依然不变
    assert sha256_of(model_path) == before_hash


def test_annotations_options_and_training_get_routes(isolated_env):
    _, model_path = isolated_env
    opts = dispatch_api("annotations/options", {})
    assert opts["ok"] is True and len(opts["categories"]) == 10 and len(opts["family_presets"]) >= 18

    tp = dispatch_api("training/get", {"path": str(model_path)})
    assert tp["ok"] is True and len(tp["groups"]) == 7
    assert isinstance(tp["checkup"]["metrics"], list)
    assert "buckets" in tp and "tag_insight" in tp
