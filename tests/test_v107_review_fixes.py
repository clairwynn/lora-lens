"""v1.0.7 全面审查修复回归测试：原图不进内存 LRU、缩略图正常缓存、Lightbox 与头像样式契约。"""

from __future__ import annotations

import re
from pathlib import Path

import pytest
from PIL import Image

from backend import local_files


@pytest.fixture()
def clean_thumb_cache():
    local_files._THUMB_CACHE.clear()
    yield
    local_files._THUMB_CACHE.clear()


def _make_png(path: Path, size: tuple[int, int] = (320, 480)) -> bytes:
    Image.new("RGB", size, (70, 120, 200)).save(path, format="PNG")
    return path.read_bytes()


def test_fullsize_image_not_stored_in_memory_lru(tmp_path: Path, clean_thumb_cache):
    p = tmp_path / "封面原图.png"
    raw = _make_png(p)
    before_len = len(local_files._THUMB_CACHE)

    for _ in range(5):
        data, ctype = local_files.get_local_image_bytes(str(p), max_side=0)
        assert data == raw
        assert ctype == "image/png"

    assert len(local_files._THUMB_CACHE) == before_len


def test_thumbnail_still_cached_and_gif_bypasses_lru(tmp_path: Path, clean_thumb_cache):
    p = tmp_path / "thumb_test.png"
    _make_png(p)
    local_files.get_local_image_bytes(str(p), max_side=128)
    assert len(local_files._THUMB_CACHE) == 1
    cached = local_files.get_local_image_bytes(str(p), max_side=128)
    assert len(cached[0]) > 0 and len(cached[0]) < 200_000

    gif_path = tmp_path / "anim.gif"
    Image.new("RGB", (40, 40), (200, 30, 30)).save(gif_path, format="GIF")
    before = len(local_files._THUMB_CACHE)
    for _ in range(3):
        data, ctype = local_files.get_local_image_bytes(str(gif_path), max_side=64)
        assert data[:6] in (b"GIF87a", b"GIF89a")
        assert ctype == "image/gif"
    assert len(local_files._THUMB_CACHE) == before


def test_local_image_error_types_preserved(tmp_path: Path, clean_thumb_cache):
    bad_ext = tmp_path / "note.txt"
    bad_ext.write_text("hi", encoding="utf-8")
    with pytest.raises(ValueError):
        local_files.get_local_image_bytes(str(bad_ext), max_side=0)
    with pytest.raises(FileNotFoundError):
        local_files.get_local_image_bytes(str(tmp_path / "missing.png"), max_side=0)


def test_frontend_lightbox_and_avatar_css_contract():
    root = Path(__file__).resolve().parents[1]
    css = (root / "frontend" / "css" / "apple.css").read_text(encoding="utf-8")
    ui_js = (root / "frontend" / "js" / "ui.js").read_text(encoding="utf-8")

    # 裸 .stage-error-box 必须默认 display: none，杜绝跨组件复用时默认常显
    bare_rules = re.findall(r"(?m)^\.stage-error-box\s*\{([^}]*)\}", css)
    assert bare_rules, "missing bare .stage-error-box rule"
    for body in bare_rules:
        assert "display: none" in body

    assert ".lightbox-stage .stage-error-box" in css
    assert ".lightbox-stage.is-img-error > .stage-error-box" in css
    assert ".lightbox-stage.is-img-error > .lightbox-img" in css
    assert ".modal-panel.modal-lightbox" in css
    assert ".ov-author-av-img" in css

    m = re.search(r"export function showImageLightbox[\s\S]*?\n\}", ui_js)
    assert m, "showImageLightbox not found"
    lb = m.group(0)
    assert "size: 'lightbox'" in lb
    assert "onerror=" not in lb
    assert "data-act=\"retry\"" in lb
