# ArtLoom 路线图

做到哪了、以后做什么、平时要维护什么。会话开工前先看这里；新功能定下来、做完了都回来改这份。设计文档、调研和开发截图放在私有的开发素材仓库（位置见数据文件夹的 `dev/NOTES.md`），不进这个公开仓库；这里只写一句话和状态。

更新：2026-12-30（版本 1.0.0，代码到 PR 86）

## 方向：别人做好的不重复做（2026-12-23 用户定）

ArtLoom 自己只做别的工具没有的：角色卡 × 风格卡的配方和版本、挑图改版、设定图、出图命令。别人已经做好的接过来用，不自己再做一遍：

| 这一块 | 接谁 | 状态 |
|---|---|---|
| 出的图带出图参数，别的看图、管图软件（Image MetaHub、Infinite Image Browsing……）读得到 | A1111 的 `parameters` 格式；ComfyUI 出的图本来就带节点图 | 做完：在线模型出的 PNG 写进去（`genmeta.mjs`、`tools/draw.mjs`），旧图不动；真软件里读不读得到待本机看 |
| 装 ComfyUI、管模型文件 | Stability Matrix、自己克隆的 ComfyUI | 做完：认 `main.py` + `venv` 的装法，读 `extra_model_paths.yaml` 里放在别处共用的模型（`comfy.mjs` 的 `comfyLayout`、`modelFolderDirs`）；真 Stability Matrix 待本机试 |
| 在线出图不绑一家（2026-12-23 用户定：通用化 = 多家接口都照顾到） | 每家一份档案（`app/defaults/providers`，数据文件夹的 `providers/` 能加、能盖），按「说法」翻成那家的请求：OpenAI 那种（OpenAI、火山方舟，别的照它写的中转也行）、OpenRouter、谷歌 Gemini（Nano Banana）、fal、Replicate | 做完：`app/providers.mjs` + 假 fetch 的测试 + `tools/provider-try.mjs`（先报价、`--yes` 才出，和出图命令分开）；2026-12-29 对照各家文档核对过参数和价钱。**都没有真调过**：账户暂时没有余额 |
| 把这些接口接进出图命令、出图条（和即梦、ComfyUI 一样选模型、先报价再出、记草稿和出图记录） | `draw.mjs` 的 `drawApi`、模型页「填写密钥」 | 做完，另加一条路，没动即梦、ComfyUI 的；转换配方的「AI 改图」、批量重转也接了 |
| OpenAI 带参考图（它要走另一个地址 `/images/edits`） | — | 做完：档案里模型写 `edits: true`；没真调过 |
| Midjourney | 没有官方接口，也不许自动操作 | 不接：网站出图再拖回来 |
| 画布修图 | Krita、系统的图片软件 | 做完：出图的「⋯」里「用外部软件打开」，保存后记成原图的后续（`external-edit.mjs`）；用哪个软件在设置里选。真软件待本机试 |

装模型这一类（Civitai 页、插件安装、「适合这台电脑」）和 Stability Matrix 重复最多，只修 bug、不再加功能（用户 2026-12-30 定）。跨平台启动、英文界面先不做。

## 接下来（2026-12-30 整理）

代码都已合并，没有写到一半的功能。现在缺的是在真机上验收：下面第 1 项列的都只用模拟的模型、AI 或设备测过，验过之前别当成没问题。顺序是建议，用户没有逐条定过。

1. **本机验收**
   - 出图：配方页用本机 ComfyUI 出一张、修一次手，即梦报价后出一张（11 月底以后合进来的出图改动大多只用假模型测过；出图命令用本机 Qwen 出过一张，正常）。
   - 出图命令按配方出图（`--recipe`、`--scene`）：换了画面后，角色和画风是否还和配方一致。
   - 「问 AI」新建配方：真 AI 会不会直接写第一版、给出图卡片，该用户点头时有没有「同意」按钮（PR 86）。
   - 用外部软件打开、手机访问（PR 85），「关闭 ComfyUI」（PR 79），作品页多选指定角色、角色页「存进」（PR 80、81）。
2. **在线接口真出第一张**：六家都接进了出图命令、出图条、转换配方，等账户有余额，先报价、用户同意再出，照结果修。
3. **拿一件真活从头做到交付**：用 ArtLoom 给别的项目出一套要用的图，中途只修挡路的问题，不加功能。出图用 `--recipe`；上线两周后仍没有项目用它（看 `--history`），就不再往这个方向投入。
4. **首次使用引导**：没装出图工具和 AI 时，新用户走不到出图。近期主要自己用，所以先不做；要给别人用时排到最前面。
5. **视频生成**：通用部分已做（用户 2026-12-30 同意先做通用的）；接即梦视频、本机视频见「以后做」。

## 已经做完的

| 功能 | 说明 | 代码 |
|---|---|---|
| 角色卡、风格卡、配方 | 角色 × 风格（模型随时换），按出图记录和打分改版；AI 盲评打分、裁手脸 | `cards.mjs`、`recipes.mjs`、`crops.py` |
| 配方页「操作」 | 修手、修脸（裁出来修、贴回原图，记成原图的后续）、三视图、素体、表情差分 | `operations.mjs`、`ops.mjs`、`patch.py` |
| 修图 · 局部重绘（局部重绘） | 和修手、修脸在同一个「修图」窗口。在出图或角色参考图上自己圈一块（框、画笔、橡皮），写这块改成什么，只重画那块、只在圈里贴回，记成原图的后续。本地模型用自带工作流 `sdxl-inpaint`（只用 ComfyUI 自带节点，裁块后重画，8GB 能跑）；在线模型（即梦）先报价再出。真 ComfyUI、真即梦的效果待本机试；Qwen 还没配局部重绘工作流 | `region.mjs`、`public/region.js`、`patch.py` |
| 转换配方 | 做法固定、每次换一张图（转像素、AI 改图再转像素，去背景、裁边、补边、缩放）；「改做法」能加、删步骤；去不掉的背景在结果图上点掉；出图命令 `--convert` | `convert.mjs`、`pixel.py`、`imgops.py`、`public/cut-at.js` |
| 设定图 | 角色页「设定图」：全身三视图、头部三视图、素体、表情差分、Live2D 立绘（正面 A 字、手和头发不挡身体、白底无投影，给拆图层用），挑参考图、填提示词、报价出图、存进造型；各有打分细则。「造型」那块的「生成新造型…」用同一个窗口：一句衣服 + 衣服参考图，带上正脸和素体出正面全身，挑好的存成新造型 | `sheets.mjs`、`public/sheets.js`、`public/score-rules.js` |
| 色板、拼设定表 | 角色卡 `palette`（共用 + 按造型），角色页能改、复制色号，「让 AI 取色板」看图取色；「拼设定表」用浏览器把设定图和色板拼成一张 PNG，下载或存进造型 | `palette.mjs`、`public/palette.js` |
| 出图方案 | 底模和 LoRA 分开管：模型文件登记、方案页改组成、出图时临时改 LoRA 强度 | `schemes.mjs`、`comfy.mjs` |
| 出图命令 | 别的项目、工具出图的入口（在线模型或本机 ComfyUI），不用开 ArtLoom | `tools/draw.mjs` |
| 按配方出图 | 别的项目写配方和画面内容（`--recipe`、`--scene`），就按调好的画风和角色出图，不用重写提示词、重挑参考图；`--no-title` 去掉配方里的标题字。本机 Qwen 真出过一张，角色保得住、厚涂笔触偏弱；即梦、`--no-title` 的真实效果待试 | `recipe-call.mjs`、`tools/draw.mjs` |
| 一版配方的模型、LoRA、参数 | 一版 = 画什么，模型 + LoRA 是每张图记下的出法；配方、转换配方、设定图、修图共用一个出图条；平均分按出法分组；挑出第一张「最好」就记成这一版的默认。设计和每步的实际做法见 `docs/design/version-model.md` | `model-caps.mjs`、`public/model-ref.js`、`public/draw-bar.js` |
| 对话出图、挑图 | 「问 AI」能提出图卡片，人点了才出；新建配方后直接给出这张卡片，AI 要用户点头时有「同意」按钮（只管改文件）；撤销只撤 AI 那一句改的，期间用户新建的卡片、记的出图和打的分都保留（`undo-merge.mjs`）；一批图挑最好 / 一般 / 不要，代替逐张打分。设计见 `docs/design/chat-first.md`（① ② ③ 做完，④ 模型下载不做，和上面「装模型」那块重复） | `chat-draw.mjs`、`public/chat-draw.js`、`public/pick-grid.js` |
| 挑完直接写下一版 | 配方页出图条下面是「这一批」：最新一次出的（或拖入的）几张，挑过之后写一句要改什么，点「让 AI 写下一版」就发出去，写好切到新的一版，在线模型自动报好价（点「出图」才花）；要求可以不填 | `public/recipe.js` 的 `batchPanel`、`askNextRound` |
| 选出图模型 | 「模型」页：能用哪些、各适合做什么（档案的 `goodFor`），勾这台电脑用哪些（本地模型 / 在线模型），旁边写能不能用、缺什么；马上生效。命令行 `setup.ps1 -ChooseModels` 写同一项 | `draw-choices.mjs`、`public/models.js` |
| 「出图中」小卡 | 出图时去了别的页面，左下角一张小卡：在出什么、进度，点了跳回发起的地方；出好了点了去看图，几个任务合成「出图中 2」点开看。在显示进度的那一页不显示。在线模型出的配方图由后台记进出图记录，刷新、关掉页面不会漏，重新打开接着显示进度；断网会自动再取，后台中途关了、下次启动接上，都不重复提交（`draw-jobs.mjs` 的 `recoverDrawJobs`） | `running-jobs.mjs`（`GET /api/jobs`）、`public/draw-card.js` |
| 创作页（首页） | 一个入口：写描述、选配方或角色、选用什么做。本地模型直接生成，在线模型先报价、确认才出，网站平台建任务；「待处理」列报价、进度和没做完的任务。填写的内容和设置刷新后保留，几个窗口同时开着互相同步，做过的可以「重新编辑」；任何图片的菜单里「用于创作…」带去当参考图、做视频或 3D。导航是创作、作品（含收藏）、配方、角色与风格，模型在「模型与服务」里。只用假的出图脚本测过 | `public/create.js`、`routes-ai.mjs` 的 `/api/create/plan` |
| 直接生成视频 | 文生视频、首尾帧、参考图；时长、分辨率、声音可选；先报价、确认才提交，中途断了只取回不重复计费。不绑一家：OpenRouter、火山方舟、谷歌、fal 各一份档案。只用假接口测过，没有真生成过；谷歌的后台执行支不支持视频，文档没写明 | `video-providers.mjs`、`tools/draw.mjs` 的 `drawRemote` |
| 生成 3D 模型 | 图片（1～4 张，注明哪一面）或文字生成带贴图的 GLB；贴图、面数可选；报价、只提交一次、断了取回和视频共用一套（`remote-jobs.mjs`）。不绑一家：Tripo、Meshy、fal（Tripo、混元 3D、Rodin）各一份档案。「Tripo 会员」通过 Tripo 官方的 Studio MCP 扣网站会员积分：在「模型」页登录，报价是官方参考值；真实登录、真实参数没试过（交单前会先核对参数，对不上就停）。「作品」页可旋转预览、下载、导入（GLB、VRM、FBX、OBJ、STL）。只用假接口测过，没有真生成过。不含绑骨、动作、减面 | `model3d-providers.mjs`、`tripo-studio.mjs`、`mcp.mjs`、`tools/draw.mjs` 的 `drawRemote`、`public/model3d.js` |
| 网站任务接成品 | 打开网站后，「下载」文件夹里新出现的同类文件列在任务下，点一下导入；普通导入时自动对上唯一的同类任务；3D 任务带图片和哪一面，Tripo、Meshy 列为可选网站（`kinds: ["3d"]`，不占顶栏）。用户 Windows 电脑的真实下载没试过 | `downloads.mjs`、`draft-tasks.mjs`、`public/draft-tasks.js` |
| 草稿 | 出图命令的图按来源存进数据文件夹的 `drafts/`（不进 git），「作品」页看「最近」或「按项目」、收进配方，画错的标「弃用」（只隐藏、可恢复，不自动删）；画角色的（`--character`，没写按参考图认）列在角色页，点「存进…」才进角色 | `drafts.mjs`、`image-check.mjs`、`public/drafts.js` |
| 导入图片和视频、网站任务 | 「作品」页能导入（选文件、拖入、粘贴）任何平台的图片和视频，视频直接播放，按类型、平台筛选。只能在网站上做的平台：先建「待在网站完成」的任务，复制提示词、打开网站，导入成品后带着任务的信息进草稿；出图命令 `--task`、`--tasks`、`--import` 做同样的事。不操作那些网站。视频只能看、删、指定角色，不进配方和角色的参考图。这是「所有作图、做视频都经过 ArtLoom」的第一阶段，下一阶段是创作页和新导航 | `draft-tasks.mjs`、`public/draft-tasks.js` |
| Civitai 页 | 搜底模、LoRA、工作流，下载装进本机 ComfyUI | `civitai.mjs` |
| 适合这台电脑 | 「模型」页按显卡、显存、内存给精选清单里的图片 / 视频模型标流畅、可运行、无法运行和原因，推荐量化、估速度；显卡、显存从系统读（nvidia-smi、注册表、macOS），不用开 ComfyUI；Civitai 搜索结果标同样的判断（设计见 `docs/model-fit.md`） | `model-fit.mjs`、`hw-detect.mjs`、`defaults/model-catalog.json`、`public/model-fit.js` |
| 资源占用 | 「模型」页「ComfyUI 设置」：给别的程序预留显存、闲多久释放和关闭、显卡正被别的程序占着时出图前先问（只读 nvidia-smi）。预留显存的实际效果和速度代价还没在本机测过 | `gpu-load.mjs`、`comfy-jobs.mjs` |
| 一键装 ComfyUI 插件 | 「检查本机」缺节点旁给出插件和「安装」，「模型」页「ComfyUI 插件」能更新、卸载；只装档案、工作流里写明的插件（`plugins`），每次先确认；git clone + 便携版自带 Python 装依赖，装完重启 ComfyUI | `comfy-plugins.mjs`、`public/comfy-plugins.js` |
| 「网页」标签 | ComfyUI 页上面一排小标签：ComfyUI 加自己加的网页（Civitai……），嵌在沙箱里，切走再回来不重新加载；后台查 X-Frame-Options、CSP frame-ancestors，网站不让嵌的标 ↗、点了开 Edge 应用窗口，首页能嵌、登录页不让嵌的（Civitai：嵌着永远登录不上）也开窗口（Edge 窗口用平常的资料，本来就登录着）；每个网页能在「嵌进来 / 开窗口」之间切，嵌着的上面一行有「在窗口里打开」，页面里有防嵌脚本的（如 LiblibAI 是空白）自己切成「开窗口」。列表记在 `settings.local.json` 的 `webPages` | `web-pages.mjs`、`public/web-tabs.js` |
| 局域网访问 | 设置里开启（默认关），手机输口令看图、挑图、打分、收藏；单独的监听（17569）和单独的小页面，主后台照旧只听本机。只放行名单里的几个接口，加功能时在 `lan.mjs` 里逐个加，不转发主后台。未加密，只给可信网络用。真手机、Windows 防火墙待本机试 | `lan.mjs`、`app/lan/` |
| 后退、前进 | 顶栏最左两个按钮（应用窗口没有浏览器的），和 Alt+←/→ 一样；没得退、没得进变灰；回到上一页滚回原处 | `public/nav-history.js` |
| 网站 | 介绍页 + 演示版（GitHub Pages），每个 PR 有预览 | `tools/build-site.mjs`、`site/` |

## 以后做（还没排期）

按用户 2026-11 定的方向列，顺序不代表先后；开工前和用户确认要哪个，定了写进「接下来」。

1. **换造型、换姿势**：一张出图 + 另一套造型的参考图（或一张姿势图、骨架图）。
2. **See-through 拆图层**：等本机试跑出能用的工作流再接（设定图、Live2D 立绘、色板已经做完，见上表）。
3. **角色 LoRA**：训练集导出已经有了（`lora.mjs`）；训练要更大的显存，先不做。
4. **视频生成的下一步**（通用部分见上表）：接即梦视频（CLI 已支持，沿用报价流程）；本地先在 8GB 显卡上试 Wan 2.1 文生视频 1.3B（480P），再用 Wan 2.2 5B（GGUF Q4_K_M，720P，能图生视频）让定稿立绘动起来；带声音的 LTX-2.3 可选；MiniMax-H3、HyperFlow 这类要 24GB 显存，等换显卡或租云显卡再接。最后在角色页、配方页加「做成视频」。调研（2026-12-02）在开发素材仓库。

不做：让 AI 现场搭新的 ComfyUI 工作流（只用测过能跑的模板）；用在线工具的「拆图层」做 Live2D。

## 维护

| 什么时候 | 做什么 |
|---|---|
| 每个 PR | `npm run check`、push 前检查；CI 三项（Windows Node 24、Linux Node 24、Linux Node 22）都绿才合。改了 CI 的作业名，仓库规则集里的必需检查要跟着改 |
| 改了后台代码 | PR 里写明要重启 ArtLoom；真出图、真数据迁移这类只有本机能验证的列出来让用户看 |
| Node 版本 | 测试矩阵跟着 Node 的 LTS 走：最老一档停止维护就换掉（2026-12 去掉了 Node 20），同时改 README、`tools/setup.ps1` 的最低版本 |
| GitHub Actions | 出现「Node.js xx is deprecated」警告时，把 `actions/checkout`、`actions/setup-node` 等升到新的大版本 |
| 在线模型、ComfyUI 升级 | 即梦 CLI（`setup.ps1 -UpgradeJimeng`）、ComfyUI 和社区节点升级后，本机各出一张图试一下；模型档案的参数以官方为准 |
| 项目 skill | `.claude/skills` 和 `.agents/skills` 两份一起改；做法变了同步改 skill |
