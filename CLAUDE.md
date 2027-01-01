# 项目档案：ArtLoom

Node 小应用，无 npm 依赖。做到哪、以后做什么、平时维护什么见 `docs/roadmap.md`（新功能定了、做完了回去改）。后端入口 `app/server.mjs`（只管请求入口和启动，按功能拆成 `app/` 下的 paths、cards、recipes、comfy-jobs、routes 等模块，对照表在 `server.mjs` 开头；加接口写进 `routes.mjs` / `routes-ai.mjs`），前端 `app/public/`（无框架）。用法见 `README.md`。

**先读数据文件夹的 `dev/NOTES.md`（有的话）**：数据文件夹默认是项目的 `data/`，写了 `app/settings.local.json` 的 `dataDir`（或环境变量 `RECIPE_DATA`）就在那里。那份文件是这台电脑和用户自己的约定（仓库地址、本机路径、分支流程、个人习惯），这份 `CLAUDE.md` 只写通用的；两边冲突时以 `dev/NOTES.md` 为准。
- 页面脚本按页面和功能分成几个普通 `<script>`（不是模块，共用全局，`index.html` 按顺序加载）：哪个文件管什么写在 `app/public/app.js` 开头。加新文件要加进 `index.html`（测试会查）；加载时就跑的语句只能用排在前面的文件里的东西。
- 页面里新加定时查询：看不见时不用的先看 `pageUnseen()`，用 `onPageSight` 在回来时马上查一次（`core.js`；嵌在别的软件里切走时 `document.hidden` 认不出）；等出图结果、报完成的不能停。改了跑 `tests/page-sight.test.mjs`。
- 启动：`启动 ArtLoom.cmd`（快捷方式也是它）→ `tools/start.ps1`：17567 上已经是 ArtLoom 就只开窗口、不重启；没开就在后台开 server，再用 `msedge --app=` 开一个单独窗口（用平常的 Edge 资料，不另开浏览器实例；没 Edge 找 Chrome，再没有用默认浏览器）。`建快捷方式.cmd`（`tools/shortcut.ps1`）在桌面、开始菜单建带图标（`app/public/icon.ico`）的快捷方式。前端还是普通网页，别依赖窗口特有的东西；外部链接照常 `target="_blank"`。重启是 `重启 ArtLoom.cmd`（`start.ps1 -Restart`），先问 `GET /api/busy`，有图在出就弹窗确认；出图任务都在内存里，别让启动入口偷偷重启。页面里也能重启：设置的「重启后台」、顶栏的更新提示（`GET /api/version` 比启动时和现在的代码，`app/version.mjs`）→ `POST /api/restart` 用 `Start-Process` 另起 `start.ps1 -Restart -NoWindow -NoPrompt`（页面已经问过有没有图在出）。

## 数据在单独的文件夹
- 用户数据（角色、风格、配方、出图、收藏）在单独的数据文件夹（最好是用户自己的私有 git 仓库），不在代码仓库里。下面说的「数据文件夹」都指它。
- ArtLoom 和出图命令按 `RECIPE_DATA` → `app/settings.local.json` 的 `dataDir` → 项目的 `data/` 找（`app/datadir.mjs`）。只有默认的 `data/` 会自动建（`createDataDir`，拷 `examples/data`：一张只有文字的示例角色卡，不放任何图）：`tools/setup.ps1` 建，ArtLoom 第一次启动也建；写了 `dataDir` 却不存在就报错，不悄悄建空的。`setup.ps1 -DataDir` 把数据放别处并写 `dataDir`，加 `-DataRepo` 从私有仓库克隆。`/data/` 在 `.gitignore` 里。
- 模型档案、出图工具清单、ComfyUI 工作流的默认值在代码的 `app/defaults/models`、`app/defaults/tools`、`app/defaults/workflows`；数据文件夹的 `models/`、`tools/`、`workflows/` 同名的优先。
- 模型分本地模型（ComfyUI）和在线模型（即梦、Midjourney……）两大类（`app/tools.mjs`）。即梦只是在线工具之一，别把它写成默认或唯一的；界面、skill 里说「在线模型」，具体到即梦的（积分、报价、CLI）才写即梦。ArtLoom 改档案、导入工作流只写数据文件夹。
- 在线接口不绑一家（`app/providers.mjs`）：每家一份档案在 `app/defaults/providers`（数据文件夹的 `providers/` 同名的优先），写用哪种「说法」（`protocol`）、地址、key 的环境变量名、模型；key 只从环境变量或本机设置的 `providerKeys` 读，档案里不放。密钥和登录授权存 `app/credentials.local.json`（`app/settings-file.mjs` 读写时和 `settings.local.json` 自动合并、分开）：**别打开、别输出这个文件**，看本机设置用 `node tools/draw.mjs --settings`，凭证只显示填没填。加一家说法一样的只加档案；说法不一样的在 `PROTOCOLS` 里加，配假 `fetch` 的测试（`tests/providers.test.mjs`，不连网）。出图命令里是引擎 `api`（`drawApi`）：模型写 `<接口>:<模型>`，一定先报价，`--resume <id> --approve` 才出，一份报价只能出一次；页面上要勾了那一家、填了 key（模型页「填写密钥」，`POST /api/providers/:id/key`，回答里不带 key）才列。测试用本机假服务器（`tests/api-draw.test.mjs`）。转换配方的「AI 改图」也能用（做法里 `model` 写 `<接口>:<模型>`，`app/convert.mjs` 的 `apiAiModel`；批量重转先逐张报价再确认合计）。
- 代码仓库是公开的：不放用户数据（没有 `data/`）、参考图、出图、真实界面截图、本机路径、私人仓库名。风格参考图多半是别人的作品，数据文件夹的仓库只能是私有的。

## 改代码
- 一件事一条短分支，开 PR 合进 `main`；具体谁合并、要不要 draft，看 `dev/NOTES.md`。
- 多个会话可能同时在改，开工前看清任务给的写入边界，别动别人在改的文件。
- 版本号是 `package.json` 的 `version`（`x.y.z`），别的工具靠它显示和查新版。发新版时改：只修 bug 升 z，加功能升 y，旧数据或出图命令的用法不兼容升 x；平常的 PR 不改，免得几个分支撞在一起。

## 快速检查
- `npm run check`：全部 .mjs 和页面 .js 过一遍 `node --check`（约 2 秒），改完先跑它。
- `npm test`（Node 22 以上，`node:test` + 内置 `fetch`，全部约 30 秒，4 核）。只跑一个文件：`npm test -- tests/xxx.test.mjs`。
- push 前检查：`npm run hooks` 装一次（`git config core.hooksPath .githooks`），以后每次 `git push` 先跑 `tools/pre-push.mjs`：`npm run check` + `tests/public-clean.test.mjs`（含现场生成网站再扫），约 8 秒，没过就不推。公开仓库的分支一推就公开，私人字样要在推之前拦住；CI 拿不到私人名单，查不了这一项。没找到私人名单会提示，用 `RECIPE_PUBLIC_SCAN` 指定。
- `npm run dev`：在 17568 端口起 ArtLoom，数据是 fixture 的临时拷贝（`tmp/devdata`，`-- --reset` 重置），改 `app/` 自动重启、改 `app/public` 刷新页面；不碰真实数据，不碰 17567。
- 测试里 ComfyUI 的轮询和 websocket 等待调到 100 毫秒（`RECIPE_COMFY_POLL_MS`、`RECIPE_COMFY_WS_MS`，`tests/helpers.mjs` 设的）；新写等 ComfyUI 的测试别另加固定睡眠。
- 测试把 `tests/fixtures/data/` 拷到临时目录，用 `RECIPE_DATA` 和 `PORT=0`（后台自己让系统给空端口，`startServer` 从启动那行读实际端口）起一个 server，跑完删掉。`app/server.mjs` 只有直接运行才 listen，别的模块不导入它（`tests/no-listen.test.mjs` 查），测试导入 `app/*.mjs` 不会占端口。
- 最后一个测试比对真实数据文件夹（`dataDir` 和项目的 `data/`）前后的文件清单（顶层 `.cache` 缩略图不算），碰了就失败；都没有的电脑跳过。
- `tests/public-clean.test.mjs` 扫要进 git 的文件（`git ls-files`，新文件要先 `git add` 才扫得到）：用户名路径、邮箱、token、聊天记录片段、会话 id、会话分支名，图片只许应用图标、`app/public/brands/` 里各家服务的标志（小的纯 SVG）和测试用的 1×1 PNG。私人字样（本机路径、私有仓库名）不写在测试里，读数据文件夹的 `dev/public-scan.json`（或环境变量 `RECIPE_PUBLIC_SCAN`），没有就跳过那一项。挂了就改成通用写法，个人的约定写进 `dev/NOTES.md`。

## 规矩
- **数据文件夹是用户真实的角色、评分和出图，不要随手改。** 测试和试验写操作一律用临时数据目录（`RECIPE_DATA=<临时目录>`）。
- fixture 要小：JSON 从数据文件夹精简而来，图片用 1×1 PNG，不要拷原图进仓库。
- 改了 `app/server.mjs`（或 `app/` 里其他后台代码），用户要重启 ArtLoom（页面设置里的「重启后台」，或双击 `重启 ArtLoom.cmd`；`启动 ArtLoom.cmd` 和快捷方式不会重启）才生效，PR 里写明。
- 加界面、改界面先读 `docs/DESIGN.md`（风格、颜色字号、例外、截哪些图），再照 `app/public/UI.md`（一行一件事、状态用小标、说明进悬停提示、按钮和链接怎么分）。
- 完整的 `npm test` 本机可以不跑，交给 CI（改了 ComfyUI、即梦、数据文件夹相关的除外，见下面「只有本机能验证的」）；push 前检查必须过。PR 上有 Actions 跑同样的测试（`.github/workflows/test.yml`：`npm run check` + `npm test`，PR、推到 `main` 时跑，也能手动触发；Windows + Node 24 为主，另有 Linux 的 Node 24 和 22；CI 临时装 Playwright + Chromium，页面测试也跑）。CI 红了先修，别合。CI 上没有数据文件夹、ComfyUI、即梦、Python 模型，这些测试自己跳过，见下面「只有本机能验证的」；跳过条件写在测试里，别为 CI 加特殊分支。
- 测试里等「后台做完某件事」用轮询到条件成立、按时间算的期限（不是固定次数 × 固定间隔）：全套并行跑、机器忙时起一个 node 子进程要好几秒，按次数算的期限会偶尔不够。

## 作图环境（每台电脑自己装，不进 git）
- `tools/setup.ps1`（双击 `安装作图环境.cmd`）装：即梦 CLI → `.local/bin`（加进用户 PATH），即梦 Skill → `.claude/skills`、`.agents/skills`，检测模型 → `.local/models`；设用户环境变量 `DREAMINA_CANVAS_STATE_DIR` = `tmp/jimeng-state`。
- 临时文件放项目的 `tmp/`（即梦出图下载到 `tmp/jimeng-out`），不往 C 盘放。
- 从 Claude 桌面版里跑即梦 CLI，shell 没带上 `DREAMINA_CANVAS_STATE_DIR` 时先手动设好，否则写 `%APPDATA%` 会报 `local_state_io_failed`（MSIX 虚拟化）。
- 用哪些出图模型由用户自己选：ArtLoom「模型」页卡片上的「启用」（勾上马上生效，`app/draw-choices.mjs`、`POST /api/draw/choices`），或 `setup.ps1 -ChooseModels`（顺便装好要的东西）；两边写的都是 `app/settings.local.json` 的 `models`（没写过 = 全都能用，空数组 = 一个都不用），`draw.mjs` 和出图对话框只用这些；别替用户改。测试用 `RECIPE_SETTINGS` 指向临时设置文件。
- 这台电脑的 ComfyUI 位置写在 `app/settings.local.json` 的 `comfyHome`（`setup.ps1 -ComfyHome`），优先于模型档案的 `comfy.home`；都没写就到各盘根目录、用户文件夹找 `ComfyUI`、`ComfyUI_windows_portable`（`app/comfy.mjs` 的 `detectComfyHome`）。默认档案里不写本机路径（测试会查）。

- 一键安装（`app/local-setup.mjs`，「模型」页的「在本机出图」）：只装模型文件档案里写了 `download`（Hugging Face 的 `repo`、`path`）和 `sha256`、`bytes` 的，页面只传方案编号；镜像也照样比哈希，不许跳过。加能一键装的模型就在 `app/defaults/model-files` 补这三项，哈希从 Hugging Face 的 LFS 指针抄。默认推荐 = `model-catalog.json` 的 `starter`。测试用 `RECIPE_COMFY_PORTABLE_URL`、`RECIPE_COMFY_INSTALL_ROOT`、`RECIPE_HF_URL` 指假的，别往真硬盘根目录装。ComfyUI 新的英文报错加进 `app/comfy-errors.mjs`。

## 出图命令
- `tools/draw.mjs` 是给别的工具和 AI 用的出图入口（即梦或本机 ComfyUI），不经过 ArtLoom 后台，图存数据文件夹的草稿 `drafts/<来源>/<日期>/`（`app/drafts.mjs`；来源 = `--from`，没写用调用方所在 git 仓库名，不在仓库里用当前目录名）。草稿不进 git（`drafts/.gitignore`，没有就自动写），只有来源的显示名、合并 `drafts/sources.json` 进；「作品」页（`drafts.js`）看「最近」或「按项目」，收进配方、设定图存进角色才复制进会进 git 的地方。`tmp/quick/` 只放出图命令干活用的东西（即梦报价单、参考图缓存、转换配方的中间图），旧版本存在那里的图用 `--migrate-quick` 或作品页的「移入草稿」搬。项目 skill `quick-draw` 讲怎么用；`.claude/skills/quick-draw` 和 `.agents/skills/quick-draw` 两份要一样（测试会比）。
- `--model`、`--ratio` 没有默认值（即梦不是默认引擎）；即梦不写 `--max-credits` 只报价（退出码 10）。把报价告诉用户，同意了再 `--resume`，别自己调高。
- 弃用（`setDiscarded`，草稿 `.json` 的 `discarded`：原因、谁标的、时间）只让作品页、角色页、选图不再列，文件不动，**没有自动删除，别加**。作品页的「其他」= `listDrafts` 标了 `minor` 的来源（不足 5 件、没起名没合并，或没写来源）。刚出好的图由 `app/image-check.mjs` 查损坏、全黑、全白、全透明，只抓这几种，拿不准的留下。
- 按配方出图是 `--recipe`（`app/recipe-call.mjs` 的 `planRecipe` 把配方的某一版翻成普通出图要的几项，只读配方；`--recipes` 列出、`--show` 只看、`--scene` 只换写画面的段落、`--no-title` 去掉标题段落）。草稿 `.json` 和出图记录的 `recipe` 记着配方和版本。花钱的规矩和普通出图是同一条路，别在这里另开口子。
- 画的是哪个角色记在草稿 `.json` 的 `characters`（出图命令的 `--character`、页面的「指定角色…」写；没有这一项就按参考图用了谁的认，空数组 = 谁都不是，`app/drafts.mjs` 的 `charactersOf`；作品页「多选」能一次改一批）。角色页的「草稿」照它列，不自动存进角色。
- 「创作」页（`public/create.js`，首页）只是入口：出图走 `POST /api/draw`（选了配方传 `recipe: { id, version, scene }`，后台转成 `--recipe`），网站平台走任务，不另开口子；在线模型一律先报价。直接生成视频见下一条。界面上叫「作品」的就是草稿文件夹 `drafts/`。
- 直接生成视频（`app/video-providers.mjs`，出图命令的 `--kind video`、`drawRemote`）和图片在线接口共用档案和 key，档案另写 `videoProtocol`、`videos`；说法不一样的在 `VIDEO_PROTOCOLS` 里加，配假 `fetch` 的测试（`tests/video-providers.test.mjs`）。规矩：先报价；**一单只交一次**——交单前独占新建 `pending/<id>.sent`，拿到单号先存盘，之后只问状态、下载；说不准有没有交成的不自动再交，让用户去那家网站看。改这里要跑 `tests/video-draw.test.mjs`。
- 生成 3D 模型（`app/model3d-providers.mjs`，出图命令的 `--kind 3d`）和视频走同一套（`drawRemote`、`app/remote-jobs.mjs`），规矩一样；档案另写 `modelProtocol`、`models3d`，只做 3D 的（Tripo、Meshy）不写 `protocol`。每个模型的参数名、贴图档写在档案里。改这里要跑 `tests/model3d-providers.test.mjs`、`tests/model3d-draw.test.mjs`，改 `remote-jobs.mjs` 两边都跑。要登录、不用 key 的在线服务（档案写 `mcp`、`oauth`）走 `app/mcp.mjs`：OAuth 登录、刷新、调工具都在那里，令牌存本机设置的 `providerLogins`，不进 git、不回给页面、不进日志；第一家是「Tripo 会员」（`app/tripo-studio.mjs`，扣会员积分；档案的 `privacy` 写模型公不公开，要有官方依据才写，没写就提示看那家的说明），交单前先用 `tools/list` 核对参数，断了用 `idempotency_key` 查，不重交；改了跑 `tests/tripo-studio.test.mjs`。预览用 `app/public/vendor/model-viewer.min.js`（第三方文件，不改内容），`.vrm` 用 `app/public/vrm-view.js`（three-vrm，才画得出 MToon 的阴影和描边），预览图是旁边的 `<名字>.poster.png`，不算一张作品。定稿用「存进角色…」或 `--save-model` 复制到 `characters/<角色>/models/`（`app/card-models.mjs`，记在角色卡的 `models`），会进数据仓库的 git。
- 3D 对比（`app/public/compare3d.js` 是窗口，`compare3d-scene.js` 镜头和画面，`compare3d-marks.js` 画线、上色、辅助线）：两边都用 `VrmKit` 画、灯的方向一样，别一边换成 model-viewer，灯光的差别会被当成改动；不按整张脸的框对齐（下巴变长会被盖住）；画面没变不重画，换模型、关窗口要 `dispose`。部件照节点名认（`model-looks.js`：`makeup_`、`outfit_<套>_<件>`）。单独预览的「头发」「衣服」开关（`findQuickLooks`、`model3d.js` 的 `look3d`）另按节点名和材质名的常见词认（VRoid 的衣服只有材质名分得开），GLB 从 model-viewer 内部的 scene 取，换它的版本、改认法跑 `tests/model-looks.test.mjs`。「素模、剪影、线框、打光」（`clay3d.js` 的 `Clay3d`，加看法写进 `CLAY_VIEWS`）三处共用：只换显示的材质、关掉换回，线框另外动了几何的 `groups` 和 `edge`，也要还原；对比的「上色」也换左边的材质，先换回原来的再交给它；model-viewer 不给 `ShaderMaterial`，借它地面阴影用的那个。`VrmKit` 缺导出时照 `vendor/README.md` 重新打包。改了跑 `tests/compare3d.test.mjs`。
- 用外部软件打开 3D 模型（`app/open-model.mjs`，设置 `modelViewer`；选软件、启动和图片软件共用 `app/external-app.mjs`）：对任何软件都一样，程序后面跟一个文件绝对路径的参数，起来就放手、不看退出码；不能这样开的（Blender）在 `viewerArgs` 加一条，别写死某个软件。没选程序时先问 Windows 有没有能用的默认程序（`app/default-app.ps1`，应用商店的应用卸载后关联还在，不能只看 ProgId），没有就让页面弹出选择，不交给系统报错。页面只传编号，不传路径和程序。改了跑 `tests/open-model.test.mjs`。
- 绑定骨骼（`app/rig3d-providers.mjs`，出图命令的 `--rig`、页面的「绑定骨骼…」）也走 `drawRemote`，规矩一样；档案另写 `rigs`。报价前用 `app/glb-info.mjs` 看面数和有没有骨架；Tripo 会员生成的模型在草稿 `.json` 记着 `api.asset`（那边的编号），绑骨直接用，外面来的先上传、导入。上传、导入、能不能绑的检查都在交单之前，失败不计费。改了跑 `tests/rig3d.test.mjs`、`tests/tripo-studio.test.mjs`。
- 只能在网站上做的平台走任务（`app/draft-tasks.mjs`：`--task`、`--tasks`、`--import` 和「作品」页共用），一个任务一份 `drafts/_tasks/<id>.json`。视频、3D 模型只在草稿里：`draftFile` 默认只认图片，看、删、指定角色才传 `{ video: true }`。不自动操作任何平台的网页。网站做好的文件靠「下载」文件夹认（`app/downloads.mjs`）：只在任务点过「打开网站」之后看，用户点了才复制导入；测试用 `RECIPE_DOWNLOADS` 指临时文件夹，别看真的下载文件夹。只做某一类的网站在工具清单里写 `kinds`。
- 别的工具直接跑出图命令时，进度写在数据文件夹的 `drafts/_running/`（`app/tool-jobs.mjs`，一单一个文件、带进程号），页面的「其他工具」和左下角小卡照着显示（`public/tool-jobs.js`）；命令被关掉就显示已中断。ArtLoom 自己发起的带 `RECIPE_APP_JOB`，不写。这里出错不能影响出图；改了跑 `tests/tool-jobs.test.mjs`。
- `GET /api/jobs` 是给别的软件用的公开接口（`app/job-feed.mjs`，字段和改动约定在 `docs/jobs-api.md`；ArtLoom 没开时用 `--jobs --json`）：表里的字段改名、删掉要把 `schema` 加一。各处出图完成调 `notifyDone` 时带上 `job`（任务 id），别的软件才知道要不要再提醒。
- 做完主动通知登记过的软件（`app/job-announce.mjs`，格式在 `docs/jobs-api.md`「做完时收通知」）：页面发起的、本机 ComfyUI、批量转换由后台发（`jobEnded`，新加的任务种类结束时也要调），其他工具的由出图命令退出前发；用户停下的、只报价的不发，出错不能影响出图。对任何软件都一样，别写死某一个。测试用 `RECIPE_LISTENERS` 换掉登记文件夹。改了跑 `tests/job-announce.test.mjs`。
- 每一单记进数据文件夹的 `drafts/log.jsonl`（`--history` 看，不进 git），`--from` 记是哪个项目要的；`--out` 只是另外复制，草稿里总留一份。测试里跑出图命令的数据文件夹要用临时拷贝（会写 `drafts/`），别直接指 `tests/fixtures/data`。

## 项目 skill
- `.claude/skills/` 下自己写的 skill：`recipes`（卡片、配方、改版、打分）、`character-design`（设计新造型、新角色，三视图、素体、表情差分）、`quick-draw`（出图命令）、`local-models`（模型怎么选、装、用）。`.agents/skills/` 里各有一份一样的给 Codex，两边一起改（测试会比）。
- 「问 AI」面板（`app/chat.mjs`）把 `recipes/SKILL.md` 正文放进系统提示词，`character-design` 用到时读。面板里只有 Read/Glob/Grep/Edit/Write，这两份 skill 的做法不能依赖运行命令。改了要重启 ArtLoom 才生效。
- 规则写在这几份项目 skill 里；别处的全局 skill 只当入口，指到这个仓库。

## 网站（GitHub Pages）
- 介绍页 + 演示版：`tools/build-site.mjs` 从 `app/public` 原样拷前端，`<html>` 加 `data-demo`，用 `examples/data` + `site/demo-data` 起一个后台把读的接口存成 JSON；图全是生成的占位图（真图只写网址进 `site/demo-images.json`，不进仓库）。说明在 `site/README.md`。
- 演示模式在 `core.js` 开头（`DEMO`）：`api()` 和页面里直接 `fetch('/api/…')` 都接住，读的读存好的 JSON，写的、出图的报「演示版不能用」。本机运行没有 `data-demo`，行为不变（`tests/site.test.mjs` 查）。页面里新加的地址要用相对的，新加页面一打开就问的状态接口，演示版里报错就在 `DEMO_STUBS` 给个「没开」的回答。
- `pages.yml`：推到 `main` 发布到 `gh-pages` 根目录（`clean-exclude: pr-preview/`）；`pr-preview.yml`：每个 PR 发布到 `pr-preview/pr-<编号>/`，关掉自动删。
- 公开扫描（`public-clean.test.mjs`，push 前也跑）会现场生成一份网站一起扫，所以 push 前检查多几秒。

## 只有本机能验证的
要真软件、真硬件的，测试里跳过，写进 PR 在本机看：
- 端口 17567 上用户自己在跑的 ArtLoom（测试用随机端口，别去连、别重启 17567）。
- ComfyUI：本机便携版、显卡出图。
- 打分裁手脸：Python + `.local\models` 里的 onnx 模型（旧位置 `%LOCALAPPDATA%\style-recipes\models` 也认）。
- 转像素：Python + Pillow + NumPy，加可选的 img-inspect skill 的 `look.py`（`app/pixel.mjs` 按 `RECIPE_LOOK_PY` → 设置 `lookPy` → `~/.claude/skills` → `~/.agents/skills` 找，找不到「转像素」变灰）。转换规则在那个 skill 里改，不抄进本项目。
- 出图命令真出图：即梦（花积分、要登录）、ComfyUI（要显卡）。
- 「问 AI」：本机登录的 Claude Code / Codex。
- 桌面壁纸、资源管理器（PowerShell / explorer.exe，只支持 Windows）。
- 即梦网页出图。
