"""v1.0.5 增量后端回归测试：权重合并接口、在线权限与日期字段、备注空值清洗、减少动态效果配置。"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest
from safetensors.numpy import save_file

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT))

from backend import config as cfg_mod, service  # noqa: E402
from backend.online import _normalize_civitai  # noqa: E402


@pytest.fixture()
def isolated_env(tmp_path, monkeypatch):
    d = tmp_path / "appdata"
    d.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("LENS_DATA_DIR", str(d))
    cfg_mod.save_config(cfg_mod.DEFAULT_CONFIG)
    service._CORE_CACHE.clear()
    yield d
    service._CORE_CACHE.clear()


def _make_lora(path: Path, comment: str = "normal training") -> Path:
    t = {}
    for i in range(4):
        t[f"lora_unet_blocks_{i}_attn.lora_down.weight"] = np.ones((8, 32), dtype=np.float32) * (0.1 * (i + 1))
        t[f"lora_unet_blocks_{i}_attn.lora_up.weight"] = np.ones((32, 8), dtype=np.float32) * 0.05
        t[f"lora_unet_blocks_{i}_attn.alpha"] = np.array([8.0], dtype=np.float32)
    meta = {"ss_network_dim": "8", "ss_network_alpha": "8", "ss_training_comment": comment}
    save_file(t, str(path), metadata=meta)
    return path


def test_weights_full_single_route(isolated_env, tmp_path):
    p = _make_lora(tmp_path / "demo.safetensors")
    full = service.dispatch_api("weights/full", {"path": str(p)})
    assert full.get("ok") is True
    ov = full.get("overview") or {}
    en = full.get("energy") or {}
    assert "available" in ov
    assert "energy_curve" in en or en.get("available") is False
    single_ov = service.dispatch_api("weights/overview", {"path": str(p)})
    single_en = service.dispatch_api("weights/energy", {"path": str(p)})
    assert ov.get("available") == single_ov.get("available")
    assert en.get("available") == single_en.get("available")


def test_training_comment_placeholder_cleaned(isolated_env, tmp_path):
    for raw in ("None", "null", "nil", " NULL "):
        p = _make_lora(tmp_path / f"c_{abs(hash(raw))}.safetensors", comment=raw)
        info = service._build_full_inspect(str(p))
        assert (info["analysis"].get("training_comment") or "") == ""
    p_ok = _make_lora(tmp_path / "c_real.safetensors", comment="真实训练备注保留")
    info_ok = service._build_full_inspect(str(p_ok))
    assert info_ok["analysis"].get("training_comment") == "真实训练备注保留"
    from backend.online import _clean_html
    assert _clean_html("<p>None</p><p>none of these work</p><p>null</p><p>NIL</p>") == "none of these work"


def test_normalize_civitai_permissions_and_dates():
    vd = {
        "id": 9002,
        "modelId": 5001,
        "name": "v2",
        "publishedAt": "2025-03-04T08:00:00.000Z",
        "trainedWords": [" trigger "],
        "model": {"id": 5001, "name": "Demo Model", "publishedAt": "2024-12-01T00:00:00Z"},
        "stats": {"downloadCount": 1200, "thumbsUpCount": 88, "rating": 4.8, "ratingCount": 23, "collectedCount": 140},
    }
    md = {
        "id": 5001,
        "name": "Demo Model",
        "publishedAt": "2024-12-01T12:30:00Z",
        "allowCommercialUse": ["Sell", "Rent"],
        "allowDerivatives": True,
        "allowNoCredit": False,
        "stats": {},
    }
    card = _normalize_civitai(vd, md, "https://civitai.com", "civitai", "CivitAI", "SHA256")
    assert card["permissions"]["allow_commercial"] == ["Sell", "Rent"]
    assert card["permissions"]["allow_derivatives"] is True
    assert card["permissions"]["allow_no_credit"] is False
    assert card["model_published_at"] == "2024-12-01"
    assert card["published_at"] == "2025-03-04"
    assert card["stats"]["rating"] == 4.8 and card["stats"]["rating_count"] == 23

    vd2 = {"id": 1, "name": "x", "model": {"allowCommercialUse": "true", "allowDerivatives": False}, "stats": {}}
    c2 = _normalize_civitai(vd2, {}, "https://civitai.com", "civitai", "CivitAI", "AutoV3")
    assert c2["permissions"]["allow_commercial"] == ["Sell"]
    assert c2["permissions"]["allow_derivatives"] is False

    # model_data 为 None 时从 version_data['model'] 兜底权限；无权限来源 permissions 为 {}
    vd3 = {"id": 1, "modelId": 5, "name": "z", "model": {"allowCommercialUse": ["SellMerge"], "allowNoCredit": True}, "stats": {}}
    c3b = _normalize_civitai(vd3, None, "https://civitai.com", "civitai", "CivitAI", "AutoV3")
    assert c3b["permissions"]["allow_commercial"] == ["SellMerge"]
    assert c3b["permissions"]["allow_no_credit"] is True

    # 老缓存/无权限字段来源：permissions 为空字典而非报错
    c3 = _normalize_civitai({"id": 1, "name": "y", "stats": {}}, {}, "https://civitai.com", "civitai", "CivitAI", "AutoV3")
    assert c3["permissions"] == {}


def test_weights_compare_route(isolated_env, tmp_path):
    pa = _make_lora(tmp_path / "wa.safetensors")
    pb = _make_lora(tmp_path / "wb.safetensors")
    r = service.dispatch_api("weights/compare", {"path_a": str(pa), "path_b": str(pb)})
    assert r.get("compared_count", 0) >= 4
    assert "overall" in r and r["overall"].get("mean_cosine") is not None


def test_reduce_motion_config(isolated_env):
    assert cfg_mod.DEFAULT_CONFIG.get("reduceMotion") is False
    r = service.dispatch_api("config/update", {"partial": {"reduceMotion": True}})
    assert r["config"]["reduceMotion"] is True
    r2 = service.dispatch_api("config/get", {})
    assert r2["config"]["reduceMotion"] is True
