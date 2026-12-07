# 对话为主：AI 出主意、人只挑图（设计）

用户觉得现在要手动选的东西多、要看的字多、还要一张张打分，麻烦。参考别的出图软件「先下好模型，再在出图页里和 AI 对话出图」的做法，定的大方向：

- **保留** ArtLoom 的特色：配方和版本、出法（模型 + LoRA）分组的平均分、角色和风格卡。
- **交给 AI 操作**：挑配方、挑模型和 LoRA、填参数、看均分和这台电脑跑不跑得动。
- **人只做判断**：点「出图」、挑哪张好、哪张不要。

这份文档只是方案，还没改代码。先讲现在怎么做的，再走几遍目标体验，然后是四块设计、数据格式改动、要用户定的问题、分几个 PR。

能沿用的都沿用：出图条（`draw-bar.js`）、出图后台（`POST /api/draw`、`POST /api/recipes/:id/comfy`）、「出图中」小卡、出法分组（`howGroups`）、盲评打分的「AI 写文件、后台并进去」做法。新东西尽量少。

---

## 一、现在是怎么做的

### 1. 「问 AI」能做什么、不能做什么

- 后台 `app/chat.mjs` 的 `createChat().send`：调本机登录的 Claude Code（`claude -p`）或 Codex（`codex exec`），`PROVIDERS = ['claude', 'codex']`。
- 工具只有 Read / Glob / Grep / Edit / Write（Codex 是只读命令 + `apply_patch`），只能改数据文件夹；没有命令行、不能联网。系统提示词（`systemPrompt`）明写「不能出图」。
- 页面 `app/public/chat.js`：右侧抽屉，跟着当前页面换话题（`ctxFromHash`：角色、风格、配方、首页）。每句回复显示文字、「做了 N 步」、改了哪些文件和「撤销」（`messageHtml`）。
- 有一个现成的「AI 写文件、后台并进去」的做法：盲评打分时 AI 只写 `recipes/<配方>/ai-scores.json`，说完后 `applyScoreFiles` 校验、并进 `recipe.json`、删掉这个文件，这一句的改动照样能撤销。

### 2. 出图走哪几条路

| 从哪出 | 页面 | 后台 | 出好的图记在哪 |
|---|---|---|---|
| 配方页，本地模型 | `recipe-draw.js` 的 `rdComfy` | `POST /api/recipes/:id/comfy`（`comfy-jobs.mjs` 的 `runComfyJob`） | 配方的 `runs[]`，带 `how` |
| 配方页，即梦 | `jimengQuote` → `jimengDraw` | `POST /api/draw`（先 `quote`，同意后 `resume` + `maxCredits`）→ `runs/from-drafts` | 先进草稿，再记进 `runs[]` |
| 设定图、局部重绘、转换配方 | `sheets.js`、`region.js`、`convert.js` | `POST /api/draw`、`/api/region/comfy`、`/api/recipes/:id/convert` | 草稿或配方 |
| 别的工具、AI | 出图命令 `tools/draw.mjs` | 不经过后台 | 草稿 |

- 选什么由出图条 `app/public/draw-bar.js` 画：`drawBarState` / `drawBarHtml` / `drawBarBody`，按 `/api/draw/models` 每个模型的 `caps`（`app/model-caps.mjs`）收拢比例、张数、参考图上限、能改的参数、能不能挂 LoRA；「＋ LoRA」是 `GET /api/draw/loras`。
- 出法：`app/public/model-ref.js` 的 `runHowOf`（一张图当时用了什么，旧图推出来）、`howGroups`（按模型 + LoRA 分组）、`versionHowOf`（这一版设置的那组）。
- 进度：`app/running-jobs.mjs` 的 `GET /api/jobs` + 左下角「出图中」小卡 `draw-card.js`。
- **停不下来：** 本地出图、出图命令的任务现在都没有「停下」接口（只有 Civitai 下载、批量重转能停）。

### 3. 打分

- 每张图 `run.score`（自己打，0～10 整数，`recipes.mjs` 的 `clampScore`）、`run.aiScore`（AI 盲评）。`core.js` 的 `runScore` = 自己的优先，没有用 AI 的。
- 平均分：`recipe-draw.js` 的 `runStats` → `plainStats`，去掉修手修脸（`rawRuns`）和参数改过的（`scoredRuns`），按出法分组。
- 打分界面是一行十颗星（`starsHtml`），每张都要点；DESIGN.md 里也记着星星只有 15×15，太小。

### 4. 「这台电脑跑不跑得动」

- `app/model-fit.mjs`：`rateModel` 对精选清单（`defaults/model-catalog.json`）给「流畅 / 能跑 / 跑不动」和原因，`estimate` 估每张几秒，`measuredSpeeds` 从 `drafts/log.jsonl` 算实际耗时（按方案 id，最近 20 单的中位数）。
- 模型页、Civitai 搜索结果用它标；出图时不用它。

### 5. 默认出法还没地方存

`docs/design/version-model.md` 定了「设成这一版的默认」「存成方案」两个按钮，用新字段 `v.draw`（第 ③ 步做了）。一版的默认 = `v.draw`，没有就是 `settings.模型` 的文字 + 这个模型的方案现在挂的 LoRA。

---

## 二、目标体验（走三遍）

### 场景 1：在风格页说「把冬装 Cirra 画成这个风格，出 4 张」

1. 用户在「水彩」风格页打开「问 AI」，说这句话。
2. AI 读角色卡、风格卡，看有没有「Cirra（冬装）× 水彩」的配方。没有就照 skill 建一个配方、写第一版提示词（和现在一样，算这一句的改动，能撤销）。
3. AI 看 `.chat/draw-options.json`（后台准备的出图参考，见第三节）：这台电脑能用哪些模型、跑不跑得动、哪个出法均分高。挑一个，写一份出图提议。
4. 对话里先是一两句话，下面一张卡：

   ```
   ┌──────────────────────────────────────────────┐
   │ 出 4 张 · Cirra（冬装）× 水彩 v1               │
   │ [本机] NoobAI-XL + 水彩 0.7   约 1 分 30 秒    │
   │ 为什么 ?                                        │
   │                 [改设置 ▸]  [不要]   [出图]     │
   └──────────────────────────────────────────────┘
   ```

   「为什么」收在 `?` 的悬停里（「这组均分 7.4，12 张；这台电脑流畅」）。
5. 点「出图」：卡片换成进度（和配方页一样的进度条），左下角「出图中」小卡照常有。
6. 出好了，卡片换成 4 张缩略图：「哪张最好？哪张不要？」点一张图 = 最好（亮边 + ★），点角上的 ✕ = 不要。
7. 挑了一张最好的：这一版还没有默认出法，就把这组记成默认，卡片底下一行小字「记成了这一版的默认 · 撤销」。

### 场景 2：在配方页说「再来几张」

1. AI 看到这一版有默认出法（`v.draw`），提议只写「这一版、4 张」。
2. 卡片照默认填好，一点「出图」就出。用户一个字段都不用选。
3. 出好照样挑。这批挑出的最好的又是默认那组，不用再问。

### 场景 3：「用即梦出 2 张高清的试试」

1. AI 提议即梦 + 2K + 2 张。
2. 卡片一出来，后台先去报价（报价不花积分），主按钮写「出图 · 约 8 积分」，旁边一个 `[花钱]` 小标。
3. 用户点了才按这个报价出（`maxCredits` = 报价，后台照现在的规则）。AI 写不了积分上限，也点不了按钮。
4. 没登录即梦：卡片里给「登录即梦」（和配方页一样的流程）。

---

## 三、设计

### 1. 「问 AI」能出图：AI 写提议，人点出图

**做法：沿用盲评打分的「AI 写文件、后台并进去」。** AI 不直接出图，只写一个提议文件；说完后后台读、校验、补上估时和报价，发给页面画成卡片；用户点了，页面调现有的出图接口。

为什么不给 AI 一个真的「出图」工具（MCP）：

- 两家 AI 的工具机制不一样；写文件两家都会（Claude 的 Write，Codex 的 `apply_patch`），以后接 OpenAI 兼容接口的也一样。
- AI 没有任何能花钱、能占显卡的能力，权限边界最简单：**出图只能由页面上用户的一次点击发起**。
- 和打分同一套，代码少。

#### 提议文件

AI 写 `.chat/draw-plan.json`（数据文件夹里，`.chat/` 已经是「问 AI」的状态文件夹）：

```json
{
  "kind": "recipe",
  "recipe": "cirra-winter__watercolor",
  "version": "v1",
  "variant": "",
  "model": "noobai-xl-1.1",
  "loras": { "watercolor-xl": 0.7 },
  "count": 4,
  "ratio": "3:4",
  "resolution": "",
  "why": "这组均分 7.4（12 张），这台电脑流畅"
}
```

- `kind`：`recipe`（出进配方的一版，出好记进 `runs[]`）或 `draft`（随手出，带 `prompt`、`refs`，走 `POST /api/draw`，出进草稿）。以后加 `video`。
- `model`、`loras`、`count`、`ratio`、`resolution` 都可以不写：`recipe` 先照这一版的默认出法（`v.draw`，第 3 块），再照 `versionHowOf`。「再来几张」只写 `kind`、`recipe`、`version`、`count`。
- 提示词不在提议里：配方的提示词就是这一版的（要改先改版本，和现在一样能撤销）。`draft` 才带 `prompt`。
- 一句话最多一份提议；要比两个模型就写两句话，或者写成 `plans: [...]`（最多 3 份，一张卡片一行一份）。

#### 后台：`app/chat-draw.mjs`（新）

- 在 `send` 的 `finish` 里、`applyScoreFiles` 旁边调 `readDrawPlan()`：读、删文件，校验，结果放进这句回复（`reply.plan`）和 `done` 事件。
- 校验（错了不报错，卡片上写原因，带「让 AI 改」）：
  - 模型用 `resolveModelRef` 翻成档案 id，必须在 `drawModels()`（设置里勾了的）里；
  - 张数、比例、分辨率、参考图张数按 `caps` 收拢（和出图条同一份能力）；
  - LoRA 只认 `loraChoices` 里装好的、同一系的；
  - 配方、版本、分支要存在；这一版没有给这个模型的提示词时，卡片写「这一版没有给 X 的提示词」，主按钮灰着。
- 补上：
  - **估时**：本地模型先用 `measuredSpeeds` 的实际耗时，没有就用 `rateModel` / `estimate`，× 张数；ComfyUI 没开加一句「先启动 ComfyUI」。配方页本地出图的耗时（`job.secs`）也记进 `drafts/log.jsonl` 那份，估得越用越准。
  - **跑不跑得动**：能对上精选清单的给流畅 / 能跑 / 跑不动；跑不动的卡片主按钮照样能点，但标红小标。
  - **花不花钱**：在线模型标 `[花钱]`；即梦卡片一出来，页面就发一次 `quote: true`（不花积分），报价回来写在主按钮上。
- 系统提示词（`systemPrompt`）把「不能出图」改成一段：「要出图就写 `.chat/draw-plan.json`，用户点了才出；不要写积分上限；写完用一两句话说挑了什么，细节在卡片里」。规则细节写进项目 skill `recipes`（两份一起改），不写死在 `chat.mjs`。

#### 给 AI 的出图参考：`.chat/draw-options.json`

每句话之前后台现写一份（只在内容变了时重写），系统提示词里说「要出图时先读它」。不直接附进话里，省 token：

```json
{
  "models": [
    { "id": "noobai-xl-1.1", "name": "NoobAI-XL 1.1", "kind": "local", "fit": "流畅", "secsPerImage": 22,
      "caps": { "count": [1, 4], "ratios": ["3:4", "1:1"], "maxRefs": 1, "loras": true } },
    { "id": "jimeng:seedream_5.5", "name": "即梦 · Seedream 5.5", "kind": "online", "paid": true, "caps": { "count": [1, 4], "resolutions": ["2K", "4K"] } }
  ],
  "recipe": {
    "id": "cirra-winter__watercolor",
    "versions": [
      { "id": "v1", "default": { "model": "noobai-xl-1.1", "loras": [{ "file": "watercolor-xl", "strength": 0.7 }] },
        "groups": [{ "model": "noobai-xl-1.1", "loras": "watercolor-xl@0.7", "n": 12, "avg": 7.4, "best": 3, "drop": 2 }] }
    ],
    "loraChoices": [{ "id": "watercolor-xl", "name": "水彩", "strength": 0.7 }]
  }
}
```

- `models`：`drawModels()` + `rateModel` + `measuredSpeeds`。
- `recipe`：当前打开的配方（或风格页、角色页上相关的几个配方）每版的 `howGroups` 和均分、挑选数，现成函数算。

#### 页面：对话里的出图卡

- `chat.js` 的 `messageHtml` 看到 `m.plan` 就画卡片（新文件 `app/public/chat-draw.js`，放在 `chat.js` 后面）。
- 卡片一行写「出几张 · 配方 版本」，一行写出法（`howGroupLabel`）+ 小标（`本机` / `花钱` / `流畅` / `跑不动`）+ 估时；「为什么」进 `?` 的悬停。
- **「改设置 ▸」展开就是出图条**（`drawBarHtml`，用提议预填）。出图条不删：配方页照旧有，在对话里收进卡片。
- 点「出图」：调和配方页同一套出图函数。把 `recipe-draw.js` 里的 `rdComfy`、`jimengQuote`、`jimengDraw` 拆出一个不依赖页面状态的 `startRecipeDraw({ recipe, version, variant, body })`，配方页和卡片都用它。
- 卡片的状态（提议、在出、出好、没出成、不要了、停了）存进对话记录（新接口 `POST /api/chat/plan`，`{ ctx, turn, state, job?, runs? }`），刷新页面接得上；在出的任务照样进 `GET /api/jobs` 和「出图中」小卡，`origin` 加一种 `chat`（点了回到对话所在的页面并打开对话框）。

#### 出错和取消

| 情况 | 卡片上 |
|---|---|
| 提议不对（模型没勾、张数超了、没有这个版本） | 红字原因 + 「让 AI 改」（把原因作为下一句发回去） |
| ComfyUI 没开 | 照现在：自动启动，进度里写「启动 ComfyUI」 |
| 即梦没登录 | 「登录即梦」，和配方页一样 |
| 另一批正在出（`comfyBusy`） | 主按钮灰，「等那一批出完」 |
| 出图失败 | 「没出成：原因」+「再试」；已经出好的几张照样能挑 |
| 不想出了 | 出之前：「不要」；在出：「停下」 |

「停下」要补两个接口：

- `POST /api/comfy/jobs/:id/cancel`：调 ComfyUI 的 `/interrupt`，删掉这批还在排队的；出好的照样记下。
- `POST /api/draw/jobs/:id/cancel`：停掉出图命令的子进程。即梦已经提交的任务停不了、照样扣积分，提交以后按钮灰掉，写「已经交给即梦，停不了」。

对话的「停下」只停 AI 说话，不停出图，两个分开。

#### 权限边界

- AI 能做的只有写提议文件。提议里写什么都不会自己发生：出图、花积分、占显卡都要用户在卡片上点一次。
- 后台不接受提议里的积分上限；即梦照现在的规则：先报价，点了才带 `maxCredits = 报价` 去出。
- 提议的内容（模型、张数、积分）全写在卡片上，点之前看得到。参考图文件夹里的文字就算让 AI 写了奇怪的提议，也只是多一张没人点的卡片。
- 一句回复最多 3 份提议、每份张数按 `caps` 收拢，免得一张卡片排上几十张。

#### 各家 AI 怎么接

- Claude、Codex：都靠写文件，不用加工具；`chat-hook.mjs` 不用改（`.chat/` 在数据文件夹里本来就能写）。
- 以后的「OpenAI 兼容接口」：没有文件工具的，退一步认回复里的 ```` ```artloom-draw ```` 代码块（内容同提议文件），后台在 `finish` 里从回复文字抠出来，页面不显示这段。
- 视频：`kind: 'video'`，模型能力从 `model-caps.mjs` 来，卡片一样，估时更长。等有视频工作流再做。

### 2. 打分改成「挑」

#### 界面

- 一批图出好（对话卡片里，和配方页那一批出图组上）：一排缩略图，上面一句「哪张最好？哪张不要？」。
  - **点图 = 最好**（亮边 + ★，可以挑几张）；再点取消。
  - **点角上的 ✕ = 不要**（图变暗，折进「不要的 N 张」）。
  - 两样都没点的算「一般」。在这一批里点了第一下，这一批就算挑过了。
  - 大图里左右翻、按键 `1` 最好、`x` 不要。
- 细打分（星星）保留：看大图、出图记录里照旧能打，不是主路径。星星的可点区域太小，这次不动（DESIGN.md 记着的，另做）。
- 可选：一批 4 张以上时有个小按钮「让 AI 先排」：用现有的盲评打分，打完按 `aiScore` 排序，AI 觉得最好的那张虚线框标出来；用户点了才算数。

#### 数据

- 每张图加 `run.pick`：`"best"` | `"ok"` | `"drop"`。`PATCH /api/recipes/:id/runs/:run` 多认一个 `pick`（`null` = 取消）。在一批里第一次点时，同一批没点过的记成 `"ok"`。
  - 「同一批」：本地出图按 `run.comfy.batch`；即梦按 `runs/from-drafts` 那一次（加一个 `run.batch`，同一次记进来的一样）。
- **「不要」不删图**，只是折起来，还算进平均分（烂组合就该拉低它那组的分）；要删照旧用删除。

#### 怎么折算成平均分

- 一张图的分：`score`（自己打的星）→ `pick` 折算 → `aiScore`，前面有就不看后面的。改 `core.js` 的 `runScore` 一处，平均分、最高分、封面都跟着变。
- 折算：**最好 = 8，一般 = 6，不要 = 3**（满分 10）。挑出来的就是「这一批里最好的」，不等于满分，所以不给 10；要更准就打星。
- 「我的平均分」照这个算；悬停写「X 张是挑的、Y 张打了分」。`plainStats` 的「待评」改成「没挑过也没打分的」。
- 出法分组不变（`howGroups`），每组多两个数：挑过几张、最好几张，给 AI 和「记默认」用。
- **旧数据不改：** 没有 `pick` 的图照旧用 `score` / `aiScore`，平均分和现在一样。

### 3. 挑出满意的就记成默认（`v.draw`）

- 新字段（`version-model.md` 方案 B 里定的）：

  ```json
  "draw": { "model": "noobai-xl-1.1", "loras": [{ "file": "watercolor-xl", "strength": 0.7 }],
            "params": { "count": 4, "ratio": "3:4" }, "from": "r23" }
  ```

  `from` 是哪张图让它成了默认（给人看、给撤销用）。
- `model-ref.js` 的 `versionHowOf` 先看 `v.draw`，没有再照现在的（`settings.模型` + 方案的 LoRA）。分组的「主要那组」、出图条的预选、对话提议的默认都跟着它。
- **什么时候记：**
  - 这一版还没有 `v.draw`：挑出第一张「最好」时自动记它那组，提示「记成了这一版的默认 · 撤销」。
  - 已经有了、这次最好的是另一组：不自动改，提示里给按钮「设成这一版的默认」。
  - 出图组上（配方页）也有这个按钮，和「存成方案」（去模型页另存方案，给别的配方用）一起放进「⋯」。
- 写法：后台新接口 `PUT /api/recipes/:id/versions/:vid/draw`（`null` = 去掉），走 `writeJsonAtomic`，进撤销（`/api/undo`）。
- 「再来几张」：提议只写版本和张数，后台照 `v.draw` 填，卡片上直接能点。

### 4. 少看字、先装好能用的（只写方向和接口）

- **字少：** 状态一律小标（`本机`、`花钱`、`流畅`、`在出`、`没出成`），说明进 `?` 悬停（`UI.md` 已有的写法）。对话回复先一两句，细节在卡片里；系统提示词里要求「出图提议时少说」。
- **模型页「推荐给这台电脑」：** 页面最上面一排 3～5 张卡：按用途（动漫、写实、像素……）挑 `rateModel` 给「流畅」的，一张卡一个「下载」。点了是一个安装任务，几步串起来：
  1. 装 ComfyUI（以后做，现在没装就提示）；
  2. 下载模型文件（复用 Civitai 下载，`civitai-jobs.mjs`；不在 Civitai 的按清单里的地址下）；
  3. 装要的插件（复用 `comfy-plugins.mjs`，只装清单里写明的）；
  4. 登记模型档案、勾进「出图模型」；
  5. 试出一张。
- 接口（先定形状，不细化）：
  - `POST /api/setup/install { catalogId, quant }` → 任务 id；
  - `GET /api/setup/jobs`，每步 `{ step, state, progress, error }`；
  - `POST /api/setup/jobs/:id/cancel`。
  - 精选清单每项要补 `files[]`（地址、大小、sha256、放哪个文件夹）和 `plugins[]`。
- 对话里也能提「装模型」：以后加一种提议 `kind: 'install'`，同样是一张卡片、点了才装。
- 「下载模型」「一键装 ComfyUI 插件」「推荐这台电脑能跑的」合成这一件事，现有的 Civitai 页、插件管理留着给想自己挑的人。

---

## 四、数据格式改动

| 在哪 | 加什么 | 旧数据 |
|---|---|---|
| `recipe.json` 的 `runs[]` | `pick`: `best` / `ok` / `drop`；`batch`（即梦那次记进来的） | 没有就照旧用 `score` / `aiScore` |
| `recipe.json` 的 `versions[]` | `draw: { model, loras, params, from }` | 没有就照 `settings.模型` + 方案的 LoRA |
| 数据文件夹 `.chat/` | `draw-plan.json`（AI 写，后台读完就删）、`draw-options.json`（后台写，给 AI 看）、`history.json` 里回复多 `plan` 和卡片状态 | 不进 git（`.chat/` 本来就不进） |
| `defaults/model-catalog.json` | 每项 `files[]`、`plugins[]`（第 4 块） | 没有的项不出「下载」 |

不迁移，不改旧记录。项目 skill `recipes` 的 schema 一节跟着写 `pick`、`draw` 和提议文件（`.claude`、`.agents` 两份）。

---

## 五、要用户定的问题

| # | 问题 | 选项 | 推荐 |
|---|---|---|---|
| 1 | AI 怎么提出图 | A. 写提议文件，后台读（和盲评打分同一套）　B. 给 AI 接一个真的出图工具（MCP） | **A**：两家 AI 一样接，AI 没有任何能出图、花钱的能力 |
| 2 | 本机出图（不花钱）也要点「出图」吗 | A. 都要点　B. 本机的 AI 提了就出 | **A**：一种做法；以后要省一步再加开关 |
| 3 | 在线模型什么时候报价 | A. 卡片一出来就报价（不花积分），按钮上写积分　B. 点「报价」才报 | **A**：少点一下，报价本来不花钱 |
| 4 | 挑选怎么折算成分 | A. 最好 8 / 一般 6 / 不要 3　B. 不折算，另算「挑中率」，不进平均分 | **A**：平均分、分组、封面都不用改口径 |
| 5 | 「不要」的图 | A. 留着、折起来、照样算分　B. 移进 `_deleted` | **A**：烂组合要留着拉低它那组的分 |
| 6 | 挑完记默认 | A. 还没默认时自动记，已有不同的给按钮　B. 每次都问　C. 全自动换 | **A** |
| 7 | 让 AI 先排序 | A. 4 张以上给个「让 AI 先排」按钮　B. 每批自动排　C. 不做 | **A**：AI 打分花用量，不自动 |
| 8 | 挑图格子放哪 | A. 对话卡片和配方页出图组都用同一个　B. 只在对话里 | **A**：同一件事一个做法 |

---

## 六、分几个 PR 做

每步一个 PR，能单独上线；改了后台都要重启 ArtLoom。

### ① 对话出图

- 新 `app/chat-draw.mjs`（读提议、校验、估时、写 `draw-options.json`），`chat.mjs` 的 `finish` 调它、系统提示词改那一段；新 `app/public/chat-draw.js`（卡片）；`recipe-draw.js` 拆出 `startRecipeDraw`；`POST /api/chat/plan`；两个 cancel 接口；`running-jobs.mjs` 的 `origin` 加 `chat`；skill `recipes` 两份加「出图提议」。
- **验收：**
  - 测试：假的 `claude`（现有测试用 `CLAUDE_BIN` 指假程序）写一份提议 → `done` 事件带校验后的 `plan`；模型没勾、张数超、版本不存在各报对的原因；提议里写了积分上限被忽略；`draw-plan.json` 读完被删。
  - 测试：cancel 接口对假 ComfyUI 发了 `/interrupt`，出好的照样记下。
  - 本机（只有本机能验证）：真 Claude、真 ComfyUI 走一遍场景 1；即梦走一遍场景 3，确认不点不扣积分；`npm run dev` 截对话卡片的宽中窄、深浅色。
- **实际做法（和上面写的不一样、或上面没写到的）：**
  - `done` 事件和对话记录里是 `plans`（数组，一句最多 3 份），不是 `plan`；AI 想给几个选择就写 `{ "plans": [...] }`。
  - 挡着不能出：配方 / 版本不存在、模型没勾、这一版没写给这个模型的提示词、参考图太多或找不到、转换配方。张数超了、比例分辨率不支持、分支和 LoRA 不认识：照能用的改了（记进 `fixed`），卡片上不提示，不挡。被挡的卡片多一行原因和「让 AI 改」，「出图」灰着。
  - 卡片精简（用户看了截图定的）：第一行「N 张 · 模型名 + 估时」，右上角 ✕ = 不要；配方名、版本只有出到别的配方、别的版本才写；不显示「本机」「花钱」「流畅 / 能跑」，跑不动才有红色小标（花钱看主按钮「出图 · N 积分」）；没有 `?`，AI 为什么挑这个在模型名的悬停里；第二行只有左边「改设置」、右边「出图」。
  - 对话框顶部一行「Claude · 在聊：…」，用量进这一行的悬停；底部的常用说法只在还没说话时显示。
  - 卡片上不改提示词（改设置只管模型、LoRA、张数、比例、参数）；要改提示词让 AI 改一份提议。
  - 停下：本机出图的任务最后是 `error`、原因「停下了（出好的 N 张已经记下）」，不加新状态；即梦交出去以后停不了，接口回 409，卡片上「停下」灰着。
  - 给 AI 估「能不能跑」的显卡信息只用设置里记下的，不现查。
  - 即梦出到一半刷新页面：图照样记进出图记录，但这一批改过的出法（模型、比例、分辨率）没记上，按这一版的默认算（这些只在页面内存里）。

### ② 挑图

- `run.pick`、`run.batch`；`PATCH runs/:run` 认 `pick`；`core.js` 的 `runScore` 折算；挑图格子组件（对话卡片、配方页出图组共用）；「让 AI 先排」接现有盲评。
- **验收：**
  - 测试：折算（有星的看星、只挑的按 8/6/3、都没有的看 AI）；同一批第一次点，其余记 `ok`；没有 `pick` 的旧 fixture 平均分和改之前一样。
  - 本机：配方页、对话里各挑一批，平均分和分组跟着变。
- **实际做法（和上面写的不一样、或上面没写到的）：**
  - 挑图格子（`app/public/pick-grid.js`）里**点图是放大**（和别处一样），右上角 ★ = 最好、左上角 ✕ = 不要，再点一次回到一般（用户看了定的）。
  - 大图里 **B 最好、X 不要**（数字键已经是打 1～10 分），挑完跳下一张；右边摘要写「挑了最好 / 一般 / 不要」。
  - 配方页：每一版最新的那一批（`comfy.batch` 或 `batch`）在出图组标题下面一排格子；那一批都打过星、又没挑过就不出。出图卡上「★ 最好」「不要」小标，不要的变暗。
  - 「让 AI 先排」只在配方页的格子上（4 张以上、有 AI 没打的）；对话卡片里不给，因为它会另开一段对话把卡片顶掉。AI 打过分的格子按 AI 分排，用户还没挑最好时 AI 最高那张虚线框。
  - 平均分悬停写「N 张是挑的、M 张打了分」；「待打分」「待我评分」只数没挑也没打星的。给 AI 的 `draw-options.json` 每组多 `picked`、`best`、`drop`。
  - 挑图不进撤销（再点一次就改回来）。

### ③ 记默认

- `v.draw`；`versionHowOf` 先看它；`PUT .../versions/:vid/draw` + 撤销；自动记 / 按钮；提议照 `v.draw` 填；出图组「⋯」里的「设成这一版的默认」「存成方案」；skill 写 `draw`。
- **验收：**
  - 测试：没有 `v.draw` 时分组和现在一样；有了主要那组换成它；自动记只在没有时发生；撤销能还原。
  - 本机：场景 2，「再来几张」不用选任何东西就能出。
  - 改 `version-model.md` 和 roadmap 里「还没做」那句。
- **实际做法（和上面写的不一样、或上面没写到的）：**
  - 自动记在后台做：`PATCH runs/:run` 挑了 `best` 时（`recipes.mjs` 的 `drawAfterBest`）。回的出图记录多一个 `_draw`：`{ set, undo }`（记上了）或 `{ other, from }`（已经有另一组的默认），页面照它弹「记成了这一版的默认 · 撤销」或「设成这一版的默认」。
  - 从一张图推默认（`drawFromRun`）：模型 + LoRA 按它那组（`runGroupHow`，修过的按原图），`count` = 那一批出了几张，`ratio`、`resolution` 照它出图时记的。
  - `PUT .../draw` 认 `{ from: 出图 id }`、`{ draw: {…} }`、`{ draw: null }`；撤销类型 `draw`，还原成改之前的。
  - 出图后台不认 `v.draw`：出图条把它当这一版的 LoRA 默认（`loraDefaults`，提示里写「这一版默认是 0.7」），传给后台的 LoRA 和方案比（`draw-bar.js` 的 `loraBody: 'scheme'`），所以后台、出图记录都不用改。配方页和对话卡片同一个 `rdDrawDefaults`。
  - 「⋯」放在版本标题（主要那组）和「另外 N 组」每一行；「设成这一版的默认」照那组挑过最好、分最高的一张记；「存成方案」只在那组 LoRA 和方案现在挂的不一样时出，另存时 LoRA 换成那组的（`save-as` 多认 `loras`），存好去模型页。
  - 转换配方不记 `draw`（照这一版写的步骤）；新的一版（另存提示词、换参考图）不抄 `draw`。

### ④ 模型下载

- 精选清单补 `files[]`、`plugins[]`；`/api/setup/*` 安装任务；模型页「推荐给这台电脑」一排卡。
- **验收：**
  - 测试：安装任务用假下载、假插件串一遍，每步状态对；取消能停；清单没写 `files` 的不出「下载」。
  - 本机：在一台没装那个模型的电脑（或临时 ComfyUI 目录）点一次，装完能在对话里出图。

①～③ 做完，路线图「正在做」里 `version-model.md` 那一条收尾，换成这一份。
