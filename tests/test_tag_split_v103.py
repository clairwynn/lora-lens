import json

from backend.tags import _split_tag_tokens, analyze_tags


CFG = {
    "blacklist": "",
    "blacklistEnabled": False,
    "blacklistMethod": "partial",
    "coverageThreshold": 80,
    "suggestedPromptCount": 20,
}


def test_split_booru_underscore_kept():
    assert _split_tag_tokens("long_hair, blue_eyes") == ["long_hair", "blue_eyes"]


def test_english_phrases_not_split_by_space():
    assert _split_tag_tokens("soft natural lighting") == ["soft natural lighting"]
    assert _split_tag_tokens("1girl, outdoors, soft natural lighting") == ["1girl", "outdoors", "soft natural lighting"]


def test_chinese_delimiters_and_space_split():
    assert _split_tag_tokens("汉服，古风少女、逆光人像") == ["汉服", "古风少女", "逆光人像"]
    assert _split_tag_tokens("一个穿汉服的女孩；室内 窗边") == ["一个穿汉服的女孩", "室内", "窗边"]


def test_mixed_cn_en_and_decimal_preserved():
    out = _split_tag_tokens("汉服, 1girl; depth of field, 8k, v1.2, 侧逆光,；  ")
    assert out == ["汉服", "1girl", "depth of field", "8k", "v1.2", "侧逆光"]


def test_quotes_newlines_pipe_and_noise_filtered():
    assert _split_tag_tokens('"white dress",\n古风 旗袍 | ___ , ，') == ["white dress", "古风", "旗袍"]


def test_dedup_within_single_key():
    assert _split_tag_tokens("汉服, 汉服、汉服") == ["汉服"]


def test_analyze_tags_raw_and_split_aggregation():
    raw_meta = {
        "ss_tag_frequency": json.dumps(
            {
                "10_hanfu": {
                    "汉服, 古风少女": 8,
                    "汉服 逆光": 4,
                    "long_hair": 20,
                    "soft natural light": 6,
                },
                "20_studio": {
                    "汉服，室内": 5,
                    "white dress": 10,
                },
            },
            ensure_ascii=False,
        ),
        "ss_dataset_dirs": json.dumps(
            {
                "10_hanfu": {"img_count": 20, "n_repeats": 1},
                "20_studio": {"img_count": 10, "n_repeats": 1},
            },
            ensure_ascii=False,
        ),
    }
    parsed = {}
    t = analyze_tags(raw_meta, parsed, cfg=CFG)

    # 原始视图保持不变（4 + 2 = 6 个原始 key）
    assert t["has_tag_frequency"] is True
    assert t["has_composite_keys"] is True
    raw_tags = {it["tag"] for it in t["items"]}
    assert raw_tags == {"汉服, 古风少女", "汉服 逆光", "long_hair", "soft natural light", "汉服，室内", "white dress"}

    by = {it["tag"]: it for it in t["items_split"]}
    # 汉服 在子集 1 内跨两个 key 合并 8 + 4 = 12 次，再加子集 2 的 5 次 = 17 次
    assert by["汉服"]["count"] == 17
    assert by["汉服"]["per_folder"]["10_hanfu"] == 12
    assert by["汉服"]["per_folder"]["20_studio"] == 5
    assert by["汉服"]["folders"] == 2
    # 覆盖率取各子集 max：min(1, 12/20)=60%，min(1, 5/10)=50% → 60%
    assert by["汉服"]["coverage"] == 60.0

    # 英文自然语言短语不被拆成单单词
    assert "soft natural light" in by
    assert "soft" not in by and "natural" not in by and "light" not in by
    assert "古风少女" in by and by["古风少女"]["count"] == 8
    # 下划线在原始词元中保留供复制
    assert "long_hair" in by and by["long_hair"]["count"] == 20


def test_analyze_tags_no_composite_keys_flag():
    raw_meta = {
        "ss_tag_frequency": json.dumps({"a": {"1girl": 10, "long_hair": 5}}),
    }
    t = analyze_tags(raw_meta, {}, cfg=CFG)
    assert t["has_composite_keys"] is False
    assert [it["tag"] for it in t["items"]] == [it["tag"] for it in t["items_split"]]
