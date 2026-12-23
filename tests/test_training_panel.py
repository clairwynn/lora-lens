"""训练参数专页后端：旁车配置安全解析与合并冲突、参考体检豁免、分桶与 repeat 标签训练量透视测试。"""

import json
from pathlib import Path

import pytest

from backend.annotations import update_annotation
from backend.tags import analyze_tags
from backend.training import (
    build_buckets,
    build_checkup,
    build_dataset_summary,
    build_training_panel,
    discover_config_files,
    flatten_config,
    match_config_canon,
    parse_config_file,
)


@pytest.fixture(autouse=True)
def isolate_data_dir(tmp_path, monkeypatch):
    d = tmp_path / "appdata"
    d.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("LENS_DATA_DIR", str(d))
    yield d


def fake_analysis(arch_key="SD1", base_family="SD 1.5"):
    return {
        "arch_key": arch_key,
        "profile_id": arch_key,
        "base_family": base_family,
        "rank": 16,
        "alpha": None,
        "stated_alpha": None,
        "rank_distribution": [{"rank": 16, "modules": 10, "ratio": 100.0}],
        "module_groups": {"unet": 10, "dit": 0, "te1": 0, "te2": 0, "vae": 0, "other": 0},
        "network_type": "LoRA",
        "category": "未分类",
    }


def rows_of(panel):
    return [r for g in panel["groups"] for r in g["rows"]]


def find_row(panel, canon):
    for r in rows_of(panel):
        if r.get("canonical") == canon or r.get("key") == canon:
            return r
    return None


def test_safety_yaml_malicious_payload_rejected_without_exec(tmp_path):
    marker = tmp_path / "PWNED_MARKER_FILE"
    evil_yaml = tmp_path / "evil.yaml"
    evil_yaml.write_text(f'!!python/object/apply:os.system ["echo hacked > {str(marker).replace(chr(92), "/")}"]\n', encoding="utf-8")
    data, err = parse_config_file(str(evil_yaml))
    assert err != "" and not marker.exists(), "恶意 YAML 标签必须被 safe_load 拒绝且绝不执行系统命令"

    # 超大文件拒绝（>2MB）
    big_yaml = tmp_path / "big.yaml"
    big_yaml.write_text("k: " + "a" * (2 * 1024 * 1024 + 10), encoding="utf-8")
    _, err_big = parse_config_file(str(big_yaml))
    assert "2MB" in err_big

    # 绝不读取 .bin 文件
    bin_f = tmp_path / "pytorch_model.bin"
    bin_f.write_bytes(b"\x80\x04\x95\x00\x00\x00\x00")
    _, err_bin = parse_config_file(str(bin_f))
    assert "不支持的配置文件格式" in err_bin


def test_same_stem_precedence_and_crowded_folder_guard_and_none_disable(tmp_path):
    m = tmp_path / "hero.safetensors"
    m.write_bytes(b"placeholder")
    (tmp_path / "hero.yaml").write_text("lr: 0.0001\n", encoding="utf-8")
    (tmp_path / "adapter_config.json").write_text(json.dumps({"r": 8, "lora_alpha": 16}), encoding="utf-8")

    # 单文件原则：即使旁边存在同名 yaml 与 adapter_config.json，训练页也绝不读取外部配置
    panel_manual = build_training_panel(str(m), {}, fake_analysis(), None)
    assert panel_manual["config_file"] == "" and panel_manual["config_source_kind"] == "disabled"

    # 无论 annotation 中历史 config_file 值为何，均不影响纯内嵌参数面板
    update_annotation(str(m), config_file="none")
    panel_none = build_training_panel(str(m), {"ss_network_dim": "16"}, fake_analysis(), None)
    assert panel_none["config_source_kind"] == "disabled" and panel_none["config_file"] == ""
    r_dim = find_row(panel_none, "dim")
    assert r_dim is not None and r_dim["source"] == "meta"
    assert find_row(panel_none, "lr") is None, "旁车 yaml 的 lr 不得出现在训练参数面板中"

    # 清除恢复自动（同样只读内嵌）
    update_annotation(str(m), config_file="")
    panel_re = build_training_panel(str(m), {"lr": "0.0003"}, fake_analysis(), None)
    assert panel_re["config_source_kind"] == "disabled"
    r_lr2 = find_row(panel_re, "lr")
    assert r_lr2 is not None and "0.0003" in r_lr2["value_text"] and r_lr2["source"] == "meta"

    # 拥挤文件夹（同目录 >5 个模型）不自动套用通用 adapter_config.json
    sub = tmp_path / "crowded"
    sub.mkdir()
    for i in range(6):
        (sub / f"m_{i}.safetensors").write_bytes(b"x")
    (sub / "adapter_config.json").write_text(json.dumps({"r": 8}), encoding="utf-8")
    _, active_c, kind_c, warn_c = discover_config_files(str(sub / "m_0.safetensors"), "")
    assert kind_c == "none" and active_c == "" and warn_c != ""


def test_config_merge_same_conflict_and_ai_toolkit_toml_mapping(tmp_path):
    m = tmp_path / "merge_demo.safetensors"
    m.write_bytes(b"x")
    (tmp_path / "merge_demo.toml").write_text(
        """
learning_rate = 0.0001
max_train_steps = 2400
train_batch_size = 2
gradient_accumulation_steps = 4
network_dim = 32
network_alpha = 16
optimizer_type = "AdamW8bit"
mixed_precision = "bf16"
[custom_extra]
my_custom_unusual_param = 123
""",
        encoding="utf-8",
    )
    meta = {
        "ss_learning_rate": "0.0001",   # 与 toml 一致 -> both
        "ss_network_dim": "32",         # 一致 -> both
        "ss_network_alpha": "32",       # 与 toml alpha=16 冲突 -> meta 主值 + conflict
        "ss_max_train_steps": "2400",
    }
    a = fake_analysis("SD1", "SD 1.5")
    panel = build_training_panel(str(m), meta, a, None)
    assert panel["config_error"] == "" and panel["config_source_kind"] == "disabled"

    r_lr = find_row(panel, "lr")
    assert r_lr is not None and r_lr["source"] == "meta"

    r_alpha = find_row(panel, "alpha")
    assert r_alpha is not None and r_alpha["has_conflict"] is False and r_alpha["source"] == "meta"
    assert "32" in r_alpha["value_text"], "内嵌 alpha=32 不得被旁车 toml 的 16 覆盖"

    r_accum = find_row(panel, "grad_accum")
    assert r_accum is None, "内嵌未记录梯度累积时不得从旁车 toml 补入"

    # 旁车配置中的未知自定义键不进入面板
    flat_unknown_present = any(
        (r.get("raw") == 123 or r.get("value_text") == "123") for r in rows_of(panel)
    )
    assert not flat_unknown_present, "旁车配置文件中的字段不应混入纯内嵌参数面板"

    # AI-Toolkit 风格 YAML 拍平（嵌套 config.train / network / model）
    ait = tmp_path / "krea_run.yaml"
    ait.write_text(
        """
config:
  name: krea2_test
  process:
    - type: 'diffusion_trainer'
      model:
        name_or_path: "krea/krea-2-raw"
        arch: "krea2"
      network:
        type: "lora"
        linear: 32
        linear_alpha: 32
      train:
        lr: 0.0002
        steps: 2000
        batch_size: 1
      optimizer:
        name: "adamw8bit"
""",
        encoding="utf-8",
    )
    raw, err = parse_config_file(str(ait))
    assert err == "" and raw
    flat = flatten_config(raw)
    assert flat.get("config.process.0.model.arch") == "krea2"
    # process.0 内嵌的 model.arch 与 network.linear / train.lr 均能正确匹配标准参数
    assert match_config_canon("config.process.0.model.arch") == "config_model_arch"
    assert match_config_canon("config.process.0.network.linear") == "dim"
    assert match_config_canon("config.process.0.train.lr") == "lr"


def test_peft_adapter_config_r_lora_alpha(tmp_path):
    m = tmp_path / "adapter_model.safetensors"
    m.write_bytes(b"x")
    (tmp_path / "adapter_config.json").write_text(
        json.dumps({"r": 64, "lora_alpha": 64, "base_model_name_or_path": "org/moss-image-edit"}),
        encoding="utf-8",
    )
    panel = build_training_panel(str(m), {}, fake_analysis("MOSS-Image", "MOSS-Image"), None)
    assert panel["config_source_kind"] == "disabled"
    # 旁车 adapter_config.json 中的 r=64 / alpha=64 不被读取；dim 只来自 fake_analysis 张量实测 rank=16
    r_dim_infer = find_row(panel, "dim")
    assert r_dim_infer is not None and r_dim_infer["source"] == "infer" and "16" in r_dim_infer["value_text"]
    assert find_row(panel, "alpha") is None

    # MOSS / 非 Kohya 训练器的内嵌非 ss_ 键（r / lora_alpha 等）从文件自身内嵌 metadata 正常读出
    panel2 = build_training_panel(
        str(m),
        {"r": "32", "lora_alpha": "16", "learning_rate": "5e-5"},
        fake_analysis("MOSS-Image", "MOSS-Image"),
        None,
    )
    r_dim2 = find_row(panel2, "dim")
    r_alpha2 = find_row(panel2, "alpha")
    assert r_dim2 is not None and "32" in r_dim2["value_text"] and r_dim2["source"] == "meta"
    assert r_alpha2 is not None and "16" in r_alpha2["value_text"] and r_alpha2["source"] == "meta"


def test_checkup_adamw_vs_adaptive_muon_alpha_ratio_and_distill():
    def make_groups(lr, opt, dim=16, alpha=16, steps=2000, batch=2, accum=2):
        meta = {
            "ss_learning_rate": str(lr),
            "ss_optimizer": opt,
            "ss_network_dim": str(dim),
            "ss_network_alpha": str(alpha),
            "ss_max_train_steps": str(steps),
            "ss_train_batch_size": str(batch),
            "ss_gradient_accumulation_steps": str(accum),
        }
        from backend.training import _build_rows
        return _build_rows(meta, {}, fake_analysis())

    # AdamW 常见区间 -> green
    ck = build_checkup("SD1", "未分类", make_groups(0.0001, "AdamW8bit"), fake_analysis())
    m_lr = next(m for m in ck["metrics"] if m["key"] == "lr_check")
    assert m_lr["tone"] == "green"
    m_ar = next(m for m in ck["metrics"] if m["key"] == "alpha_ratio")
    assert m_ar["tone"] == "green"
    m_eb = next(m for m in ck["metrics"] if m["key"] == "eff_batch")
    assert m_eb["value_text"].startswith("4")

    # AdamW 离谱高 LR -> orange
    ck_high = build_checkup("SD1", "未分类", make_groups(0.5, "AdamW8bit"), fake_analysis())
    m_lr_h = next(m for m in ck_high["metrics"] if m["key"] == "lr_check")
    assert m_lr_h["tone"] == "orange"

    # Prodigy lr=1 与 Automagic -> blue 豁免
    for opt in ("Prodigy", "DAdaptAdam", "Automagic"):
        ck_p = build_checkup("SD1", "未分类", make_groups(1, opt), fake_analysis())
        assert next(m for m in ck_p["metrics"] if m["key"] == "lr_check")["tone"] == "blue"

    # Muon -> blue 豁免
    ck_muon = build_checkup("Krea 2", "未分类", make_groups(0.01, "Muon"), fake_analysis("Krea 2", "Krea 2"))
    assert next(m for m in ck_muon["metrics"] if m["key"] == "lr_check")["tone"] == "blue"

    # Alpha 缺失时不擅自假定默认 1 -> gray
    from backend.training import _build_rows
    g_no_alpha = _build_rows({"ss_network_dim": "16", "ss_learning_rate": "0.0001"}, {}, fake_analysis())
    ck_na = build_checkup("SD1", "未分类", g_no_alpha, fake_analysis())
    assert next(m for m in ck_na["metrics"] if m["key"] == "alpha_ratio")["tone"] == "gray"

    # 加速/蒸馏类步数豁免
    ck_d = build_checkup("SD1", "加速/蒸馏", make_groups(0.0001, "AdamW8bit", steps=400), fake_analysis())
    assert next(m for m in ck_d["metrics"] if m["key"] == "steps_check")["tone"] == "blue"


def test_buckets_datasets_and_repeat_weighted_tag_exposures(tmp_path):
    pm = {
        "ss_bucket_info": json.dumps({
            "buckets": {
                "0": {"resolution": [1024, 1024], "img_count": 30},
                "1": {"resolution": [1216, 832], "img_count": 10},
            }
        }),
        "ss_dataset_dirs": json.dumps({
            "/mnt/secret_user_path/train/10_hero_girl": {"n_repeats": 10, "img_count": 50},
        }),
        "ss_train_batch_size": "2",
    }
    b = build_buckets(pm)
    assert b["available"] is True and b["total"] == 40
    assert b["items"][0]["label"] == "1024 × 1024" and b["items"][0]["ratio"] == 75.0

    ds = build_dataset_summary(pm, None, 2)
    assert len(ds) == 1
    assert ds[0]["name"] == "10_hero_girl"
    assert "secret_user_path" not in json.dumps(ds), "数据集展示不得泄露完整本地路径，只显示文件夹名"
    assert ds[0]["repeat"] == 10 and ds[0]["epoch_samples"] == 500 and ds[0]["steps_per_epoch_est"] == 250

    # 标签 repeat 加权：内嵌 tag_frequency 在 "10_hero_girl" 子集中有 40 次该标签（共 50 张图，即覆盖率 80%）
    raw_meta = {
        "ss_tag_frequency": json.dumps({"10_hero_girl": {"girl": 40, "silver hair": 5}}),
        "ss_dataset_dirs": pm["ss_dataset_dirs"],
    }
    t_info = analyze_tags(raw_meta, pm, config_override={"blacklistEnabled": False} if False else None) if "config_override" in analyze_tags.__code__.co_varnames else analyze_tags(raw_meta, pm)
    from backend.training import build_tag_insight
    ti = build_tag_insight(t_info)
    girl = next(i for i in ti["items"] if i["tag"] == "girl")
    # count 按出现张数或词频计：repeat_weighted_count = count * 10
    assert girl["epoch_exposures"] == girl["count"] * 10
    assert ti["has_repeats"] is True
    assert ti["folders_summary"][0]["name"] == "10_hero_girl"
