---
name: local-models
description: ArtLoom 的出图模型怎么选、怎么装、怎么用：本地模型（本机 ComfyUI，Qwen-Image 等）和在线模型（即梦、Midjourney 等订阅或积分的）两大类，提示词写法、显存和启动、工作流导入、缺模型文件、加新的在线工具；这台电脑选了哪些模型、怎么改。用户说「用哪个模型」「本地模型」「ComfyUI」「装个新模型」「显存」时用。
---

# 出图模型（ArtLoom）

## 两大类

- **本地模型**：在这台电脑上用显卡出，不花钱（现在是 ComfyUI）。
- **在线模型**：在网站或接口上出，花积分或订阅（即梦、Midjourney……）。即梦只是其中一个，用户以后可能换别的。
- 出图工具的清单在 `app/defaults/tools/<id>.json`（数据文件夹的 `tools/` 里同名的优先，多的是用户自己加的）：`name`、`kind`（`local` / `online`）、`aliases`、`cost`、`site`、`draw`（出图命令接的引擎，`jimeng`、`comfyui`，没接写 `null`）、`note`。模型档案的 `tool` 写工具名或别名，ArtLoom 按它分类（`app/tools.mjs`）；档案自己写了 `kind` 以档案为准。
- **加一个在线工具**（比如用户开始用 Midjourney、GPT Image）：没有就在数据文件夹的 `tools/` 加一份（`draw: null`），再给用的具体模型建档案（`tool` 写工具名）。这样配方、出图记录、打分、模型页都能用，图在它的网站出、拖回 ArtLoom。要让出图命令直接出，得在 `tools/draw.mjs` 的 `ENGINES` 里接一个出图函数（报价、扣费的规矩照即梦：先报价、用户同意再出），这是改代码，交给开发会话。

每个模型的事实写在**模型档案** `app/defaults/models/<id>.json` 里（数据文件夹的 `models/` 有同名的以它为准，是用户改过或自己加的），这里只讲去哪找、怎么用。用到哪个模型先读它的档案，别凭记忆写参数。

## 本地模型分两层：模型文件和出图方案

- **模型文件**（`app/defaults/model-files/<id>.json`，数据文件夹的 `model-files/` 同名优先）：底模、LoRA、VAE、文本编码器……每个文件一份：文件名、放进 `ComfyUI\models` 的哪个文件夹、大小、哈希、下载页、**许可**，LoRA 还有**触发词**和建议强度。
- **出图方案**（就是模型档案，配方、转换配方、出图命令里选的那个）：`comfy.checkpoint` 用哪个底模、`comfy.loras` 挂哪几个 LoRA 和强度、`comfy.workflow` / `img2img.workflow` 用哪份工作流，加上提示词写法和实测优缺点。在线模型只有这一层。
- LoRA 不写死在工作流里：出图时 ArtLoom 把 `LoraLoader` 接在读底模的节点后面（Qwen-Image 这类文本编码器单独读的用 `LoraLoaderModelOnly`）。NoobAI 两个方案共用通用的 `sdxl-t2i`（文生图）、`sdxl-i2i`（图生图）；旧名字 `noobai-xl-1.1`、`noobai-xl-1.1-pixel-lora`（和 `-i2i`）是它们的别名，出图记录里记的旧名字照样认得。
- 给挂了 LoRA 的方案写提示词：读方案的 `comfy.loras`，再读那几个模型文件的 `trigger`，触发词写在提示词开头。
- **出图时临时改强度**（不改方案）：出图命令 `--lora <模型文件 id>=<强度>`（可多个，0 = 这次不挂，见 quick-draw skill）；配方页「用 ComfyUI 出图」旁边每个 LoRA 一个强度框（预填方案的，改了的框变黄）；转换配方「改做法」的 AI 改图那一步也能改（写进做法的 `loras`）。实际用的强度记进出图记录（`runs[].comfy.loras`、出图命令的 `comfy.loras`）。试出满意的强度，再到方案页「组成」里改成方案的默认。
- **在页面上看、改：** ArtLoom「模型」页「本地模型」一张卡一个出图方案（名字下面是档案 `goodFor` 写的适合做什么，右上角的开关是「启用」），「ComfyUI」标签里有「模型文件」（按类型分组，每个文件一行：在不在本机、大小、触发词、许可、用在几个方案；本机 `models/` 里有、还没登记的排在每组最后，点「登记…」写进数据文件夹的 `model-files/`；哈希点了才算）。方案页的「组成」能改 LoRA 强度、加减 LoRA、换底模、「另存为新方案」（写 `basedOn`，存进数据文件夹）。配方页某个方案挂了带触发词的 LoRA、提示词里没写时会提醒，用户能一键加到开头。改了组成的默认方案会整份复制进数据文件夹（以后代码里这个方案的更新它就看不到了，要的话让用户删掉数据文件夹那份再改）。
- **加一个 LoRA 组合**（比如给某个角色训练的角色 LoRA）：不复制工作流。用户自己在页面上做最快（放文件 → 「模型文件」里登记 → 方案页「另存为新方案」→ 「＋ 加 LoRA」）；要 AI 来写就照下面。① LoRA 文件放进 `ComfyUI\models\loras`；② 在数据文件夹的 `model-files/` 登记一份（`type: "lora"`、`arch` 和底模一样、`file`、`trigger`、`strength`，角色 LoRA 写 `character`）；③ 在数据文件夹的 `models/` 加一个方案，`basedOn` 指向最像的现成方案，只写 `name`、`comfy`（`workflow`、`checkpoint`、`loras`）和 `img2img`。用户自己训的 LoRA、角色 LoRA **只放数据文件夹**（代码仓库是公开的）。写之前给用户看；用户在 ArtLoom 设置的「出图模型」里勾上（或 `-ChooseModels` 选上）才能用出图命令。
- 用户在 ComfyUI 里导出的工作流本来就带 LoRA：导入后 `map.json` 的 `loras` 列着它们，方案的 LoRA 接在它们后面；同一个文件不重复接。

## 这台电脑能用哪些

- 选了哪些记在 `app/settings.local.json` 的 `models`（这台电脑自己的，不进 git）；`node tools/draw.mjs --list` 列出来。
- 用户想加、换模型：让用户在 ArtLoom「模型」页勾「启用」（马上生效，每个旁边写着能不能用、缺什么）；要顺便装即梦、查 ComfyUI 和模型文件缺什么，就运行 `tools\setup.ps1 -ChooseModels`（或双击 `安装作图环境.cmd`）。两边写的是同一个 `models`。**选哪些由用户定**，不要替用户写 `models`。
- 能选的：本地模型是档案里 `tool` 是 `ComfyUI` 的（没有 `comfy.workflow` 的出图命令用不了；NoobAI-XL 1.1 用只接文字的通用工作流 `sdxl-t2i`，底模已下到本机）；在线模型是接了出图命令的工具，现在只有 `jimeng`（即梦，花积分，具体模型在出图时选）。没接的在线工具 `--list` 也会列出来，但不能选。

## 写提示词前看档案的这几栏

| 栏 | 管什么 |
|---|---|
| `refSyntax` | 提示词里怎么指代参考图（即梦写「图1」，Qwen-Image 写 `<image1>`） |
| `promptStyle` | 中文还是英文、自然语言还是标签、负向提示词起不起作用 |
| `maxRefs`、`resolutions`、`defaults` | 最多几张参考图、尺寸怎么选、默认步数、CFG、采样器 |
| `goodFor` | 一句大白话：这个模型适合做什么，「模型」页名字下面显示的就是它（在线工具、在线接口的档案也有）。新建档案时写上，别用术语 |
| `strengths`、`limits` | 擅长和常见毛病（比如参考图里的字会被抄进画面）；`limits` 里还写着**许可**，商用前提醒用户 |
| `vram` | 实测的速度和显存（写明是哪块显卡） |
| `operations` | 修手、修脸、局部重绘（`inpaint`）、三视图等哪些能用它做 |

配方里给某个模型写提示词（`renders`）、换模型比较的做法见 recipes skill。

## 在线还是本地

- 在线（接了出图命令的是即梦）：质量高、多图参考稳，花积分或订阅（先报价，用户同意再出）。修手目前用即梦（档案 `limits` 里有对比）；已启用的在线模型都能在「修图」窗口里直接报价、出图、贴回。
- 本地（ComfyUI）：不花钱，适合大量试、临时图；要等 ComfyUI 启动，出图时占显存。
- 用户没说就问，别默认用哪一个，也别默认在线的就是即梦。

## 本机 ComfyUI

- **还没装：** 让用户在 ArtLoom「模型」页的「在本机出图」选一个模型点「安装」，ComfyUI 便携版和模型文件一起装好（Windows + NVIDIA 显卡）；已装好 ComfyUI、只缺模型文件的，点模型卡上的「下载」。别让用户自己去找安装包、放文件夹，除非页面说不支持。
- **装在哪：** `app/settings.local.json` 的 `comfyHome` 优先，没有就用模型档案的 `comfy.home`（便携版文件夹，里面有 `python_embeded\python.exe` 和 `ComfyUI\main.py`；自己克隆的、Stability Matrix 装的也认，选有 `main.py` 和 `venv` 的那一层，在「模型」页选）。模型放在别处共用、写在 ComfyUI 的 `extra_model_paths.yaml` 里的，查缺文件时也算有。换了位置：`tools\setup.ps1 -ComfyHome <文件夹>`。
- **端口：** 默认 8188；`app/settings.local.json` 的 `comfyPort` 优先（「模型」页能换）。Windows 把端口预留掉（启动报 WinError 10013）时，ArtLoom 和出图命令启动前会查（`netsh int ipv4 show excludedportrange protocol=tcp`，只读），自动换一个能用的端口记进 `comfyPort`。
- **启动和显存：** 出图命令、ArtLoom 出图时没开会自动在后台启动（日志 `app/comfyui.log`）。出完它还开着、占显存，打游戏前要提醒用户关：在 ArtLoom 顶栏「模型与服务」里展开 ComfyUI 那行，点「释放显存」或「关闭」（ComfyUI 页右上角也有），或运行 `tools\draw.mjs --comfy stop`（`free` 只释放，`status` 看状态）。闲 10 分钟会自动释放、60 分钟自动关：ArtLoom 开着时它来看；没开或中途停了时，ArtLoom 和出图命令启动的由看守进程看（`tools/comfy-watch.mjs`，日志 `app/comfy-watch.log`），用户自己打开的没人看；这两个时间、给别的程序预留多少显存、出图前要不要看显卡，在「模型」页「ComfyUI」标签的「资源占用」改。
- **工作流：** 不在代码里写，是从 ComfyUI「工作流 → 导出 (API)」存的 JSON，拖进 ArtLoom「模型」页这个模型那页的「高级：工作流」，存成数据文件夹的 `workflows/<名字>.json` 加 `<名字>.map.json`（自带的在 `app/defaults/workflows/`）（哪个节点是提示词、参考图、seed、宽高……）。出图命令和 ArtLoom 都按映射填值（`app/comfy.mjs` 的 `buildGraph`）。
- **插件（自定义节点）：** 工作流用到 ComfyUI 本身没有的节点（如 IP-Adapter 的 `IPAdapterAdvanced`），要装插件。ArtLoom 只装**可信名单**里的：模型文件档案、出图方案、工作流 `map.json` 里写明的 `plugins: [{ name, repo, nodes: [节点类型…], dir? }]`（`repo` 只认 `https://`；数据文件夹同名档案优先，自带的 `noob-ipadapter` 写了 ComfyUI_IPAdapter_plus）。「模型」页「ComfyUI」标签里的插件和工作流「检查本机」缺节点旁有「安装」「更新」「卸载」，每次都先弹确认框：`git clone` 进 `ComfyUI\custom_nodes`，有 `requirements.txt` 就用便携版自带的 `python_embeded\python.exe -m pip install -r`（不是系统 Python，也别用 comfy-cli 装，它会用自己的 Python）；装完要**重启 ComfyUI** 才生效，ComfyUI 正在出图时不装。名单外的插件 ArtLoom 不装：让用户自己判断能不能信，要常用就给它写进档案的 `plugins`（写之前给用户看）。不要替用户点「安装」，也不要自己跑 git clone、pip 装插件。
- **缺模型文件：** 方案用到哪些文件看模型文件档案（`file`、`folder`、`bytes`、`source` 下载页）；ArtLoom「模型」页（点进方案，「检查文件」）和 `tools\setup.ps1` 会按组成查缺哪些（`node app/schemes.mjs --needs <方案 id>` 也能列出来）。大模型不自动下载，告诉用户去哪下、放哪。
- **像素画：** 自带的示例方案「NoobAI-XL 1.1 + 像素 LoRA」（`noobai-xl-1.1-pixel-lora`：NoobAI 底模 + 模型文件 `pixel-art-xl-1.5`，强度 0.6；文件和下载页见 README「自带的示例方案」）。写提示词前先读方案的 `promptStyle`、`defaults`、`limits`。这个软件里通用的几条：
  - **LoRA 强度**在出图方案的「组成」里设（自带的是 0.6，作者建议 0.75），出图时能临时改；要固定成别的值就另存一个方案。
  - **触发词**放提示词开头（写在模型文件的 `trigger` 里，缺了 ArtLoom 会提醒）。
  - **负向提示词**会整句换掉工作流里的官方负向，要把官方那句一起写进去。
  - **要转成严格像素画的图**：Q 版全身用 3:4；背景用一种和角色头发、衣服、配饰颜色都远的中间色（纯色），「转像素」去背景才干净。转像素按 8 像素一格、16 色、去掉纯色背景（`--cell 8 --colors 16 --cut-bg 16`），脸和头发颜色被并到一起就加到 24 色。
  - **做不到的照实说**：1～2 像素的小细节（痣、小配饰）位置不可靠，让用户在 Aseprite 里手点。
  - 不管哪个模型出的，转成严格像素画都用转换配方（图上右键「送去转换…」）。两个 NoobAI 方案都写了图生图工作流（`img2img` 是 `sdxl-i2i`：原图 + 强度，LoRA 照方案接），转换配方的「AI 改图」能用它们把现成的图改成像素风（模板「AI 改成像素风再转像素」）；这条路试得还少，第一次用让用户看着。
- **加一个新的本机模型：** 先查官方文档给它的文件写模型文件档案（`app/defaults/model-files`），再写一份出图方案（格式见 recipes skill 的 `references/schema.md`，参考已有的 `noobai-xl-1.1.json`、`qwen-image-2.1-turbo.json`）；同架构的 SDXL 底模直接用 `sdxl-t2i` / `sdxl-i2i`，`comfy.checkpoint` 换成新底模，不用另导工作流，用户装好文件、导入工作流，再让用户在设置的「出图模型」里勾上（或 `-ChooseModels` 选上）。通用的档案（按官方文档写、谁用都一样）放 `app/defaults/models/` 跟代码走；只给这位用户的写进数据文件夹的 `models/`。写之前都给用户看。

## 出错

| 现象 | 怎么办 |
|---|---|
| 「本机未启用 X」 | 让用户在 ArtLoom「模型」页勾上 X（或 `tools\setup.ps1 -ChooseModels`） |
| 找不到 ComfyUI | ArtLoom「模型」页「在本机出图」里安装，或点「已有 ComfyUI，指定位置…」；命令行用 `tools\setup.ps1 -ComfyHome <文件夹>` |
| ComfyUI 报缺节点、缺模型文件 | ArtLoom「模型」页「检查本机」看缺什么；缺的节点旁写着插件的，让用户点「安装」（会先问），装完重启 ComfyUI；没写插件的先更新 ComfyUI，或由用户自己找插件装 |
| 插件「安装」是灰的 | 悬停看原因：未找到 ComfyUI（先选文件夹）、未找到这份 ComfyUI 自带的 Python（便携版的 `python_embeded` 或 `venv`，依赖要手动装）、没装 git（装好重启 ArtLoom）、正在装别的 |
| 插件装依赖没成功 | 代码已经下好了；看报的 pip 错误，修好后点「更新」重试（会重装依赖） |
| 显存不够、很慢 | 先用小尺寸（档案 `defaults` 和 `vram`），关掉别的占显存的程序 |
