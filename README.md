# LoRA Lens・透镜

Windows 上的 LoRA / DoRA 元数据查看与训练参数检查工具。

LoRA / DoRA metadata viewer and training parameter inspector for Windows.

## 功能

- 离线读取 `.safetensors` 元数据，只读解析 `.gguf` 头部信息；`.ckpt` / `.pt` 只算文件哈希，不做反序列化。
- 根据权重矩阵和张量键推断网络结构（LoRA、DoRA、LoKr / LoHa、LoCon 等），统计 Rank、Alpha、参数量和模块覆盖。
- 按 CivitAI 官方标签体系标注底模家族；Anima 区分标准版、2.9B（40 层）和 3.8B（52 层）并在徽章旁标出层数。
- 识别训练时使用的具体微调底模（训练基底），也支持粘贴底模的 SHA-256 到 CivitAI 反查来源。
- 合并内嵌元数据和旁边的 YAML / TOML / JSON 训练配置（兼容 AI-Toolkit、Kohya-ss、PEFT `adapter_config.json`、DiffSynth 的常见写法），检查学习率、Alpha/Dim、Rank、步数和批次是否在常见区间，不一致的数值并排显示。
- 查看数据集分桶、标签出现次数、覆盖率和每个 epoch 的估算训练次数。
- 最多 10 个模型并排对比参数，本地文件和 CivitAI 在线模型可以混着放，支持只看差异。
- 提示词拼装与触发词筛选，编辑同名 `.txt` 文件，导出 Excel 直接打开的 CSV 汇总表；能解析 PNG / WebP 图片里的生成参数。
- 自训、合并或重保存过的模型哈希在 CivitAI 查不到时，可以按名称搜索或粘贴链接 / 模型 ID 手动关联卡片。
- 用途分类、底模标签和训练基底的手动修改只存在本地，不改权重文件。在「元数据」页主动写回 `.safetensors` 时默认先生成 `.bak` 备份再写入。

## 运行

环境要求：Windows 10 / 11（需安装 WebView2 Runtime），Python 3.11+。

```powershell
git clone https://github.com/clairwynn/lora-lens.git
cd lora-lens
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe app.py
```

打包成单文件 exe（不用 Python 环境也能跑）：

```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe build_exe.py --out-dir "dist" --name "LoRA透镜"
```

打包结果在 `dist\LoRA透镜.exe`。图标已放在 `assets/` 下，打包会自动带上；如需重新绘制可运行 `python tools/generate_icon.py --force`。

### 启动参数

在 `python app.py` 或打包后的 exe 后面加：

| 参数 | 作用 |
| --- | --- |
| `--browser` | 不弹桌面窗口，用系统默认浏览器打开（浏览器里不显示自定义窗控） |
| `--port <端口>` | 指定本地服务端口，默认自动挑空闲端口 |
| `--data-dir <目录>` | 自定义配置和缓存目录，默认在 `%APPDATA%\LoRALens` |
| `--serve-only` | 只启动本地 HTTP 服务，不弹窗口，方便外部脚本调用 |

## 界面与快捷键

- 默认无边框，最小化 / 最大化 / 关闭按钮在顶栏最右侧，关闭键悬停变红；顶栏空白处可拖动，双击最大化，最大化时不遮任务栏。
- 习惯原生窗口可以在「设置 → 通用 → 窗口标题栏模式」切到 Windows 原生标题栏，重启后生效；四边拉伸缩放仅在原生模式下开启。
- 主界面五个标签页：概览、训练参数、标签与提示词、元数据、在线资料。支持浅色 / 深色主题。
- 队列项左侧圆圈用来勾选加入对比；队列里的彩色家族胶囊只做展示，改底模标签点右侧详情的徽章或在队列项上右键。
- 快捷键：`Ctrl+O` 导入文件、`Ctrl+Shift+O` 导入文件夹、`Ctrl+S` 保存元数据、`Ctrl+F` 搜索队列、`Esc` 关闭弹窗。

## 联网与隐私

- 本地解析、结构推断、训练参数检查和标注都不联网，也不会上传模型权重。联网时只发送哈希值、模型 ID 或搜索关键词。
- 不联网时除了「在线资料」页，其它功能照常使用。
- 查询 CivitAI 时优先走官方接口，失败会自动尝试镜像源；在「设置 → 联网与代理」里可以填 HTTP / SOCKS5 代理或做连接诊断。
- 成人内容封面默认模糊遮挡，点击图片下载接口时不会附带 CivitAI API 的 Authorization 头。
- 设置、手动标注、卡片绑定和缓存统一保存在 `%APPDATA%\LoRALens\`，不会往模型所在目录写配置文件。
- 本地 HTTP 服务只监听 `127.0.0.1`，每次启动生成随机访问令牌，其它网页无法直接调用接口。

## 测试

```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe -m pytest tests -q
```

## 许可证

代码采用 MIT 协议开源，见 [LICENSE](LICENSE)。

在线卡片数据来自 [CivitAI](https://civitai.com/) 公开 API，模型和封面版权归各自作者所有；模型权重与生成内容的使用请遵守对应作者公布的许可证。
