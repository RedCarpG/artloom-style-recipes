# ArtLoom

[![test](https://github.com/RedCarpG/artloom-style-recipes/actions/workflows/test.yml/badge.svg)](https://github.com/RedCarpG/artloom-style-recipes/actions/workflows/test.yml)

一个在本机运行的小应用，帮你把自己的角色画成想要的画风：角色卡、风格卡、提示词配方和每次出图、打分都存下来，用即梦这类在线模型或本机 ComfyUI 出图，按出图记录一版版改。

出过好图的配方，下次直接复制提示词就能用。

**不用安装先看看：[介绍和演示版](https://redcarpg.github.io/artloom-style-recipes/)**（同一套页面，示例数据和占位图，只能浏览；保存、出图、问 AI 要下载到本机运行）。

![配方页：画面要求、设置、提示词，出图记录按版本和分支排好，每张都能打分](https://raw.githubusercontent.com/RedCarpG/assets/main/artloom-style-recipes/02-recipe.png)

*配方页：一个配方 = 角色 × 风格，模型在出图条上随时换。左边是出图记录和打分，右边是这一版的设置和提示词，按出图记录让 AI 改下一版。*

## 安装（第一次用）

只支持 **Windows**（启动、窗口、壁纸、资源管理器这些用的是 PowerShell）。

1. **必装：[Node.js](https://nodejs.org) 22 以上**（LTS 版就行）。ArtLoom 本身不用装任何 npm 包。
2. 下载这份代码（`git clone https://github.com/RedCarpG/artloom-style-recipes.git`，或 GitHub 上的 Download ZIP），放到一个路径里**没有空格也行、有中文也行**的文件夹，比如 `D:\ArtLoom`。
3. 双击 `安装作图环境.cmd`。它会：
   - **建数据文件夹**：在项目里建 `data/` 文件夹放你的角色、风格、配方和出图（里面有一张示例角色卡，只有文字没有图，不要可以删；不跑这一步，第一次打开 ArtLoom 时也会建好）。想放别处（比如自己的私有 git 仓库）用 `tools\setup.ps1 -DataDir <文件夹>`，已经有数据仓库就加 `-DataRepo <git 地址>` 克隆过去。
   - **问你用哪些出图模型**（写编号），只装你选的那些要用的东西。
   - 查一遍缺什么，最后列出「好」和「缺」。缺的都是可选的，ArtLoom 本身照样能打开。
4. 双击 `启动 ArtLoom.cmd` 打开。想要桌面图标就双击 `建快捷方式.cmd`。

**可选的东西**（不装也能用 ArtLoom 记录角色、风格、配方，只是少了对应的功能）：

| 装什么 | 用来做什么 | 怎么装 |
| --- | --- | --- |
| Python 3.10+、onnxruntime、Pillow、NumPy | 「让 AI 打分」时把手和脸裁出来放大；修手修脸；转换配方的去背景、裁边、补边、缩放 | 装 [Python](https://www.python.org)（勾选 Add to PATH），`安装作图环境.cmd` 会装包、下载检测模型 |
| 在线出图工具（如即梦 CLI） | 用命令或配方页直接出图。**即梦只是在线工具之一**，Midjourney 这类没接命令的在它的网站出图，再把图拖回 ArtLoom | 在 `安装作图环境.cmd` 里选即梦就会装即梦 CLI，并打开登录网页（要即梦账号，出图花积分） |
| ComfyUI Windows 便携版 + N 卡 | 本机出图，不花钱（Qwen-Image 等，看「模型」页） | 到 [ComfyUI 发布页](https://github.com/comfyanonymous/ComfyUI/releases) 下载便携版解压；放在某个盘的根目录或用户文件夹里叫 `ComfyUI` 会被自动找到，放别处就运行 `tools\setup.ps1 -ComfyHome <文件夹>`。不是便携版也行：自己 `git clone` 的、[Stability Matrix](https://github.com/LykosAI/StabilityMatrix)（一个帮你装和更新 ComfyUI、管模型文件的软件）装的，在「模型」页选有 `main.py` 和 `venv` 的那一层；它放在别处共用的模型（写在 ComfyUI 的 `extra_model_paths.yaml` 里）ArtLoom 也找得到。大模型文件不自动下载，`安装作图环境.cmd` 会列出缺哪些、去哪下 |
| Claude Code 或 Codex | 顶栏右边「问 AI」：看图、写卡片和提示词、打分 | `npm install -g @anthropic-ai/claude-code`，再运行一次 `claude` 登录；Codex 在 ArtLoom 的设置里登录 |
| 像素画转换器 `look.py`（img-inspect skill） | 转换配方的「转像素」（图上右键「送去转换…」） | 没有就「转换」按钮变灰；有的话放进 `~/.claude/skills`，或在 `app/settings.local.json` 里写 `"lookPy"` |

**提醒**：风格参考图多半是别人的作品，数据文件夹要备份到 git 的话请用**私有**仓库，别公开。

## 用自己的模型和工作流

ArtLoom 不绑定哪个模型：在线工具、本机 ComfyUI 的底模、LoRA 和工作流都可以换成你自己的。改过的、自己加的都存进数据文件夹，代码里自带的不动。

**本机 ComfyUI（不花钱，要 N 卡）**

1. **工作流**：在 ComfyUI 里搭好、跑通，用菜单「工作流 → 导出 (API)」存成 JSON（普通「保存」的格式不收）。拖进 ArtLoom「模型」页某个本地模型那页的「高级：工作流」。ArtLoom 会自动认出哪个节点是正向、负向提示词、参考图、seed、尺寸、步数、CFG、采样器，认不准的标红，在下拉框里选好再保存。
2. **模型文件**：自己下的底模、LoRA 照 ComfyUI 的规矩放进便携版的 `ComfyUI\models\<文件夹>\`（底模 `checkpoints`、LoRA `loras`……）。「模型」页的「模型文件」会列出 ComfyUI 里有、还没登记的文件，点「登记…」填上名字、触发词、建议强度、许可和下载页就行。
3. **出图方案**：一个方案 = 一份工作流 + 底模 + 挂的 LoRA 和强度。打开一个现成的方案，在「组成」里换底模、「＋ 加 LoRA」、改强度，「另存为新方案」就是你自己的。出图时还能临时改 LoRA 强度。同架构的底模（比如各种 SDXL）共用一份工作流，不用每个都导一遍。
4. 在 ArtLoom「模型」页最上面勾上要用的方案（或运行 `tools\setup.ps1 -ChooseModels`），出图命令和配方页才会列出它们。

**在线工具**：自带的是即梦（装好即梦 CLI、登录后，配方页和出图命令能直接出图，花积分，先报价再扣）。别的在线工具（Midjourney、GPT Image……）照 `app/defaults/tools/` 里的样子在数据文件夹的 `tools/` 加一份（没接出图命令的写 `"draw": null`），再给具体的模型建一份档案；在它的网站上出图，下好拖回 ArtLoom 记录。

**更多在线接口**：ArtLoom 不绑一家。OpenRouter（一个账号用很多家的模型）、谷歌 Gemini（Nano Banana）、OpenAI（GPT Image）、火山方舟（直连 Seedream）、fal、Replicate 各有一份档案（`app/defaults/providers/`；想加一家或改地址，在数据文件夹的 `providers/` 放一份同样的 JSON）。用法：

1. 到那一家的网站申请一个 key（钱直接付给它，按量收费）。
2. ArtLoom「模型」页的「在线模型」里展开「更多在线服务（N）」，在那一家点「填写密钥」，贴进去保存。key 只存在这台电脑的 `app/settings.local.json`，不进 git；也可以用环境变量。
3. 配方页、设定图、局部重绘、对话出图的模型下拉框里就有它的模型：先「报价」（不花钱），同意了再出，图和别的一样进草稿、记进出图记录。按用量计费的只能报个大概，以那一家的账单为准。

转换配方的「AI 改图」也能选能带参考图的那些，一样先报价。连不上、要走代理的，设环境变量 `HTTPS_PROXY` 和 `NODE_USE_ENV_PROXY=1` 再启动。命令行：

```
node tools/draw.mjs "一只猫" --model google:gemini-nano-banana-2.1 --ratio 1:1 --resolution 1K     只报价，给出续跑命令
node tools/draw.mjs --resume <报价单号> --approve                                                  同意了，出图（花钱）
node tools/provider-try.mjs --list                                                                 有哪几家、key 填了没有
```

Midjourney 没有官方接口，还是在它的网站出图再拖回来。

![模型页：出图方案和模型文件，缺的文件点「缺 ↗」打开下载页](https://raw.githubusercontent.com/RedCarpG/assets/main/artloom-style-recipes/04-models.png)

*「模型」页（旧版截图）：现在最上面是能用哪些、各适合做什么，模型文件在「ComfyUI 设置」里，缺哪些、多大、什么许可一眼看到。*

**从 Civitai 找模型**：「模型」页「添加本地模型」里的「在 Civitai 搜索更多」。能按关键词（或直接贴 Civitai 模型页网址）、类型（底模、LoRA、工作流……）、架构（SDXL、Pony、Illustrious、Flux……）搜，看版本、触发词、许可；选一个文件点「下载安装」，会放进 ComfyUI 的 `models` 对应文件夹（工作流放进 `ComfyUI\user\default\workflows`），校验哈希，并在数据文件夹登记成「模型文件」（带触发词和下载页）。很多文件要登录才下得了：在 civitai.com 的账号设置里生成 API Key，填在页面上，只存在本机 `app/settings.local.json`。旧的 `.ckpt`/`.pt` 格式要勾「允许旧格式」才下（能执行代码，有 safetensors 版本最好换那个）；许可以 Civitai 页上的为准。

### 自带的示例方案

拿来就能用，也可以当起点改成自己的。文件放进便携版的 `ComfyUI\models\<文件夹>\`；「模型」页会查缺哪些，缺的点「缺 ↗」打开下载页。

| 方案 | 适合 | 要下的文件 → 放进哪个文件夹 | 许可 |
| --- | --- | --- | --- |
| Qwen-Image-2.1 Turbo | 多图参考：像即梦一样传几张参考图、用文字说每张管什么 | [Comfy-Org/Qwen-Image-2.1](https://huggingface.co/Comfy-Org/Qwen-Image-2.1)：`qwen_image_2.1_turbo_int8_convrot.safetensors`（6.8 GB）→ `diffusion_models`；`qwen3vl_8b_int8_convrot.safetensors`（8.7 GB）→ `text_encoders`；`qwen_image_2.1_vae_bf16.safetensors`（644 MB）→ `vae` | [Qwen Research License](https://huggingface.co/Qwen/Qwen-Image-2.1/blob/main/LICENSE)：只允许研究或评估用途 |
| NoobAI-XL 1.1 | 二次元底模，只用文字（英文标签）出图，或拿原图做图生图 | [Laxhar/noobai-XL-1.1](https://huggingface.co/Laxhar/noobai-XL-1.1)：`NoobAI-XL-v1.1.safetensors`（6.6 GB，eps 版）→ `checkpoints` | fair-ai-public-license-1.0-sd：禁止一切商用 |
| NoobAI-XL 1.1 + 像素 LoRA | 像素小人，出好再「转像素」成严格像素画；也是「底模 + LoRA」方案的例子 | 上面的底模，加 `illustrious-pixel-art-xl-1.5-by-creativehotia.safetensors`（55 MB）→ `loras`，[Hugging Face 转存](https://huggingface.co/Muapi/illustrious-pixel-art-xl-1.5-by-creativehotia)（[Civitai 原页存档](https://civarchive.com/models/43820)） | 底模禁止商用；LoRA 的转存页没写清许可，发布作品前以 Civitai 原页为准 |

「NoobAI-XL 1.1 + 像素 LoRA」还能接一张参考图（IP-Adapter，配方这一版有参考图时自动换用 `sdxl-t2i-ref` 工作流，参考图的配色、服装往里带，比例和构图还是听提示词）：要另装 [ComfyUI_IPAdapter_plus](https://github.com/cubiq/ComfyUI_IPAdapter_plus) 插件（放进 `custom_nodes`），和 [NoobAI IP-Adapter](https://huggingface.co/kataragi/Noob_ipadapter)（`ip_adapter_Noobtest_800000.bin` → `ipadapter`，creativeml-openrail-m）、[CLIP-ViT-H 图像编码器](https://huggingface.co/h94/IP-Adapter/blob/main/models/image_encoder/model.safetensors)（改名成 `CLIP-ViT-H-14-laion2B-s32B-b79K.safetensors` → `clip_vision`，Apache-2.0）。不接参考图就不用装。

每个方案的提示词写法、推荐参数、已知的问题写在它的模型档案里（「模型」页点进去看，或 `app/defaults/models/`）。

## 打开

双击 `启动 ArtLoom.cmd`，会打开一个单独的「ArtLoom」窗口（Edge 的应用窗口：没有地址栏和标签页，任务栏上有自己的图标；没装 Edge 就用 Chrome，都没有就在默认浏览器里开 http://localhost:17567 ）。需要装 Node.js（22 以上）。ArtLoom 在后台运行，不留黑色窗口；关掉窗口后台照样开着，再双击就只是再开一个窗口，不重启，正在出的图不受影响。改了代码要重启才生效：点设置（齿轮）里的「重启后台」，或者顶栏出现「有更新，重启后生效」时点旁边的「重启」，几秒后页面自动刷新；只改了页面的话提示「刷新就行」。也可以双击 `重启 ArtLoom.cmd`。两种都是先关后台再开，还有图在出会先问你，重启会丢掉出图进度。用完双击 `关闭 ArtLoom.cmd`。17567 端口被别的程序占着时会弹窗说是哪个程序；被 Windows 预留了（Hyper-V、WSL、Docker 会成段预留端口）会弹窗说怎么查、怎么换。打不开时看 `app/server-error.log`。

想从桌面、开始菜单或任务栏打开：双击一次 `建快捷方式.cmd`，桌面和开始菜单上就有带图标的「ArtLoom」。要放任务栏，在桌面的快捷方式上右键 → 固定到任务栏；别固定开着的 ArtLoom 窗口，那样只开窗口，不开后台。项目换了位置就再双击一次。

窗口用的是你平常的 Edge，所以和在标签页里开差不多占内存，不多开一套浏览器；登录页、聊天里的网页链接会开在平常的 Edge 里，登录状态都在。拖放图片、下载、「在文件夹中显示」和以前一样。

**在新电脑或新的工作区里**：拉下仓库后双击 `安装作图环境.cmd`（就是 `tools\setup.ps1`）。它先找数据文件夹（见下面「数据在哪」）：默认是项目的 `data/`，写了 `dataDir` 就用那里（是 git 仓库就拉最新）；还没有的话，给了 `-DataRepo` 就克隆，没有就新建一个（`-NewData` 不拉仓库、直接新建）。第一次会分「本地模型」「在线模型」列出能用的出图模型（本机 ComfyUI 的模型档案；在线的现在接了即梦），你选用哪些（写编号），选的记在 `app/settings.local.json`，出图命令只用这些；以后要改就在 ArtLoom 的设置 →「出图模型」里勾选（马上生效，每个模型旁边写着能不能用、缺什么），或 `tools\setup.ps1 -ChooseModels`，或 `-Models jimeng,qwen-image-2.1-turbo` 直接指定。选了即梦才装即梦；选了本机模型会查 ComfyUI 在不在、工作流和模型文件缺哪些（缺的告诉你去哪下、放哪）。它把即梦 CLI 和即梦 Skill、打分用的手脸检测模型装进项目里（`.local/`、`.claude/skills`、`.agents/skills`，都不进 git），设好即梦任务记录的位置（`tmp/jimeng-state`），没登录即梦就打开授权网页；再检查 Node.js、Python 和要用的包、ComfyUI、Claude Code / Codex，缺什么列出来。ComfyUI 和它的大模型不自动下载；ComfyUI 便携版不在各盘根目录或用户文件夹（叫 `ComfyUI` 或 `ComfyUI_windows_portable`）里时，运行 `tools\setup.ps1 -ComfyHome <便携版文件夹>`。`-CheckOnly` 只查不装，`-UpgradeJimeng` 升级即梦 CLI。

## 随手出一张图

不开 ArtLoom 也能出图，别的工具或 AI 要图时也调这个：

```
node tools/draw.mjs "一只银白色长毛猫坐在窗台上" --model jimeng --ratio 4:3          （即梦：只报价，不扣分）
node tools/draw.mjs --resume <报价给的 id> --max-credits 6                              （同意后接着出）
node tools/draw.mjs "画 <image1> 中的这个角色……" --model qwen-image-2.1-turbo --ratio 3:4 --ref <数据文件夹>\characters\<角色>\refs\<参考图>.png
node tools/draw.mjs --credits        即梦还剩多少积分
node tools/draw.mjs --history        出图记录（别的项目要的图也在这里）
node tools/draw.mjs --migrate-quick  把以前 tmp/quick 里的图搬进草稿
node tools/draw.mjs --task "提示词" --site midjourney --kind video   只能在网站上做的：建一个任务，在「草稿」页完成
node tools/draw.mjs --import <文件> [--for <任务 id>]   把已有的图片、视频登记进草稿
node tools/draw.mjs --recipes        有哪些配方能调用
node tools/draw.mjs --recipe <配方> --scene "坐在窗边看书"   按配方调好的画风和角色出图，只换画面（加 --show 只看不出）
node tools/draw.mjs --convert <转换配方 id> --input <图> --out <文件夹>   按转换配方转一张（如转像素），结果记进那个配方
```

- **模型和比例都要写，没有默认值**（按配方出图时照配方，不用写）。 `--list` 看能用哪些模型：即梦花积分（Seedream 5.5 一张 1.5K 约 4、2K 约 6），本机 ComfyUI 的不花（没开会自动启动）。
- **按配方出图：** `--recipe` 照配方的提示词、参考图、模型、比例和参数出，`--scene` 只换写画面的几段，`--no-title` 去掉配方里的标题字。不写 `--version` 用有好图的最近一版。报价规矩一样，图进草稿、配方不改；在「草稿」页点「收入配方」时已经选好那一版。
- **即梦先报价：** 不写 `--max-credits` 就只报价，告诉你要多少积分、账户还剩多少，停在扣分前；同意了用 `--resume` 接着出，不会重复建。`--quote` 也只报价（ComfyUI 会说尺寸和大概要多久）。
- **都在草稿里：** 出好的图存进数据文件夹的 `drafts/<来源>/<日期>/`（旁边同名 `.json` 记着提示词和参数），每一单（报价、出好、出错）记进 `drafts/log.jsonl`。别的项目调用时写 `--from <项目名>`（不写就用当前目录名），`--out` 另外复制一份给它。ArtLoom 开不开都行，开着的话顶栏「草稿」页刷新就能看到。
- **画的是哪个角色：** 加 `--character <角色>`（id、名字、别名都行，画了几个写几次），这张草稿就列在那个角色页的「草稿」一块，点「存进…」选造型才进角色。没写的按参考图认：用了哪个角色的参考图就算哪个；认错了、认不出的，在草稿的「⋯」里点「指定角色…」改；一次改很多张，用「草稿」页的「多选」。
- **草稿不进 git：** `drafts/.gitignore` 挡着图和出图记录，只有来源的显示名、合并（`drafts/sources.json`）进 git。「草稿」页按来源分组、新的在前：看大图和那一单的提示词、参考图，删掉，或「收进配方」（复制进某一版的出图记录，这才进 git）。
- **导入图片和视频：** 在「草稿」页点「导入…」，或把文件拖进页面（PNG、JPG、WebP、GIF、MP4、WebM、MOV，单个最大 2 GB），写上平台和提示词，之后能按类型、平台筛选。
- **只能在网站上做的平台**（如 Midjourney）：点「新建网站任务…」记下提示词，再点「复制提示词并打开网站」，完成后「导入成品…」或把文件拖到那个任务上。ArtLoom 不操作这些网站。别的工具用 `--task` 建任务，用 `--tasks --for <任务 id>` 查成品在哪。
- **以前的图：** 旧版本存在项目 `tmp/quick/<日期>/` 的图，在「草稿」页点「移入草稿」或运行 `node tools/draw.mjs --migrate-quick`，按出图记录的来源分好搬过去（先复制、确认好了再删原图，可以反复跑；对不上来源的放 `drafts/未分组/`）。
- `--help` 看全部选项。这个项目里开的 Claude Code / Codex 会话有「出图」skill（`.claude/skills/quick-draw`），会先问你用哪个模型、什么尺寸，报完价等你同意。

## 平时怎么用

![首页：配方和转换配方](https://raw.githubusercontent.com/RedCarpG/assets/main/artloom-style-recipes/01-home.png)

*首页：上面是配方（角色 × 风格），下面是转换配方（固定做法，每次换一张图）。*

1. **出图**：打开配方 → 按 ①②③ 走：复制参考图（或「在文件夹中显示」后拖进即梦）→ 照着设置调 → 复制提示词。
2. **记录**：出好的图拖进「出图记录」（也可以 Ctrl+V 粘贴），选是哪一版、打分、写哪里不对。版本只在页面顶部选：参考图、设置、提示词和出图记录都跟着它走；出图记录默认只看「这一版」，点「全部版本」可以跨版本比较。
3. **改下一版**：在页面上方「这一批」里挑出最好的和不要的，写一句要改什么（可不填），点「让 AI 写下一版」；写好后页面自动切到新版本。也可以在 AI 对话里说「按配方 xxx 的出图记录改下一版」。
   - **版本对比**：版本说明后面点「和 vN 对比」（上一版是这一版写的 basedOn，没写就是前一版），两版并排看改了什么。上面可以换左右两边是哪一版，⇄ 左右互换。
     - 评分：两版各出了几张、我的平均分、AI 平均分（只算提示词直接出的图，修手、修脸的不算）、最高分，▲▼ 是升还是降；按分支、按模型也各列一行。每版分最高的两张，点开就是平常的大图，能接着评分、写评价。
     - 画面要求：一栏一行，改了的栏有底色。
     - 提示词和设置：按目标模型分标签，两版都有的模型才逐字比（中文按字、英文按词）；加的是绿底，删的是红底删除线，可以左右分开看，也可以合在一起看。只有一版有的模型会写明「只有 vN」。替换段按分支名对上了再比。
     - 参考图：按图1、图2…标出「换了」「加了」「删了」「用途改了」。
4. **新角色、新风格、新配方**：顶栏「角色」「风格」页点「新建角色」「新建风格」，起个名字（英文名可以不写，写了就当文件夹名），建好后把参考图拖进去，点「让 AI 分析」写特征或风格要点；也可以在 AI 对话里说「用 ArtLoom，新建角色」并发图。新配方在首页点「新建配方」，选好后点「交给 AI」：AI 直接写第一版，并给出一张出图卡片，看过价钱再点「出图」（写得不合适可以在对话里撤销）；或者说「给角色 X 配风格 Y」。

   ![风格页：自带的几种画风，只有文字描述](https://raw.githubusercontent.com/RedCarpG/assets/main/artloom-style-recipes/03-styles.png)

   *自带几种只有文字的风格（赛璐璐、Q 版贴纸、扁平矢量、厚涂、像素画、水彩绘本），不用参考图也能出；要更像，就「复制后修改」，加你自己的参考图。*

5. **改名**：在角色页或风格页点标题右边的「改名字和说明」，名字和下面那行说明（角色的别名、风格的一句话说明）都在这里改。配方名就是「角色名 × 风格名」，会跟着改。
6. **参考图**：在角色页或风格页把图拖进「参考图」（也可以粘贴、点选文件）；参考图本来就放在别的文件夹里的，点「关联文件夹」选那个文件夹，里面的图直接显示，不会复制过来。新加的图标「新」，点「让 AI 分析」把它们写进卡片。
7. **造型**：一个角色可以有几套衣服（造型），「素体」单列，只用来看脸和身材。角色页左边的参考图按「共用 / 素体 / 各造型」分组，右边每个造型一块。**每个造型就是一个文件夹**：角色自己的图放在数据文件夹的 `characters/<角色>/refs/` 下，顶层是共用，`refs/<造型文件夹>/` 是那个造型。
   - 往哪组里拖图，图就存进哪个造型的文件夹，不用一张张选。每组都有「打开文件夹」。
   - 也可以直接在资源管理器里管：把图放进 `refs/02-战斗装/` 就归到战斗装；在文件夹之间挪图就换了造型；新建一个子文件夹就多了一个造型。回到页面就能看到，配方里用到的图路径会自动跟着改。
   - 关联整个角色文件夹（比如 `<角色名>-REF`）时，子文件夹同样对到造型，「外部参考」「归档」默认不用。两边内容相同的图只显示一次（改过名也认得出）。
   - **角色页右边**：最上面是概况（三视图、素体、表情齐不齐，几套造型、几个配方，点一格跳过去），下面依次是设定图、造型（一行一套，服装描述折起来）、「给 AI 看的设定」（特征、角色描述、画风、容易画错，默认收起）。导出训练集在角色名旁边的「⋯」里。
   - **设定图**：角色页右边「设定图」按造型列出全身三视图、素体、头部三视图、表情差分各有没有（有就显示缩略图，点开看大图）。全身三视图还缺时，会标出这个造型有没有正面、侧面、背面全身图（画三视图要用）。缺的点格子里的「生成…」：参考图按模板挑好、编好号（每张写着管什么，可以换、删、加），提示词按角色卡填好（可以改，也可以点「让 AI 改」交给右边的对话）；素体可以选训练服版或人台版，表情差分选一个表情（闭眼、张嘴说话、微笑……）或自己写。选好模型（即梦的各个模型按即梦 CLI 现有的列出来：Seedream 5.5、5.0 Pro、4.7、ImageMax、美学 V8.2……；选了哪个，比例、分辨率、张数就照它能用的来）、比例，先「报价」（即梦不扣分），同意了点「出图」，出好的图点「存进」就记进这一格（不标「新」）。出图走的是出图命令，图先放在草稿（「草稿」页也能看到）。别处出的图直接拖进对应的格子，造型和图类自动记好。还没有素体造型时，「素体」格子里点「新建素体造型」。图类按参考图的「图类」认，没选的按文件名和说明认。
   - **整理文件名**：角色页参考图上方的按钮。先列出「旧名 → 新名」清单，确认了才改。规则：造型文件夹 `编号-英文名`（`00-base`、`01-daily`、`02-combat`），图片 `角色_造型_图类[_序号]`（`hero_daily_fullbody-back_02.png`）。英文名在「改名字和说明」和造型的「改」里设；常见造型名会自动翻译。图类（正脸、全身背面……）大多能从原文件名认出来，认不出的在「写说明」里选，或者让 AI 看图补。关联的文件夹不会被改。
8. **换参考图**：配方页每张参考图下面有「更换」，从这个角色（当前造型、共用、素体、其他造型）或这个风格的图里挑。这一版已经有出图记录时，会另存成新的一版，旧版本的评分不受影响。「让 AI 选择参考图」让它看出图记录给建议；「换造型」会在对话框里填好一句话交给 AI。
9. **问 AI**：点顶栏右边「问 AI」，在页面右边直接和 AI 说话。它知道你正在看哪张卡片或哪个配方，能看图、改卡片和配方（第 3、4 条也可以在这里说）。每句话改了哪些文件会列出来，点「撤销」就恢复。它不能运行命令、不能上网，也不会往你关联的参考图文件夹里写东西。为了省用量：它看图时看的是缩小到长边 1024 的图（存在 数据文件夹的 `.chat/thumbs/`，要看细节时它会看原图）；聊得太长或隔了一小时再说，会开一段新对话，把前面说过的话带过去，步骤里会显示「开了新对话」。「让 AI 打分」「让 AI 分析」这类按钮会单独开一段新对话，要看的图直接附上发过去。对话框右上角可以选模型：默认 Sonnet；改名字、补一句说明这类小事可以选 Haiku，更省。每句回答下面写着用了多少 token（按 API 价估的金额只当参考），对话框顶上是今天和累计的合计，记在 数据文件夹的 `.chat/usage.jsonl`。按钮自动发的话只显示一句短的，完整内容折起来。对话里提到的图片文件名都能点开看大图，出图显示成「版本 · 分支 · 编号」。
10. **挑图和打分**：每张出图下面有「最好」「一般」「不要」三个按钮，点一下就行，再点一次取消；算平均分时分别按 8、6、3 分算。要写更准的分，点「⋯」→「打分…」选 1～10 分，卡片上会多一个「N 分」，平均分就按这个分算、不看挑的（以前打过的星都在，就是这个分）。「让 AI 打分」打的是 AI 的分，单独记着，打过的图左上角有「AI x 分」小标。在单张出图上点右键可以只让 AI 给这一张打分（单张打比一组一起打费用量，一组里每张都要重复读一遍卡片）。评价也分两份：你的评价和 AI 的评价，各自分「好」「不好」两栏，AI 打分只写它自己那份，不动你的。出图卡片上不放评价框：鼠标移到图上会在旁边弹出小窗显示两份评价（字多时鼠标移进小窗滚动看），点图放大后在右边写（横图放下面图不会变小时，评价放在图下面，平时收成一条半透明的栏，鼠标移上去才展开、盖在图上）。放大后点画面最左、最右的箭头（或按 ← →）切到上一张、下一张（左右滑动着换；放大窗口的大小跟着图走，最大差不多占满屏幕，换成不同尺寸的图时窗口会跟着缩放），顺序和页面上看得见的出图一样（参考图就在参考图之间切），换图前写了一半的评价会先存好。满分 10 分，只打整数。AI 打分有细则：先看手、脸、四肢有没有崩，手或脸明显崩了最多 5 分，再看角色、画风、提示词像不像。打分时会从原图里把手和脸裁出来放大一起发过去（缩略图里手太小看不清），对话里会显示「从原图裁出放大了 N 处手和脸」。这一步要 Python 装好 `onnxruntime`、Pillow、NumPy（`python -m pip install --user onnxruntime pillow numpy`），检测模型放在项目的 `.local\models\`（`安装作图环境.cmd` 会自动下载；旧的位置 `%LOCALAPPDATA%\style-recipes\models\` 也还认。手动下的话是 Hugging Face 上 deepghs 的 `anime_hand_detection/hand_detect_v1.0_s/model.onnx` 存成 `hand_detect_v1.0_s.onnx`，`anime_face_detection/face_detect_v1.4_s/model.onnx` 存成 `face_detect_v1.4_s.onnx`）；没装好的话照样打分，只是不附放大图。
11. **一版里的分支**：提示词里「动作B：」「视角C：」这类可以替换的段落，每个是一个分支，出图按分支分组、分文件夹放（`outputs/<版本>/<分支>/`）。
12. **收藏和看大图**：图上点 ♡ 收藏，顶栏「收藏」里能看到全部；设成桌面背景、放进壁纸文件夹、设为封面的图会自动收藏，收藏的图有一圈粉框。点图放大后，滚轮缩放、拖动平移、双击切换整张和放大。出图的「⋯」里「用外部软件打开」会拷一份交给图片软件（在设置的「图片软件」里选），直接保存（同名、同格式），回到 ArtLoom 就存为一张新图，原图不变。
   - **用手机查看**：设置的「局域网访问」默认关闭；开启后会显示地址和 6 位口令，手机与电脑连接同一网络，在手机浏览器中打开该地址、输入口令，即可查看出图、挑选、评分和收藏，不能出图或更改设置。首次开启时 Windows 防火墙可能询问，请允许专用网络。传输未加密，请仅在家庭等可信网络中使用；点「更换」会更换口令，已登录的设备需要重新输入。
13. **模型**：顶栏的「模型」页先列现在能用哪些、各适合做什么，勾了「启用」的出图时才能选到，马上生效。**本地模型**：本机 ComfyUI 的模型，不花钱；用不了的写着缺什么。**在线模型**：一行一家（即梦、谷歌、OpenAI……），点开看它有哪些模型、大概多少钱；即梦剩多少积分写在行上（点 ↻ 再查，7 天内有积分要过期会提示），没登录时有「登录」；Midjourney 这类没接出图的，去它的网站出、图拖回来；没填 key 的收在「更多在线服务（N）」里。下面两段平时收着：**加本地模型**（按这台电脑的显卡挑好的，写着下好能不能直接在 ArtLoom 里选；也能去 Civitai 找）、**本地画图的设置**（ComfyUI 位置、端口、模型文件缺不缺、插件）。在线那几家的行上、配方页「提示词」旁边、顶栏「出图工具」菜单的「在线网页」都能打开它的网页：在 ArtLoom 旁边开一个没有地址栏的窗口（Edge 应用窗口，登录和平常的 Edge 共用；ArtLoom 占满屏幕时两个窗口各占半边），出好的图直接拖回 ArtLoom。网页出图走网站自己的计费（比如即梦网页上的免费活动），和出图命令扣的积分是两回事。这些网站不让嵌进 ArtLoom 页面里，所以是另开窗口。出图工具的清单在 `app/defaults/tools/`，换别的在线工具时在数据文件夹的 `tools/` 加一份、给它的模型建档案就行。即将下线的收起来。点模型的名字进它那页：适合做什么、最近出的图、用过它的配方、组成（底模、LoRA），工作流和档案原文收在下面；ComfyUI 模型点「检查文件」会看模型文件在不在本机 `ComfyUImodels` 里、有没有现成的工作流。每张出图卡片上有「模型」，默认是这一版设置里的模型；临时换了模型出图就在这里改。出图用过不止一个模型时，出图记录上方能按模型筛选、看各自的平均分。配方页的「设置」下面会对照模型档案（`app/defaults/models/`，按官方文档整理；自己加的、改过的在数据文件夹的 `models/`）检查：提示词超过建议字数、参考图超过张数、没有这一档分辨率都会提示，点「模型档案」能看这个模型擅长什么、有什么限制。「这个配方验证过的经验」前面的标签是它管到哪：通用、多图参考（即梦这类）或某个具体模型。
14. **画面要求、给别的模型写**：配方页右边最上面是「画面要求」（这一版要画什么）：用途、角色、构图、动作、画风、文字、不要，不分模型。提示词上方是「目标模型」标签：带「主」的是这一版设置的模型；点「给别的模型写一份」再点一个模型，AI 照画面要求和那个模型的档案写一份新的提示词，设置和检查跟着切换。切到某个模型的标签时，拖进来的出图自动记成那个模型。旧版本没写的，可以点「让 AI 从提示词里提炼」。
15. **本地模型（ComfyUI 等）**：用 ComfyUI、A1111 或 Forge 出的 PNG 拖进来时，ArtLoom 会读出图里写着的参数（底模、seed、步数、CFG、采样器、尺寸、LoRA、IP-Adapter 权重、正向和负向提示词），点开大图在右边「出图参数」里看，能复制 seed。底模文件名写进模型档案的 `aliases`，出图就自动记成那个模型。「给别的模型写」里也能选本地模型，AI 会写英文的正向和负向提示词，并说明参考图接到工作流的哪里。即梦下载的图里没有这些参数。
   - **用 ComfyUI 出图**：装好 ComfyUI 便携版和某个出图方案要的模型文件（见上面「自带的示例方案」）后，以 Qwen-Image-2.1 Turbo 为例：在配方页提示词上方切到「Qwen-Image-2.1 Turbo（ComfyUI）」，点提示词下面的「用 ComfyUI 出图」，选出几张（1～4）。ComfyUI 没开会自动在后台启动（不留黑窗口，要等一会儿，按钮旁边显示「正在启动」），启动记录在 `app/comfyui.log`。顶栏「出图工具」按钮上的小圆点是本机 ComfyUI 的状态（灰的没开，绿的开着，黄的闪是正在出图或启动；没选本地模型就没有圆点），点开能看闲了多久、启动、释放显存、关闭。点菜单里的「打开」就在 ArtLoom 里看 ComfyUI 的网页（不会另外弹浏览器），那一页右上角也有「释放显存」（程序还开着，模型卸掉，下次出图重新读）和「关闭 ComfyUI」，有图在出时不能点；它开着会占几 GB 显存，玩游戏前记得释放或关掉。装在哪：本机设置 `app/settings.local.json` 的 `comfyHome`（`tools\setup.ps1 -ComfyHome`），没写就用模型档案的 `comfy.home`，再没有就到各盘根目录、用户文件夹找。端口默认 8188，「模型」页的 ComfyUI 位置里能换（存成本机设置的 `comfyPort`，启动时加 `--port`）；Windows 有时会把一段端口预留掉（winnat，这时 ComfyUI 启动报 WinError 10013），ArtLoom 启动 ComfyUI 前会查，被预留就自动换一个能用的端口并记下来。它用这一版的参考图（按上传顺序）和这份提示词出图，旁边显示进度，出好一张就自动记进这一版的出图记录（模型、seed、提示词都记着）。第一张要多读模型，会慢一些。这一份提示词的设置里写了「步数」「CFG」「采样器」、有负向提示词的，也会填进工作流（工作流里没有这一项的就照工作流原样跑，比如 Qwen Turbo 的步数是固定的）。哪个模型能这样出图，看模型档案里有没有 `comfy.workflow`。出图框里点「改参数」能只给这一批临时改提示词、seed、步数、CFG、LoRA 强度、参考图强度和起始，实际用的值记进每张图；改过参数的出图不算进这一版的平均分，觉得好就「存成新的一版」。
   - **导入工作流**：工作流不写在代码里，是从 ComfyUI 导出来的。在 ComfyUI 里用菜单「工作流 → 导出 (API)」存一份 JSON，拖到「模型」页某个本地模型那页的「高级：工作流」。ArtLoom 存到数据文件夹的 `workflows/<名字>.json`（自带的几个在 `app/defaults/workflows/`，同名的以数据文件夹为准），旁边 `<名字>.map.json` 记着映射：哪个节点的哪个输入是正向提示词、负向提示词、参考图（按顺序几张）、seed、宽高、步数、CFG、采样器。映射是自动认的（顺着采样节点的 positive、negative 两路往上找），认不准的标红，在下拉框里选好再「保存映射」。参考图比工作流里的读图节点多时，照最后一个复制一份接到编号 +1 的输入上（如 `image_3`），少的去掉。导入后马上「检查本机」：ComfyUI 开着就问它缺哪些节点、哪些模型文件（`ckpt_name`、`unet_name`、LoRA……）本机没有；没开只按 ComfyUI 便携版的 `ComfyUI\models` 查文件。都在才能「试跑一张」（图放在 数据文件夹的 `.chat/workflow-tests`，不记进出图记录）。表格里选这个模型出图、修手、修脸各用哪个工作流（存进模型档案的 `comfy.workflow` 和 `operations.<操作>.workflow`），也能选「手动做」或「不做」；配方页的操作按钮只列这个模型能做的。普通「保存」出来的工作流（界面用的格式）不收，要用「导出 (API)」。
   - 别的方案（自带的 NoobAI 两个，或你自己另存的）也是这样出图。
   - Qwen-Image-2.1 的许可只允许研究和评估用途。
16. **设置和关于**：顶栏右上角的齿轮。「设置」里选「问 AI」用 Claude 还是 Codex（其他 AI 先占个位置），看和换「桌面壁纸」的文件夹，也能「清理缓存」：AI 看图用的缩略图和打分裁的手脸放大图（数据文件夹的 `.chat/thumbs`、`crops`），删了下次用到再做，对话记录和用量不删；「关于」是版本和这个应用的简介。

「问 AI」用的是本机的 Claude Code（`npm install -g @anthropic-ai/claude-code`，再运行一次 `claude` 登录你的 Claude 账号），用量算在你的订阅里，不用 API key。

换成 Codex 的话：装好 Codex，在「设置」里点「登录 Codex」，在打开的网页里登录一次。ArtLoom 给 Codex 单独开了一个文件夹（`%LOCALAPPDATA%\style-recipes\codex-home`），用的是这份单独的登录，你自己 Codex 里的 AGENTS.md、skills、插件、记忆都不会带进来。它能改的只有数据文件夹，不能联网；它是靠运行只读命令看文件的，所以理论上能读到 data 以外的文件（Claude 那边读不到），系统提示词里要求它只看数据文件夹、skill、默认模型档案和关联的参考图文件夹。Codex 不报金额，用量只记 token。改了 `app/` 里的后台代码后要关掉黑色窗口重新打开。

写卡片和提示词的规则在项目自己的 skill 里（`.claude/skills/`，给 Codex 的一模一样的副本在 `.agents/skills/`）：`recipes` 管角色卡、风格卡、配方、改版和打分，「问 AI」把它放进系统提示词；`character-design` 管设计新造型、新角色（方案、概念图、定稿进角色卡）和三视图、素体、表情差分；`quick-draw` 是出图命令；`local-models` 讲各个出图模型怎么选、怎么装、提示词怎么写（事实看 `app/defaults/models` 里的模型档案）。在这个文件夹里开 Claude Code 或 Codex 会话就会用上它们。

## 转换配方

做法固定、每次换一张图的事（「转像素」：把 AI 画的「像素风」图转成严格像素画；或者去背景、裁掉空白、补成方图、缩放这类给游戏素材的处理），建一个转换配方：图上右键「送去转换…」，或者在首页「新建转换配方」，选好做法（按 8 像素一格、并到几种颜色、去掉纯色背景……）。做法是一串步骤，「改做法」里能改参数、加一步、删一步；标着「不用模型 · 不花钱」的是本机 Python 脚本，不调 AI 模型。去背景后人物边上还剩一圈背景色混出来的颜色（绿底剩一圈深绿），把「去背景」的「收边」调到 1～2 圈（顺带去掉背景色映在头发、描边上的那层颜色）；两腿、胳膊中间被围住的背景，在「去被围住的背景」写个面积（比如 64 像素），比这小的零星点不动；这一项默认关着，人物身上有和背景接近的颜色（白底白衣、白发，深色底配深色描边）时别开，会把那块衣服、头发一起去掉。原图和结果成对排着，能打分、改做法、批量重转；放进来还没转的图不想转了点「移除」（只从配方里拿掉，图片文件不删）。也可以用命令跑：`node tools/draw.mjs --convert <转换配方 id> --input <图>`。去背景只从四边往里去，被人物围住的那几块（两腿间、胳膊和身子中间）在结果图的 ⋯ 里选「点掉背景…」，点哪块去哪块，另存成新的一张。

![转换配方：原图和转出来的严格像素画成对排着](https://raw.githubusercontent.com/RedCarpG/assets/main/artloom-style-recipes/05-convert.png)

*转换配方：左边是原图，右边是按 8 像素一格、16 色、去掉背景转出来的严格像素画（110×148 格）。*

## 数据在哪

代码和数据分开放：角色、风格、配方、出图、收藏都在数据文件夹里，不进这个仓库的 git。数据在项目的 `data/` 文件夹；想放别处（比如自己的私有 git 仓库）就在 `app/settings.local.json` 写 `dataDir`，或运行 `tools\setup.ps1 -DataDir <文件夹>`。数据文件夹要备份到 git 的话请用**私有**仓库（风格参考图多半是别人的作品，不能公开）。

- ArtLoom 按这个顺序找数据文件夹：环境变量 `RECIPE_DATA` → `app/settings.local.json` 的 `dataDir` → 项目的 `data/`。`data/` 还没有时，第一次打开 ArtLoom 会建好（带示例角色卡）；写了 `dataDir` 却找不到就打不开，告诉你怎么办（不会悄悄建一个空的，免得以为数据丢了）。
- `安装作图环境.cmd` 默认用项目的 `data/`（没有就新建）；放在别处用 `tools\setup.ps1 -DataDir <文件夹>`（会写进 `dataDir`），要从自己的数据仓库克隆就再加 `-DataRepo <git 地址>`。也可以自己运行 `node app/datadir.mjs --create <文件夹> --save`。
- 出了新图、改了卡片，记得在数据文件夹里提交、推上去（`git add -A`、`git commit`、`git push`），换电脑才拿得到。
- 模型档案、出图工具清单和 ComfyUI 工作流不算个人数据，默认的放在代码的 `app/defaults/`；数据文件夹里的 `models/`、`tools/`、`workflows/` 有同名文件时以它为准，多出来的是自己加的。在「模型」页挂工作流、导入工作流都写进数据文件夹，代码里的不动。

## 文件夹

```
<数据文件夹>/（默认是项目的 data/，不进 git；可以用 dataDir 指到别处）
  characters/<角色>/character.json + refs/    角色卡和人设图
  styles/<风格>/style.json + refs/            风格卡和风格图
  recipes/<配方>/recipe.json + outputs/       配方的每一版、出图记录、出的图
  favorites.json                             收藏
  models/、workflows/                        （可选）自己加的或改过的模型档案、工作流
  .chat/                                     「问 AI」的对话记录、缩略图（不进 git）
app/defaults/models/、tools/、workflows/      默认的模型档案、出图工具清单（本地 / 在线）、ComfyUI 工作流
tmp/                                          临时文件（即梦任务记录 jimeng-state、试出的图 jimeng-out），不进 git
.local/                                       每台电脑自己装的：即梦 CLI（bin/）、检测模型（models/），不进 git
examples/data/                                新建数据文件夹时拷进去的示例（一张角色卡，没有图）
tools/setup.ps1                               安装作图环境（双击 安装作图环境.cmd）
site/                                         介绍页和演示数据：tools/build-site.mjs 生成 GitHub Pages 上的网站（见 site/README.md）
app/                                          小应用（Node，无依赖；chat.mjs 是「问 AI」；crops.py 是打分时裁手和脸，要 Python；datadir.mjs 找数据文件夹）
```

数据都是普通的 JSON 和图片，可以直接备份或放进 git。删掉的出图会移到 `outputs/_deleted/`，删掉的参考图会移到 `refs/_deleted/`，不会被彻底删除。关联文件夹里的图不在数据文件夹里，备份时要另外备份那个文件夹。

## 示例出图

作者自己的角色 Cirra，用自带的示例方案「NoobAI-XL 1.1 + 像素 LoRA」在本机 ComfyUI 出的像素小人，再用转换配方「转像素」：

![原图 → 转像素：左边是模型出的「像素风」图，右边是转出来的严格像素画](https://raw.githubusercontent.com/RedCarpG/assets/main/artloom-style-recipes/pixel-before-after.png)

同一个配方改了几版（Q 版 → 正常比例 → 更写实的像素画）：

![同一个配方的三版出图](https://raw.githubusercontent.com/RedCarpG/assets/main/artloom-style-recipes/pixel-versions.png)
