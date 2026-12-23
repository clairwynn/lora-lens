"""回归测试：前端批量导出勾选列与后端 SUMMARY_COLUMNS 字典必须键、标签完全同步，防止勾选列被静默丢弃。"""
from __future__ import annotations

import csv
import json
import re
from pathlib import Path

from backend.local_files import SUMMARY_COLUMNS, export_summary


def test_export_columns_frontend_backend_sync(tmp_path: Path) -> None:
    root = Path(__file__).resolve().parents[1]
    js_text = (root / "frontend" / "js" / "batch.js").read_text(encoding="utf-8")
    m = re.search(r"const EXPORT_COLS\s*=\s*\[(.*?)\n\];", js_text, re.S)
    assert m, "未能从 batch.js 解析出 EXPORT_COLS"
    pairs = re.findall(r"\[\s*'([^']+)'\s*,\s*'([^']+)'\s*,", m.group(1))
    assert len(pairs) >= 20
    js_keys = [k for k, _ in pairs]
    for k, label in pairs:
        assert k in SUMMARY_COLUMNS, f"前端导出列 {k} 未在后端 SUMMARY_COLUMNS 中定义（导出时会被静默丢弃！）"
        assert SUMMARY_COLUMNS[k] == label, f"列 {k} 前后端中文表头不一致：后端 {SUMMARY_COLUMNS[k]!r} != 前端 {label!r}"

    # 实测 train_base 与 base_family 导出写入 CSV 表头和数据
    out_csv = tmp_path / "sum.csv"
    export_summary(
        rows=[{"file_name": "a.safetensors", "base_family": "Anima", "train_base": "Anima 2.9B 特调底座"}],
        fmt="csv",
        dest_path=str(out_csv),
        columns=["file_name", "base_family", "train_base"],
    )
    with open(out_csv, encoding="utf-8-sig", newline="") as f:
        rows = list(csv.reader(f))
    assert rows[0] == ["文件名", "底模标签", "训练基底（特调）"]
    assert rows[1] == ["a.safetensors", "Anima", "Anima 2.9B 特调底座"]
