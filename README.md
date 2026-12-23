# LoRA Lens・透镜

Windows 上的 LoRA / DoRA 本地元数据与权重分析工具。支持 `.safetensors` 元数据读写、`.gguf` 头部只读查看；`.ckpt` / `.pt` 只读取基础信息，不做反序列化。

## 下载与运行

在 Releases 下载 `LoRA-Lens-v1.0.4.exe` 直接运行。需要 Windows 10 / 11 和 WebView2 Runtime。

也可以从源码运行（Python 3.11+）：

```powershell
git clone https://github.com/clairwynn/lora-lens.git
cd lora-lens
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe app.py
```

打包单文件 exe：

```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe build_exe.py --out-dir "dist" --name "LoRA-Lens"
```

## 四个主分类

- 概览：本地封面档案与在线资料合并在一张三栏大卡中。左侧封面支持本地图与在线例图切换、同图柔光铺底、保存封面到模型目录；中间显示名称、底模与分类徽章、6 项核心规格、可复制的 AutoV3 / SHA-256 哈希（计算完成后自动刷新）与内嵌备注，成人内容例图按单张解锁模糊遮挡；右侧在线资料按权重区 SHA-256 或 AutoV3 匹配 CivitAI（改内嵌元数据不影响匹配），显示作者、版本、热度、触发词与标签，支持复制触发词、跳转网页、展开作者介绍，未命中时可按关键词搜索或粘贴链接 / 模型 ID 手动关联。
- 训练与标签：只读取当前文件内嵌的训练参数和权重矩阵实测值，不读旁边的 YAML / TOML / JSON 配置，也不扫描本地训练图片目录。顶部核心参数速览合并样本规模、Rank / Alpha、学习率、触发词与备注，下方参数按双列紧凑排布并默认展开前两组。标签统计支持中英文复合标签自动拆分词频（可一键切回原始标签）、按次数 / 长度 / 字母排序（原始标签模式另支持覆盖率排序）、子集筛选、搜索保留、列表 / 胶囊切换；中日韩及中英混排文本均可正确拆分，拆分词频不显示虚高覆盖率；标签名下划线显示为空格，点击复制仍保留原始格式。
- 权重与对比：查看参数量、精度占比、等效缩放、主成分能量曲线和全量模块明细（支持搜索、分组筛选和排序），以及队列内两版权重的余弦相似度与相对 L2 对比。第 2 行右侧的对比图标（带数量角标）可打开多模型参数对比弹窗，最多并排 10 列，本地文件与 CivitAI 在线模型可混排，支持只看差异；列头与行距紧凑、摘要内联工具栏，一屏可浏览更多参数。
- 元数据：键值表、树形、JSON 源码三种视图，支持增删改键、撤销和保存写回 `.safetensors`。写入前默认生成 `.bak` 备份（保留首次原始版本，不随后续保存覆盖），可从菜单恢复；另存为手动指定同名路径时会先提示确认。有未保存改动时顶栏文件名旁会显示橙点。

## 队列、窗口与快捷键

- 重开软件自动从本地摘要缓存恢复上次队列，不重新全量解析、不重算哈希也不自动联网。支持按家族或用途分组、拖拽调整侧栏宽度、批量导出 CSV 汇总表。
- 侧栏圆圈可勾选模型加入对比；右键队列项可修改家族标签、用途或训练基底。手动标注只保存在本地配置，不改模型文件。
- 顶栏 `←` 或 `Alt+←` 返回上一个查看的模型。
- 默认无边框，顶栏第 1 行右侧为留边圆角的窗控小按钮，第 2 行右侧依次为对比、深浅色快速切换、设置与更多菜单；可在设置中切换为 Windows 原生标题栏。
- 快捷键：`Ctrl+O` 导入文件、`Ctrl+Shift+O` 导入文件夹、`Ctrl+S` 保存元数据、`Ctrl+F` 搜索、`Alt+←` 返回、`Esc` 关闭弹窗。

## 启动参数

在 `app.py` 或 exe 后面加：

| 参数 | 作用 |
| --- | --- |
| `--browser` | 不弹桌面窗口，改用系统默认浏览器打开 |
| `--port <端口>` | 指定本地服务端口，默认自动挑选空闲端口 |
| `--data-dir <目录>` | 自定义配置和缓存目录，默认在 `%APPDATA%\LoRALens` |
| `--serve-only` | 只启动本地 HTTP 服务，不弹窗口 |

## 联网说明

- 本地解析、训练参数读取和权重统计完全离线，不会上传模型文件。只有主动查询在线资料、搜索或反查底模哈希时才联网，且只发送哈希、模型 ID 或关键词。
- 查询 CivitAI 优先走官方接口，失败时按设置回退镜像；可在「设置 → 网络」里配置代理和测试连接。
- 成人内容封面默认模糊遮挡。设置与缓存保存在 `%APPDATA%\LoRALens\`，本地 HTTP 服务只监听 `127.0.0.1` 并使用随机令牌校验请求。

## 测试

```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe -m pytest tests -q
```

## 许可证

代码采用 MIT 协议开源，见 [LICENSE](LICENSE)。在线卡片数据来自 [CivitAI](https://civitai.com/) 公开 API，模型与封面版权归各自作者所有。
