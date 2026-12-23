"""一键打包脚本：使用 PyInstaller 将 LoRA Lens・透镜 打包为单文件便携 exe。

用法（在虚拟环境中执行）：
    python build_exe.py [--out-dir "dist"] [--name "LoRA透镜"]

为避免非 ASCII 路径导致 PyInstaller 引导器偶发问题，默认在纯英文临时目录构建，
最后仅把打包好的单文件 exe 复制到指定输出目录。
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path

PROJECT_DIR = Path(__file__).resolve().parent


def main() -> int:
    parser = argparse.ArgumentParser(description="打包 LoRA Lens 单文件 exe")
    parser.add_argument("--out-dir", default=str(PROJECT_DIR.parent), help="最终 exe 输出目录")
    parser.add_argument("--name", default="LoRA透镜", help="输出 exe 名称（不含扩展名）")
    parser.add_argument(
        "--work-root",
        default=os.path.join(os.environ.get("TEMP", str(Path.home())), "LoRALensBuild"),
        help="临时构建工作目录（建议使用纯英文路径）",
    )
    args = parser.parse_args()

    work_root = Path(args.work_root).resolve()
    work_root.mkdir(parents=True, exist_ok=True)
    dist_dir = work_root / "dist"
    build_tmp = work_root / "pyinstaller_work"
    spec_dir = work_root / "spec"
    for d in (dist_dir, build_tmp, spec_dir):
        d.mkdir(parents=True, exist_ok=True)

    frontend_arg = f"{PROJECT_DIR / 'frontend'};frontend"
    assets_arg = f"{PROJECT_DIR / 'assets'};assets"
    icon_file = PROJECT_DIR / "assets" / "icon.ico"

    # Windows 文件版本信息资源（右键属性 -> 详细信息）
    version_file = spec_dir / "version_info.txt"
    version_file.write_text(
        """# UTF-8
VSVersionInfo(
  ffi=FixedFileInfo(filevers=(1, 0, 2, 0), prodvers=(1, 0, 2, 0), mask=0x3f,
    flags=0x0, OS=0x40004, fileType=0x1, subtype=0x0, date=(0, 0)),
  kids=[
    StringFileInfo([
      StringTable('080404B0', [
        StringStruct('CompanyName', 'LoRA Lens'),
        StringStruct('FileDescription', 'LoRA Lens'),
        StringStruct('FileVersion', '1.0.2.0'),
        StringStruct('InternalName', 'LoRALens'),
        StringStruct('OriginalFilename', 'LoRA Lens.exe'),
        StringStruct('ProductName', 'LoRA Lens'),
        StringStruct('ProductVersion', '1.0.2.0')
      ])
    ]),
    VarFileInfo([VarStruct('Translation', [2052, 1200])])
  ]
)
""",
        encoding="utf-8",
    )

    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onefile",
        "--windowed",
        "--noupx",
        "--name",
        args.name,
        "--distpath",
        str(dist_dir),
        "--workpath",
        str(build_tmp),
        "--specpath",
        str(spec_dir),
        "--paths",
        str(PROJECT_DIR),
        "--add-data",
        frontend_arg,
        "--add-data",
        assets_arg,
        # 隐藏导入（WebView2 Windows 后端与 Pillow 格式支持）
        "--hidden-import",
        "webview.platforms.edgechromium",
        "--hidden-import",
        "webview.platforms.winforms",
        "--hidden-import",
        "clr",
        "--hidden-import",
        "pythonnet",
        "--hidden-import",
        "clr_loader",
        "--hidden-import",
        "PIL.Image",
        "--hidden-import",
        "PIL.PngImagePlugin",
        "--hidden-import",
        "PIL.JpegImagePlugin",
        "--hidden-import",
        "PIL.WebPImagePlugin",
        "--hidden-import",
        "PIL.GifImagePlugin",
        "--hidden-import",
        "PIL.BmpImagePlugin",
        "--hidden-import",
        "yaml",
        "--hidden-import",
        "tomllib",
        "--hidden-import",
        "numpy",
        "--collect-submodules",
        "yaml",
    ]
    if icon_file.is_file():
        cmd.extend(["--icon", str(icon_file)])
    cmd.extend(["--version-file", str(version_file)])
    cmd.append(str(PROJECT_DIR / "app.py"))

    print("[LoRALens] 开始执行 PyInstaller 打包…")
    print(" ".join(cmd))
    subprocess.run(cmd, cwd=str(work_root), check=True)

    built_exe = dist_dir / f"{args.name}.exe"
    if not built_exe.is_file():
        raise FileNotFoundError(f"打包完成但未找到预期 exe：{built_exe}")

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    dest = out_dir / f"{args.name}.exe"
    shutil.copy2(str(built_exe), str(dest))
    size_mb = dest.stat().st_size / (1024 * 1024)
    print(f"[LoRALens] 打包成功！最终文件：{dest}（{size_mb:.1f} MB）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
