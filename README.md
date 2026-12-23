# LoRA Lens・透镜

> 像透镜一样看清每一个 LoRA 的结构、底模与训练基底。

**License**：MIT ｜ **平台**：Windows 10 / 11（64-bit，WebView2）｜ **技术栈**：Python 3.10+ · WebView2 · Vanilla JS

**LoRA Lens・透镜** 是一款专为 Windows 本地工作流打造的 **LoRA / DoRA 元数据透视、训练参数体检、四维类型与特调基底标注、多模型参数对比、触发词拼装与 CivitAI 资料卡片管理工具**。采用 **Python 本地服务 + Windows 原生 WebView2 窗口 + 原生 JavaScript** 架构，遵循简洁直观的桌面交互设计，**核心解析 100% 离线可用**。

- **单文件免安装**：可打包为单个 `LoRA透镜.exe`（约 34 MB），双击即用，无需目标机器安装 Python。
- **Windows 11 风格窗控**：默认无边框模式下，细线 `—` `□` `×` 融入现有顶栏最右端，关闭键悬停红底白字，支持顶栏拖动与双击最大化；也可切换为 Windows 原生标题栏。
- **68 个 CivitAI 官方标签 + 特调基底第四维**：底模徽章严格采用 CivitAI 官方标签原名（如 `Anima` 配 `28层` / `40层` / `52层` 小灰字），独立的「训练基底（特调）」维度记录具体微调底模 Checkpoint，支持底模哈希反查。
- **大模型库级流畅度**：大元数据自动瘦身按需加载、300+ 项队列 DOM 与图片节点增量复用、标注保存毫秒级快路径。
- **隐私本地优先**：模型头解析、张量结构推断、训练参数合并、哈希计算与标注全部在本机完成，**绝不上传模型权重文件**。联网查询只发送哈希字符串、模型 ID 或搜索关键词。

## English Overview

**LoRA Lens (透镜)** is a privacy-first Windows desktop toolkit for inspecting LoRA / DoRA adapters and managing their metadata, training parameters and CivitAI cards. Built with a local Python backend, a native WebView2 window and vanilla JavaScript, it works fully offline for all local analysis.

Key capabilities:

- **68 official CivitAI base-model labels** with accurate `arch_family` grouping, plus dedicated **Anima layer sub-labels** (`28层` / `40层` / `52层` for standard / 2.9B / 3.8B block layouts) without inventing unofficial tags.
- **4th-dimension fine-tuned base tracking (`train_base`)**: distinguishes the exact fine-tuned checkpoint used for training from the base model architecture family, with checkpoint hash reverse lookup and an isolated local cache that never pollutes LoRA cards.
- **Training parameter profiler**: merges embedded safetensors metadata with sidecar YAML/TOML/JSON configs (AI-Toolkit, Kohya-ss, PEFT `adapter_config.json`, DiffSynth) with conflict-preserving dual values, reference range checks, bucket/dataset insights and per-epoch tag weighting.
- **Multi-model comparison**: up to 10 side-by-side columns mixing local files and online CivitAI models, including fine-tuned base rows, diff-only highlighting and frozen headers/columns.
- **Prompt builder & tag tools**: official/trigger word assembly, blacklist filtering, same-name `.txt` editing and UTF-8 BOM CSV export.
- **Windows 11 caption buttons or native title bar**: integrated `—` `□` `×` buttons at the far right of the top bar, drag-to-move and double-click maximize, taskbar-safe maximization, switchable in Settings.
- **Zero weight uploads & safe parsing**: only hashes or search keywords are sent online; `.ckpt` / `.pt` pickle files are never unpickled.

## 目录

- [运行环境与快速开始](#运行环境与快速开始)
- [启动参数](#启动参数)
- [原生窗口与右上角 Win11 窗控](#原生窗口与右上角-win11-窗控)
- [界面布局与五个主标签页](#界面布局与五个主标签页)
- [四维类型标注与本地持久化](#四维类型标注与本地持久化)
- [底模生态与官方标签矩阵](#底模生态与官方标签矩阵)
- [训练参数专页](#训练参数专页)
- [多模型参数对比](#多模型参数对比)
- [在线资料、手动关联与联网加固](#在线资料手动关联与联网加固)
- [批量处理、PNG 参数解析与偏好设置](#批量处理png-参数解析与偏好设置)
- [性能设计与实测数据](#性能设计与实测数据)
- [数据存放位置与隐私安全](#数据存放位置与隐私安全)
- [项目源码结构](#项目源码结构)
- [开发与测试](#开发与测试)
- [许可证](#许可证)

---

## 运行环境与快速开始

### 运行环境

- 操作系统：Windows 10 / Windows 11
- 运行时组件：Microsoft Edge WebView2 Runtime（Windows 11 及多数 Windows 10 系统已预装；若无，安装微软官方 WebView2 Runtime 即可）
- 从源码运行：Python 3.11+（推荐 Python 3.12）

### 方式一：直接使用打包好的单文件程序

若你已自行打包或从分发渠道获得 `LoRA透镜.exe`，把它放到任意文件夹双击启动即可，无需安装 Python。

### 方式二：从源码运行与自行打包

```powershell
# 1. 克隆仓库并进入项目目录
git clone https://github.com/clairwynn/lora-lens.git
cd lora-lens

# 2. 创建虚拟环境并安装运行依赖
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt

# 3. （可选）仓库已内置图标；如需重新绘制镜头图标可运行（--force 覆盖已有图标）
.\.venv\Scripts\python.exe tools/generate_icon.py

# 4. 直接启动桌面应用
.\.venv\Scripts\python.exe app.py

# 5. 打包单文件 exe（输出到当前目录的 dist\LoRA透镜.exe）
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe build_exe.py --out-dir "dist" --name "LoRA透镜"
```

> **关于应用图标**：仓库已内置 `assets/icon.png`（1024×1024）与多尺寸 `assets/icon.ico`，克隆后开箱即用。如需重新生成，`tools/generate_icon.py` 仅依赖 Pillow，加 `--force` 即可重新绘制同名图标。

---

## 启动参数

在命令行中运行 `LoRA透镜.exe`（或源码模式 `python app.py`）时可附加参数：

| 参数 | 说明 |
| --- | --- |
| `--browser` | 不弹出内嵌原生窗口，改为用系统默认浏览器打开界面（自动隐藏自定义右上角窗控） |
| `--serve-only` | 仅启动本地 HTTP 服务（用于自动化测试或外部宿主集成） |
| `--port <端口号>` | 指定本地服务监听端口，默认 `0`（由系统自动分配空闲端口） |
| `--data-dir <目录>` | 自定义配置、标注、绑定与缓存存放目录（默认 `%APPDATA%\LoRALens`） |
| `--ready-file <路径>` | 服务就绪后把 `{"url", "token", "pid"}` 写入指定 JSON 文件，供外部脚本读取 |

---

## 原生窗口与右上角 Win11 窗控

### 默认无边框（右上角窗控）设计细节

- **融入顶栏最右端，无额外窄栏、无左上交通灯**：最小化 `—`、最大化 `□`、关闭 `×` 三枚单色细线按钮（每枚宽 46px，高度撑满 64px 顶栏）排在「对比」「主题」「设置」「⋯ 更多」右侧的最末端；左上角直接显示镜头品牌标识与队列工具。
- **标准 Windows 交互手感**：
  - **关闭键 `×` 贴紧窗口最右上角**：宽度与顶栏等高对齐，鼠标悬停变为 Win11 标准红底（`#C42B1C`）白 `×`；最小化、最大化悬停为柔和浅灰底（深色模式下为浅白半透明底）。
  - **最大化 / 还原图标自动切换**：最大化时 `□` 自动变为前后双框「还原」图标，再点一次恢复窗口尺寸；顶栏状态在窗口尺寸变化时自动同步。
  - **顶栏空白处拖动与双击最大化**：按住顶栏空白区域可 1:1 平滑拖动窗口，双击顶栏空白处切换最大化 / 还原（按钮、输入框、徽章、下拉菜单上双击不会误触最大化）。
  - **最大化精确贴工作区**：通过 `WM_NCCALCSIZE` 与 `WM_GETMINMAXINFO` 对齐显示器工作区（`rcWork`），最大化时**不会遮挡 Windows 任务栏**，也不会产生白边或黑边。
  - **顶栏拖动区域安全声明**：使用 WebView2 非客户区拖动能力（`IsNonClientRegionSupportEnabled`）配合 `app-region: drag` / `no-drag`，交互按钮区域全部排除在拖拽区之外。
- **无四边四角拉伸热区**：移除了四边四角的隐形拉伸热区，窗口边角干净，不会误触发改变窗口尺寸。
- **切换为 Windows 原生标题栏**：打开 **设置 → 通用 → 窗口标题栏模式**，选择「无边框（右上角窗控）」或「Windows 原生标题栏」，保存后**重启应用完全生效**。原生模式下自定义右上角按钮自动隐藏，恢复系统标题栏与四边缩放。
- **浏览器模式安全隐藏**：通过 `--browser` 在普通浏览器中打开时，没有原生窗口宿主环境（`window.__LENS_FRAMELESS__` 为假且原生 `win_control` 桥不可用），右上角窗控自动保持隐藏。

---

## 界面布局与五个主标签页

### 窗口结构

- **左侧边栏**：品牌标识、**导入模型 / 导入文件夹** 按钮、独占整行的搜索框（支持按模型名、家族、用途分类过滤），下方为紧凑队列；底部为 **批量处理** 与 **设置**。
- **顶栏**：模型文件名、格式胶囊与中间省略的路径（点击复制完整路径）；右侧为 **「对比 (N)」**、**主题切换**（浅色 / 深色切换）、**设置**、**「⋯ 更多」** 下拉菜单，以及无边框模式下的 **右上角 Win11 窗控**。
- **「⋯ 更多」下拉菜单**：所在目录、复制路径、**PNG / WebP 图片参数解析…**、**底模 / 任意哈希反查…**、从队列移除当前模型。
- **副工具栏（标签栏右侧）**：只显示最克制的计数信息（如标签页显示「已选 N 个标签」、元数据页显示字段数）。

### 五个主标签页（固定顺序）

**`概览` | `训练参数` | `标签与提示词` | `元数据` | `在线资料`**

1. **概览**：Hero 大卡（封面大图、标题、**底模标签徽章（可带层数小灰字） / 用途分类徽章 / 网络结构徽章 / 训练基底胶囊**、内嵌元数据标识、核心指标——网络类型、Rank / Dim、Alpha、LoRA 参数量、张量数量与精度、文件大小，以及大图、所在目录、查看完整训练参数 / 编辑元数据 / 加入对比按钮）+ **「作者记录的触发词 / 备注」轻卡**（点击单个词复制，一键装入拼装栏）。
2. **训练参数**：训练超参与结构透视专页（详见下文）。识别为 **Anima LLLite** 模块时自动归入「工具增强」用途并提示：LLLite 属于模型补丁（Model Patch）而非普通 LoRA，应放入 `ComfyUI/models/model_patches/` 目录并使用 **`Load Model Patch`** 节点加载，不要放进普通 `Load LoRA` 节点。
3. **标签与提示词**：顶部提示词拼装栏（权重、复制提示词、复制 LoRA 串、装入 CivitAI 触发词、写入同名 `.txt`）；「官方 / 作者标注触发词」快捷卡与训练标签统计（过滤通用非触发词、仅看高置信触发词候选、装入 Top 20、黑名单开关）；底部为**同名 `.txt` 备注与触发词文件编辑卡**（明确区分「填入框内未写盘」与「保存 .txt 写盘」）。
4. **元数据**：键值表格与 JSON 高亮源码双模式，支持键值增删改与未定义字段过滤。**大元数据瘦身安全机制**：内嵌超大词频表时普通视图只下发精简头部并标记 `metadata_slim`；切到「元数据」标签自动通过 `files/metadata` 拉取完整字段再编辑，**原位保存不会把未加载的标签键抹掉**。写回仅限 `.safetensors`（可选 `.bak` 备份并写后校验），`.gguf` 只读，绝不反序列化 `.ckpt` / `.pt`。
5. **在线资料**：顶部紧凑状态条（匹配状态徽章 + 可点击复制的哈希胶囊 + **哈希反查**、**重算哈希**、**在线查询 / 刷新** 按钮），下方直接是资料卡片或匹配结果；已匹配卡片的手动匹配面板折叠进折叠区。

---

## 四维类型标注与本地持久化

从四个正交维度描述每一个模型，互不混淆：**「用的是什么底模架构家族」** 与 **「实际基于哪个特调 Checkpoint 训练」** 是两个独立维度。

| 维度 | 取值与来源 | 修改方式 |
| --- | --- | --- |
| **用途分类** | 9 个预置类：**角色人物、画风风格、服装穿搭、动作姿势、场景背景、概念特效、图像编辑、加速/蒸馏、工具增强**，加上 **未分类**。自动预判优先级：手动指定 > 本地已缓存 CivitAI 卡片标签 > 所在文件夹名 > 内嵌/训练备注/文件名关键词。Anima LLLite 自动归入「工具增强」。 | 点击概览 / 训练页的用途徽章，或右键队列项选择「修改用途分类」 |
| **底模标签（家族）** | **68 个 CivitAI 官方标签预设**，严格使用官方原名，也支持输入任意自定义名称。可搜索弹窗支持 ↑↓ 方向键切换高亮候选、Enter 直接保存，修改后本地记忆（优先级最高）。 | 点击详情/概览的底模徽章，或右键队列项选择「修改底模家族」。**队列里的彩色小胶囊为纯展示，点击不误弹窗** |
| **网络算法结构** | 由权重矩阵与张量键结构实测推断：**LoRA**、**DoRA**（含 `dora_scale` 检测）、**LoKr / LoHa (LyCORIS)**、**LoCon（含卷积层）**，以及 GGUF 量化模型、LLLite 补丁、VAE / Embedding / Checkpoint 等类型识别。 | 自动实测判定（概览与训练页展示） |
| **训练基底（特调） `train_base`** | 识别具体用于训练的基础 Checkpoint（如 `WAI-illustrious-SDXL v14`、`NoobAI-XL v1.1`、`krea-2-raw` 等）。优先级：**手动指定 > 底模哈希反查缓存 > 旁车训练配置底模名 > 内嵌 `ss_sd_model_name` > 内置特调库弱提示**。 | 点击概览的「训练基底」胶囊、训练页「设置训练基底」，或在底模哈希反查结果卡点击「采用为训练基底」 |

### 训练基底色点含义

- **蓝点（`.tb-manual`）**：用户手动指定（本地记忆，优先级最高）；
- **绿点（`.tb-confirmed`）**：已确认来源（底模哈希反查命中缓存、旁车配置声明或内嵌 `ss_sd_model_name` 明确记录）；
- **紫点（`.tb-special`）**：内置特调库推测命中的社区特调底座；
- **灰点（`.tb-official`）**：官方原始基础底座或未识别（此时不强行贴「特调」标签）。

### 本地标注与队列交互

- **持久化位置**：手动指定的用途分类、底模标签覆盖、训练基底 `train_base` 与配置文件关联记录保存在 `%APPDATA%\LoRALens\annotations.json`（或 `--data-dir` 指定目录），采用原子写入，**绝不修改模型权重文件**。手动覆盖项提供「恢复自动识别 / 重置」。
- **队列交互**：左侧对比勾选圆圈勾选即加入对比；右侧圆点表示本地解析 / 在线卡片 / 未保存状态。队列项显示彩色家族胶囊（Anima 附带 28/40/52 层小灰字）、用途分类徽章与 Rank / 格式标识；**胶囊只展示不弹窗，修改走右键菜单或详情徽章**。

---

## 底模生态与官方标签矩阵

内置 `_CATALOG_ROWS` 生态目录与 **68 项官方标签预设**，将 **CivitAI 展示标签（`value`）** 与 **本地权重结构族（`arch_family`）** 分开建模：

> **核心原则：只有 `arch_family` 相同的模型，才代表本地权重结构互通。** 官方标签细分不代表底层结构不同，反过来名字相近也不代表权重通用。

| 生态系 | CivitAI 官方标签示例（`value`） | 本地 `arch_family` 与互通要点 |
| --- | --- | --- |
| **Anima 系** | `Anima`、`Anima Turbo` | 统一显示官方 `Anima`（或 `Anima Turbo`）徽章，并附 **28层 / 40层 / 52层** 小灰字：28 层对应标准 Anima（内部结构族 `Anima`），≥40 块对应社区层扩展 **Anima 2.9B**（内部结构族 `Anima-2.9B`，显示 `40层`），≥52 块对应 **Anima 3.8B**（内部结构族 `Anima-3.8B`，显示 `52层`）。**不伪造非官方型号标签**，同时提示不同层数模型间的层对应关系。 |
| **Flux.2 Klein** | `Flux.2 Klein 4B`、`Flux.2 Klein 4B-base`、`Flux.2 Klein 9B`、`Flux.2 Klein 9B-base` | 完整保留 `-base` 后缀官方标签；`4B` 与 `4B-base` 同属 `arch_family = Flux.2 Klein 4B`（权重结构互通），`9B` / `9B-base` 同属 `Flux.2 Klein 9B`（与 4B 不互通）。另含 `Flux.2 D`。 |
| **Z-Image** | `ZImageBase`、`ZImageTurbo` | 按 CivitAI 官方 key **无连字符**原名显示。 |
| **Qwen 系** | `Qwen`、`Qwen 2`、`Qwen 2.1`、`Qwen 2.1 Turbo`、`Qwen 3` | 一代 Qwen-Image 的官方标签原名是 **`Qwen`**（内部 `arch_key` 为 `Qwen-Image`）。 |
| **MOSS-Image** | `MOSS Image`、`MOSS Image Turbo` | CivitAI 官方标签**无连字符**（内部 `arch_key` 为 `MOSS-Image`）；支持 Base / SFT / Edit 变体与 PEFT `adapter_config.json` 识别。 |
| **SDXL 与衍生官方标签** | `SDXL 1.0`、`Illustrious`、`NoobAI`、`Pony`、`SDXL Lightning`、`SDXL Turbo` 等 | CivitAI 上各自独立标签，但 `arch_family` **均为 `SDXL`**——本地权重结构互通，训练参考区间同属 SDXL 生态。 |
| **Pony V7（特例）** | `Pony V7` | **属于 `AuraFlow` 架构而非 SDXL**，不按 SDXL 兼容性处理。 |
| **Krea 系** | `Krea 2`、`Krea 2 Turbo`、`Krea 3` | Krea 2 为独立单流 DiT（非 Flux 衍生），与 `Flux.1 Krea`（Flux.1 衍生）严格区分；惯例在 `Krea 2`（RAW）训练、`Krea 2 Turbo` 推理。 |
| **Flux.1 / SD3 / AuraFlow 等** | `Flux.1 D`、`Flux.1 S`、`Flux.1 Krea`、`Flux.1 Kontext`、`Chroma`、`Flux.3`、`Flux.3 Klein`、`AuraFlow`、`SD 3`、`SD 3.5`、`Kolors`、`Lumina`、`HiDream`、`SD 1.5`、`SD 2.1` 等 | `Kolors` 为官方原名；纯在线 / 闭源标签（如 `Seedream`、`Imagen4`、`Nano Banana`、`OpenAI` 等）在在线卡片原样透传展示，不进入本地结构推断与训练区间。 |
| **GGUF 量化模型** | 按张量形状与 GGUF 头推断（如 `Flux.1 D`） | 只读解析 GGUF 头部内嵌元数据与量化类型（如 Q4_K_M），不修改文件。 |

### 底模哈希反查与独立缓存

- 在训练基底弹窗粘贴 **64 位 SHA-256** 底模哈希点击「反查底模」，即通过 CivitAI `model-versions/by-hash/` 查出底模全名、版本名与官方底模标签，可一键 **「采用为训练基底」** 或打开 CivitAI 页面。
- **独立缓存 `base_hash_cache.json`**（结构 `{"version": 1, "items": {...}}`）：结果写入专属缓存，**绝不写入 LoRA 自身的卡片缓存**，不会把底模 Checkpoint 卡片错挂到 LoRA「在线资料」页。
- **缓存策略**：本地命中秒回；404「未收录」结果做 **24 小时负缓存**，而**网络超时/代理异常不写负缓存**；若输入哈希恰好等于当前 LoRA 自身 SHA-256，会明确拒绝当作底模哈希。
- 查询任意其他哈希（如另一个 LoRA 的哈希）可使用在线页 **「哈希反查」** 或 **顶栏「⋯ 更多 → 底模 / 任意哈希反查…」**。

---

## 训练参数专页

### 1. 顶栏标签行与配置文件关联条

- 显示 **底模标签 / 用途分类 / 网络结构** 徽章与 **「设置训练基底」** 入口，右侧提供 **加入对比** 与 **关联配置文件…**。
- **旁车训练配置自动关联与合并**：
  - **同名优先**：查找同名的 `*.yaml` / `*.yml` / `*.toml` / `*.json` 文件自动关联。
  - **通用命名防误配**：`adapter_config.json`、`config.yaml`、`train.toml` 等通用名**仅当同目录候选模型不超过 5 个时**才自动套用，避免错套给整目录模型。
  - 支持 **AI-Toolkit**（展开 `config.process` 中的 `sd_trainer` 与 `model` / `network` / `train` / `datasets` 段）、**Kohya-ss**（TOML 扁平与嵌套键）、**PEFT `adapter_config.json`** 与 **DiffSynth** 常见配置。YAML 由内置 PyYAML 解析。
  - 下拉框可切换同目录其它配置文件、手动浏览选择或选择「不关联」，关联关系记入 `annotations.json`。

### 2. 训练参数体检与参考区间（5 格卡片）

针对当前底模生态匹配参考区间（SD 1.5、SD 2.x、SDXL 系、Flux.1 系、Flux.2、Krea 2、MOSS-Image、Qwen-Image、SD 3 / 3.5 等）：

| 体检卡 | 检查内容 |
| --- | --- |
| **Alpha ÷ Dim 缩放比** | 常见 LoRA 缩放比约 0.5~1.0×Dim，偏离时温和提示 |
| **学习率检查** | 对照生态常见 lr 区间；检测到 **Prodigy / DAdapt / Automagic / Schedule-Free / Muon** 等自适应优化器时自动豁免说明（如 Prodigy 常设 lr=1），不误报 |
| **Rank / 网络维度** | 对照生态常见 Rank 范围（优先取实测 Rank） |
| **训练步数** | 对照生态常见 max_train_steps 区间 |
| **有效批次估算** | 批大小 × 梯度累积步数辅助参考 |

所有体检结论均标注 **「社区常见经验参考 · 非硬性标准」**，底部可展开「结构推断与底模家族判定依据」。

### 3. 七组参数手风琴（内嵌 + 配置 + 推断合并）

1. **网络结构与 Rank**（Dim、Alpha、网络模块、Dropout、conv_dim/alpha、network_args、target_modules、实测 Rank 与模块覆盖分布）
2. **学习率与优化器**（unet_lr、text_encoder_lr 各档、optimizer_type、optimizer_args、lr_scheduler、warmup 等）
3. **步数、批次与精度**（max_train_steps、epochs、train_batch_size、gradient_accumulation_steps、mixed_precision 等）
4. **分辨率、分桶与数据集**（resolution、bucket 开关与步长、数据集目录等）
5. **标签与正则化策略**（caption_extension、shuffle_caption、keep_tokens、caption_dropout、正则化集与标签词频统计）
6. **噪声与损失细节**（noise_offset、multires_noise、min/max_snr_gamma、loss_type 等）
7. **其它元数据与配置字段**（如配置文件声明的 `model.arch`、`model.name_or_path` 等）

- **来源徽章**：绿色 **内嵌元数据**、蓝色 **配置文件**、灰色 **结构推断**。
- **冲突并列显示**：内嵌与旁车配置记录不同值时**并列显示并标注来源**，不静默覆盖。
- 支持来源筛选（全部/内嵌/配置/推断）、全部展开/收起、关键词搜索与嵌套键值展开。

### 4. 数据集分桶与标签训练量透视

- **数据集分桶与样本透视**：按 `ss_bucket_info` 展示分辨率分桶与图片数；解析 `ss_dataset_dirs` 计算各子集**图片数、repeat 与每轮样本曝光量（图片数 × repeat）**。
- **标签训练量透视**：统计 **出现次数 / 覆盖率 / 每 Epoch 估算训练次数（按子集 repeat 加权）**，支持三种口径排序与过滤；标记覆盖率 ≥80% 的 **常驻词**；**点击标签即可加入提示词拼装栏**。

---

## 多模型参数对比

对比通过顶栏 **「对比 (N)」** 唤起宽屏大弹窗（最多并排 **10 列**，关闭后当前对比列表保留）：

- **本地 + 在线自由混排**：每列标明来源与底模徽章，提供「触发词」「打开」「转本地」「网页」和「×」移除。
- **多种拉入方式**：队列勾选圆圈、右键「加入对比」或 **「将同分类（「××」）全部加入对比」**、详情页「加入对比」、弹窗顶部 **「批量添加同类型…」下拉框**、右上角 **在线搜索框**（关键词搜索或粘贴链接 / ID 直接添加在线列）。
- **40+ 对比维度**：按主题分组折叠展示 **用途分类、底模标签（含 Anima 层数）、训练基底（特调）、CivitAI `baseModel`、网络结构类型（LoRA / DoRA 等）**、实测 Rank、Dim、Alpha、缩放比、模块覆盖、参数量、文件大小、学习率与优化器、步数批次、分辨率分桶与触发词重合情况。
- **只看差异**：iOS 开关自动隐藏完全相同的行，并高亮差异单元格列。
- **双冻结滚动**：左侧维度列与顶部模型表头同时冻结；顶部实时显示列数与触发词两两平均重合度。

---

## 在线资料、手动关联与联网加固

联网功能为可选增强；完全离线时本地解析、结构推断、训练参数透视、对比与标签工具全部正常工作。

- **标准哈希**：严格取权重数据区 SHA-256 前 12 位的标准 **AutoV3**（跳过 8 字节头长度 + JSON Header），兼容参考 **10 位 AutoV2**；哈希结果带缓存。
- **代理与加速链路**：支持跟随系统代理（注册表读取 Windows 代理设置）、自定义 HTTP / SOCKS5 代理与直连；查询采用 **CivitAI 官方优先 + 镜像并发竞速 + 网络异常直连兜底**。
- **状态区分**：明确区分「哈希未收录」（重保存、合并、量化或自训模型常见）与「网络 / 代理异常」，提供重试与网络诊断按钮；前端仅对幂等接口最多自动重试 2 次，写操作绝不自动重试。
- **通用哈希反查弹窗**：粘贴任意 SHA-256 / AutoV3 / AutoV2 查询 CivitAI 归属版本，支持一键「关联到当前模型」或加入对比。
- **手动搜索与链接 / ID 关联**（哈希不一致也能拿资料）：
  - **方式一 · 按名称搜索**：自动预填文件名关键词并提供「文件名」「模型内嵌标题」一键换词；候选卡片显示封面、版本、底模标签、类型与触发词，可点「关联此模型」绑定，也可点「+ 对比」只加对比不改绑定。内置搜索序号竞态保护。
  - **方式二 · 粘贴链接或模型 ID**：支持官方/镜像链接或纯数字模型 ID，立即获取并关联。
  - **持久化**：保存在本地 `bindings.json`，只写入对应版本（`ver_{version_id}`）缓存，**不污染真实哈希索引**；点「解除关联」恢复按真实哈希匹配。
- **NSFW 与图片安全**：成人内容封面默认高斯模糊遮罩，点击才显示；图片下载不携带 API `Authorization` 头，经 PIL 校验后原子缓存，按图片哈希加锁并做锁内二次检查，多模型并发加载同一封面只下载一次。

---

## 批量处理、PNG 参数解析与偏好设置

### 批量处理与汇总导出

- **汇总导出在前**：一键导出当前队列为 **带 UTF-8 BOM 的 CSV**（Excel 直接打开不乱码）。导出列与后端 `SUMMARY_COLUMNS` 严格同步（含 **「底模标签」**、**「训练基底（特调）」** 等 27 个字段，由专门回归测试校验前后端键名与表头一致）。
- **标签清洗折叠在后**：通用词黑名单清洗、按覆盖率清理低频词等批量 `.txt` 清洗选项默认折叠收纳。

### PNG / WebP 图片生成参数解析

通过 **顶栏「⋯ 更多 → PNG / WebP 图片参数解析…」** 打开，支持拖入图片或输入路径：

- 解析 A1111 / Forge 参数文本、ComfyUI `prompt` / `workflow` JSON 中的 LoRA 节点与 KSampler 参数，以及 NovelAI 常见 `Comment` 参数。
- 提取正负面提示词、种子、尺寸、步数、CFG 与挂载的 LoRA 列表，支持复制提示词或 **一键装入提示词拼装栏**。

### 偏好设置（5 个分类）

1. **通用**：自动计算哈希、计算哈希后自动查询在线资料、默认开启 `.bak` 备份 3 个开关，以及 **窗口标题栏模式** 下拉框。
2. **外观**：浅色 / 深色 / 跟随系统分段切换。
3. **联网与代理**：**网络连接诊断**（分项显示官方 API 与镜像源可用性和毫秒延迟、系统代理检测结果）、代理方式、自定义代理地址与镜像回退配置。
4. **标签与黑名单**：**触发词候选覆盖率阈值（%）**（默认 80%）与黑名单词表编辑。
5. **数据与备份**：查看数据目录、清理缓存、导出/导入设置 JSON 备份、重置全部设置，并附键盘快捷键速查。

### 键盘快捷键

| 功能 | 快捷键 |
| --- | --- |
| 导入模型文件 | `Ctrl + O` |
| 导入文件夹 | `Ctrl + Shift + O` |
| 保存元数据 | `Ctrl + S` |
| 聚焦队列搜索框 | `Ctrl + F` |
| 关闭当前弹窗 | `Esc` |

---

## 性能设计与实测数据

针对大模型库与超重训练元数据场景做了多项优化（以下数据来自 311 项队列——含 300 项批量样本与 11 个精细特征样本——的自动化测试实测）：

1. **大元数据瘦身（`metadata_slim`）**：超大 `ss_tag_frequency` 等字段按需加载，切换模型与保存不再搬运数 MB JSON。
2. **队列 DOM 与封面图 100% 增量复用**：`_orderQueueDom` 游标移动算法保持节点身份，连续切换选中模型时 **311 个行节点与封面图片元素引用 100% 不变**，封面不闪白重载。
3. **快速点选**：311 项队列连续 20 次点选切换界面响应 **平均约 70ms**。
4. **标注更新毫秒级快路径**：`annotations/update` 轻量内存合并 + 原子写入，实测后端处理 **平均约 6.3ms（P95 约 7ms）**，含本地 HTTP 往返 **平均约 8.6ms**；保存后立即局部更新行内徽章而不整表刷新。
5. **多级缓存**：文件哈希缓存（大小与修改时间未变不重算）、CivitAI 卡片缓存、缩略图 LRU 缓存（上限 300 张）与图片并发下载锁。

---

## 数据存放位置与隐私安全

默认所有个人数据保存在 **`%APPDATA%\LoRALens\`**（可用 `--data-dir` 覆盖），**不写入软件所在目录，也不主动改动模型文件**：

```text
%APPDATA%\LoRALens\
├── config.json           # 主题、窗口标题栏模式、代理与镜像、开关与黑名单阈值等设置
├── annotations.json      # 本地用途分类 / 底模标签覆盖 / 训练基底 train_base / 配置关联标注
├── bindings.json         # 手动搜索或链接绑定的 CivitAI 卡片关联记录
├── base_hash_cache.json  # 底模哈希反查专属缓存（24h 未命中负缓存，不污染 LoRA 卡片）
├── cache\                # 哈希计算结果与 CivitAI LoRA 卡片缓存
└── image_cache\          # 校验后的在线图片缩略图本地缓存
```

- **模型权重零上传**：联网只发送哈希字符串、模型 ID 或文本关键词。
- **写回安全**：仅在「元数据」页主动保存并确认时原位重写 `.safetensors` 头部；开启备份时先生成 `.bak` 文件，写回后重读校验。
- **零危险反序列化**：`.ckpt` / `.pt`（PyTorch pickle）绝不执行 `pickle.load` / `torch.load`，仅做文件哈希查询与同名文件联动，避免恶意代码执行风险；GGUF 只读解析。
- **本地服务鉴权**：内置 HTTP 服务每次启动生成随机访问令牌并绑定 `127.0.0.1` 回环地址，接口请求需校验令牌或会话 Cookie，防止本机其它网页越权调用。

---

## 项目源码结构

```text
lora-lens/
├── app.py                        # 桌面入口：参数解析、WebView2 原生窗口、右上角 Win11 窗控无边框宿主、随机令牌鉴权
├── build_exe.py                  # PyInstaller 单文件打包脚本
├── requirements.txt              # 运行依赖：pywebview、httpx[socks]、Pillow、PyYAML
├── requirements-dev.txt          # 开发与测试依赖：pyinstaller、pytest、safetensors、numpy
├── LICENSE                       # MIT 开源许可证
├── .gitignore
├── README.md
├── assets/                       # 内置品牌应用图标（icon.png 与 icon.ico）
├── tools/
│   └── generate_icon.py          # 纯 Pillow 镜头风格图标生成脚本（默认不覆盖已有图标，--force 强制覆盖）
├── backend/
│   ├── __init__.py
│   ├── config.py                 # 配置读写（含 windowTitleBar）、目录解析与原子持久化
│   ├── safetensors_io.py         # safetensors 头部流式读取与安全写回
│   ├── analyzer.py               # 张量键/形状结构分析、LoRA/DoRA/LoKr/LoHa/LoCon/LLLite 判定
│   ├── profiles.py               # 底模生态识别、68 个官方标签预设、Anima 层数结构族与训练参考区间
│   ├── train_base.py             # 训练基底（特调）识别与底模哈希反查独立缓存
│   ├── training.py               # 训练参数合并、旁车配置解析、体检、分桶与标签透视
│   ├── annotations.py            # 四维本地标注原子存储与快路径更新
│   ├── tags.py                   # 标签词频统计、黑名单过滤与触发词候选推荐
│   ├── fields.py                 # 元数据字段分组与中文化标签格式化
│   ├── gguf_reader.py            # GGUF 头部元数据与量化类型只读解析
│   ├── image_params.py           # PNG / WebP 生成参数解析
│   ├── local_files.py            # 同名文件联动、目录扫描与 SUMMARY_COLUMNS 汇总导出
│   ├── online.py                 # CivitAI API、哈希计算、代理与镜像竞速、手动绑定与图片代理缓存
│   ├── service.py                # 服务聚合层：metadata_slim 瘦身、接口装配与分发
│   └── server.py                 # 本地 HTTP 服务、令牌鉴权、静态资源与图片代理路由
├── frontend/
│   ├── index.html
│   ├── css/
│   │   └── apple.css             # 浅色/深色主题变量、卡片、开关与右上角 Win11 窗控样式
│   └── js/
│       ├── api.js                # 请求封装（令牌注入、幂等接口有限重试）
│       ├── app.js                # 主状态、右上角窗控绑定、顶栏交互、队列增量渲染与右键菜单
│       ├── state.js              # 全局状态与常量
│       ├── ui.js                 # 弹窗、确认框、toast、复制与上下文菜单组件
│       ├── icons.js              # 内联 SVG 图标集
│       ├── overview.js           # 概览 Hero 与触发词轻卡
│       ├── training.js           # 训练参数专页视图
│       ├── taxonomy.js           # 底模标签与训练基底选择弹窗（可搜索、键盘导航）
│       ├── compare.js            # 多模型参数对比弹窗
│       ├── tags.js               # 标签拼装栏与同名 .txt 编辑
│       ├── editor.js             # 元数据键值/JSON 编辑（自动处理 metadata_slim 全量拉取）
│       ├── online.js             # 在线卡片、哈希反查弹窗与手动匹配面板
│       ├── image_params.js       # PNG/WebP 参数解析弹窗
│       ├── batch.js              # 批量汇总 CSV 导出与标签清洗
│       └── settings.js           # 偏好设置五页签
└── tests/                        # pytest 自动化测试套件（13 个测试文件，共 58 项）
    ├── test_backend.py
    ├── test_autov3_and_manual.py
    ├── test_module_groups.py
    ├── test_online_and_server.py
    ├── test_image_fallback.py
    ├── test_image_params.py
    ├── test_image_cache_race.py
    ├── test_profiles_and_keys.py
    ├── test_new_families_and_perf.py
    ├── test_training_panel.py
    ├── test_annotations_api.py
    ├── test_export_columns_sync.py
    └── test_console_redirect.py
```

---

## 开发与测试

```powershell
# 安装开发依赖并运行全部后端测试（58 项）
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe -m pytest tests -q

# 前端脚本语法检查（需本机安装 Node.js，可选）
Get-ChildItem frontend/js/*.js | ForEach-Object { Get-Content $_.FullName -Raw | node --input-type=module --check }
```

打包脚本使用 PyInstaller `--onefile --windowed`（默认产物名 `LoRA透镜.exe`），自动打入 `frontend/` 与 `assets/`，并包含 PyYAML、`tomllib`、`pythonnet`（WinForms 后端）与 EdgeChromium 平台支持。前端为纯原生 HTML/CSS/ES Modules，无打包构建步骤，修改后重启应用或重新打包即可生效。

---

## 许可证

本项目代码采用 **[MIT License](LICENSE)** 开源。

- 在线资料数据来自 [CivitAI](https://civitai.com/) 公开 API，模型与封面版权归各自作者所有；联网使用时请遵守 CivitAI 服务条款。
- 本工具仅作为本地元数据查看与辅助工作流软件；使用模型生成内容时请同时遵守对应底模与 LoRA 作者各自的模型许可证。
