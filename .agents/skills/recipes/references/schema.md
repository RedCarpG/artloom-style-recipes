# ArtLoom 数据格式

所有路径都相对数据文件夹（单独的数据文件夹，最好是私有 git 仓库；模型档案和工作流例外，默认的在代码的 `app/defaults/`，见「模型档案」）。新建时 id 用小写英文和连字符；配方 id 写成 `<角色>__<风格>`（以前的带 `__<工具>`，如 `__jimeng`，照旧，不改）。

角色卡、风格卡的 id 永远等于它的文件夹名。用户可能在资源管理器里手动改文件夹名（比如 `characters/silver-blue` → `characters/Cirra`），小应用读库时会自动理顺：把卡片的 `id` 改成新文件夹名，配方的 `character`/`style` 和 `uploads[].file` 里的旧路径一起改；直接丢进 `refs/` 但没登记的图片，会补进 `refs` 并算新图。所以读卡片时认文件夹名，不要假定 id 是英文。配方的 id 和文件夹名不跟着改。

## characters/<id>/character.json

```json
{
  "id": "Cirra",
  "name": "Cirra",
  "slug": "cirra（英文名，文件名用；可省，默认用 id）",
  "alias": "别名或说明，可省",
  "refs": [{ "file": "refs/01-daily/cirra_daily_halfbody.webp", "note": "半身，看服装", "look": "daily", "view": "halfbody" }],
  "refFolder": "D:\\画画\\KAI\\参考图（可省：关联的参考图文件夹，绝对路径）",
  "refFolderNotes": { "全身.png": "关联文件夹里某张图的说明，可省" },
  "analyzedRefs": ["refs/01-halfbody.webp", "@folder/全身.png"],
  "traits": [{ "part": "头发", "text": "……（所有造型共用、换衣服也不变的特征）" }],
  "ownStyle": "人设图自己的画风，不要带进新图",
  "pitfalls": ["共用的容易画错的地方，出图后对照检查"],
  "promptBlock": "直接拼进提示词的角色描述（脸、发、身形、气质，不写衣服），一段话",
  "looks": [
    { "id": "daily", "name": "日常装", "slug": "daily", "kind": "outfit", "folder": "01-daily", "linkFolder": "01-日常装",
      "outfit": "这套衣服的描述", "promptBlock": "拼在角色描述后面的服装描述，一段话", "pitfalls": ["这套衣服容易画错的地方"] },
    { "id": "素体", "name": "素体", "kind": "base", "folder": "00-base", "linkFolder": "00-素体", "outfit": "", "promptBlock": "", "pitfalls": [] }
  ],
  "palette": [
    { "name": "发色（主）", "hex": "#c8ccd6", "from": "refs/cirra_shared_portrait-front.png" },
    { "name": "外套", "hex": "#1d1f24", "from": "refs/01-daily/cirra_daily_fullbody-front.png", "look": "daily", "note": "可省：取色时的说明" }
  ],
  "ignoreFolders": ["90-外部参考", "99-归档"]
}
```

**色板（`palette`，只有角色有，可省）：** 角色的主色，给人画图、拆 Live2D 图层、核对颜色用（不写进出图提示词）。和 `refs` 一样是顶层的一个列表：不写 `look` 的是共用的（发色、挑染、瞳色、肤色、唇色、指甲），写了 `look` 的是那个造型的（衣服、配饰）。`name` 中文短名（「发色（主）」「挑染」「瞳色」「外套」）；`hex` 写成小写 `#rrggbb`；`from` 是从哪张参考图取的（写法和 `refs[].file` 一样，相对卡片文件夹）；`note` 可省。小应用里能改名、改色号、删、加；造型删了，那个造型的颜色变成共用的。
- **「让 AI 取色板」**（角色页「色板」的按钮，话里会列要看的图）：亲眼看每张图，取 6～10 个主色：发色主色、挑染、发尾，瞳色，肤色、唇色、指甲，这个造型衣服的主色和配饰。每个颜色取**中间调**：避开高光（发亮、发白的地方）和阴影（暗部、交界线），取这块颜色面积最大、最平的那一片；看不准的宁可少取，别猜。已有的色板只增改（同名的改色号，没有的加），不删用户自己加的。用 Edit 改 `character.json` 的 `palette`（没有就加在 `looks` 后面），写完列一张表给用户核对：名字、色号、从哪张图、共用还是哪个造型。

**造型（`looks`，只有角色有）：** 一个角色可以有几套衣服。`kind: "outfit"` 是一套衣服；`kind: "base"` 是素体（不穿衣服、头发贴头皮的底子），只用来看脸和身材比例，不会被配方当成「要画的造型」。
- **每个造型就是一个文件夹，文件在哪个文件夹就属于哪个造型。** 角色自己的图放在 `refs/`：顶层是共用，`refs/<looks[].folder>/` 是那个造型（比如 `refs/01-日常装/x.png`）。`refs[].look` 由小应用按所在文件夹自动填，要把图归到别的造型就把文件挪进那个文件夹（并改 `refs[].file`、`analyzedRefs` 和配方 `uploads[].file` 里的路径）；小应用每次读库都会理顺：用户在资源管理器里挪了文件，按文件名找到新位置并改所有引用；`refs/` 里新建的子文件夹自动变成新造型；新丢进去的图补进 `refs` 算新图。每个造型都有 `folder`（新建时默认就是造型名）。
- **命名规则**（页面上「整理文件名」按钮：先列清单、用户确认后才改，改完自动改所有引用）：造型文件夹 `NN-<造型英文名>`（素体 00，其余按顺序 01、02……）；图片 `<角色英文名>_<造型英文名或 shared>_<图类>[_NN].<扩展名>`，比如 `cirra_daily_fullbody-back_02.png`。英文名：`slug` → 常见造型名的翻译（日常装 daily、战斗装 combat、素体 base、探索 explore……）→ 名字本身是英文 → id。
- **图类**（`refs[].view`）只能用词表里的值：`portrait-front` 头像正面、`portrait-45`、`portrait-side`、`head-turnaround` 头部转面/三视图、`halfbody`、`fullbody-front`、`fullbody-45`、`fullbody-side`、`fullbody-back`、`body-turnaround`、`live2d-front` Live2D 立绘、`sheet` 设定表、`character-sheet` 拼好的设定表（小应用拼的，不当参考图用）、`expressions`、`closeup` 局部特写、`outfit-flats`、`scene`、`other`。不写时按文件名认（认不出的整理时只跟着文件夹挪、不改名）。用户让你「补图类」：逐张看图，只填 `view`，别的不动。新上传的图保留原文件名，不加编号。
- 关联文件夹（`refFolder`）同理：顶层的图是共用；关联文件夹的**子文件夹**按造型的 `linkFolder`（没写就和 `folder` 同名）对到造型，`linkFolder: ""` 表示不对应；`ignoreFolders` 里的子文件夹不用（比如别人的作品、归档）。子文件夹只看一层。
- 关联文件夹里子文件夹的图，路径写成 `@folder/<子文件夹>/<文件名>`（`analyzedRefs`、`refFolderNotes` 的键、`uploads[].file` 都这样写）。
- 用户关联整个角色文件夹时，小应用按子文件夹名自动建造型：名字去掉数字前缀，带「素体」的是 base，「外部」「归档」、9x 开头的进 `ignoreFolders`。新建的造型 `outfit`、`promptBlock` 是空的，要 Claude 看图来写。
- 旧卡片的 `outfit` 字段会被小应用挪进一个「默认造型」。不要再写顶层的 `outfit`。
- 关联文件夹里和 `refs/` 里**内容相同**的图只显示一次（以 `refs/` 里的为准；按文件大小和开头内容判断，改过名也认得出）。

## styles/<id>/style.json

```json
{
  "id": "painterly-splash",
  "name": "厚涂动态海报",
  "summary": "一句话",
  "refs": [{ "file": "refs/03-xxx.webp", "note": "女性半身，长发（适合长发女角色）" }],
  "aspects": [{ "name": "构图", "text": "……" }],
  "avoid": ["不要出现的东西"]
}
```

`aspects` 的栏目见 `style-analysis.md`。

**内置风格：** 代码的 `app/defaults/styles/<id>/style.json` 随 ArtLoom 一起装了几种常用画风（严格像素画、日系赛璐璐、水彩绘本、厚涂、扁平矢量、Q 版贴纸），只有文字、`refs` 是空的；数据文件夹的 `styles/` 里有同 id 的就用那份（和模型档案一样）。配方的 `style` 照常写 id。内置的只读：要改就先复制一份到数据文件夹（页面上「复制一份来改」，或者自己把 `style.json` 原样复制到 `styles/<同一个 id>/`、建空的 `refs/`），只改复制出来的那份。内置风格多一个 `prompt`：`{ zh, en, negative }`，现成的风格描述（`zh` 给即梦这类中文模型放进「风格」一段，`en`、`negative` 给 ComfyUI 的 SD 系）；用户自己的风格卡也可以写。没有参考图的风格出图只靠文字，写配方时风格只能靠 `prompt` 和 `aspects`，不要编参考图。

**像素画风格 `pixel`（可选）：** `{ "size": [64, 64], "colors": 16, "outline": "dark", "cutBg": true }`。`cutBg`（可选）：转像素时把纯色背景变透明，提示词里会要一种纯色、和角色拉开的中间色背景。`size` 是画布多少格（宽×高，8～512），`colors` 是全图最多几种颜色（2～64），`outline` 是描边：`dark`（1 格、比填色暗一档）、`black`、`none`。写了就是像素画风格：风格页显示「像素画」一块，带按它生成的提示词（读库时现算的 `_pixelPrompt`：`zh`、`en`、`negative`，不存进文件）；新建转换配方时选了这张风格卡，「转像素」那一步的颜色数、去不去背景按它填。用户在风格页「设成像素画」「改」里改，也可以直接写。

## recipes/<id>/recipe.json

```json
{
  "id": "silver-blue__painterly-splash__jimeng",
  "name": "银发蓝挑染 × 厚涂动态海报",
  "character": "silver-blue",
  "look": "daily",
  "style": "painterly-splash",
  "target": "即梦",
  "purpose": "16:9 桌面壁纸",
  "status": "试验中 | 已验证",
  "versions": [{
    "id": "v2",
    "date": "2026-11-22",
    "basedOn": "v1-A",
    "summary": "一句话说这一版的方向",
    "uploads": [{ "slot": "图1", "file": "characters/silver-blue/refs/01-halfbody.webp", "use": "角色：服装和整体" }],
    "settings": { "模型": "Seedream 5.5", "比例": "16:9", "参考强度": "60" },
    "intent": { "用途": "16:9 桌面壁纸", "角色": ["和图1图2是同一个人", "泪痣在左眼下方"], "构图": "……", "动作": "……",
                "画风": ["……"], "文字": "……", "不要": ["……"] },
    "prompt": "完整提示词（给 settings.模型 用的那份）",
    "renders": [{ "model": "Seedream 5.0 pro", "prompt": "给这个模型写的提示词", "settings": { "模型": "Seedream 5.0 pro", "比例": "16:9" },
                  "date": "2026-11-23", "note": "一句话：和主提示词比改了什么" }],
    "changes": [{ "problem": "上一版的问题", "fix": "这一版的改法" }],
    "extras": [{ "label": "可选段落的用法", "text": "可以复制的文字" },
               { "label": "动作B：双手托冰晶球。替换主提示词里「动作：」那一段", "text": "动作：……", "variant": true }]
  }],
  "runs": [{
    "id": "r3", "version": "v2", "date": "2026-11-22",
    "file": "outputs/v2/动作B/v2-2.webp", "score": 9, "aiScore": 8, "notes": "好：……（用户写的）
不好：……", "aiNotes": "好：……（AI 写的）
不好：……", "variant": "动作B", "model": "Seedream 5.0 pro"
  }],
  "lessons": [{ "text": "这个配方验证过的做法（不写分数）", "scope": "通用 | 多图参考 | Seedream 5.5", "verifiedOn": ["Seedream 5.5"],
                "evidence": { "compare": ["v7", "v8"], "runs": ["r72", "r88"] } }]
}
```

- **`target`（可选）：** 配方默认的出图工具（`即梦`、`ComfyUI`……），只当默认：「给别的模型写」「模型」下拉把这个工具的模型排前面，在线工具的「打开网站」按钮按它找。**不限制换模型**：出图条能换成任何勾了的模型，一个配方里用几个模型、几个工具都行；配方名也不带它。新建时写第一版默认模型的出图工具，也可以不写（第一版的模型看 `settings.模型`）。
- **`runs[].model`：** 这张图实际用的模型（名字）。和这一版 `settings.模型` 一样就不写。用户临时换了模型出图（配方页出图条的模型下拉），小应用自己写上；手放进来的图可以在出图卡片上选，也可以由 Claude 按用户说的写上。**平均分按模型 + LoRA 分组**（模型、挂的 LoRA 和强度一样才算一组，强度四舍五入到 0.05；`runs[].how`，旧图按 `comfy`、`model`、这一版设置推）：一版的平均分默认只算这一版设置的那组（设置的模型 + 方案挂的 LoRA），换了模型、LoRA 或强度出的图另算一组（出图记录里「另外 N 组」、模型筛选、版本对比的「按模型」）。所以试 LoRA、换强度不用另存一版，也不会拉低这一版的分；改提示词、步数、CFG 的还是不算平均分（`_off`）。
- **`runs[].how`（这张图怎么出的，小应用自动写）：** 配方页出图条出的图记 `{ "model": 档案 id（即梦没建档案的新模型写 jimeng:<模型名>）, "loras"?: [{ "file": 模型文件 id, "strength": 0.6 }]（实际挂的，0 不记）, "params"?: { 这一批改过的参数：steps、cfg、seed、negative、refWeight、refStart；即梦是 ratio、resolution } }`。以前的图没有 `how`，不补写：读的时候按 `comfy.scheme`、`comfy.loras`、`model`、这一版 `settings.模型` 推（`app/public/model-ref.js` 的 `runHowOf`），照常显示、照常算分。出图卡片上一行小字「NoobAI-XL 1.1 + 像素 LoRA 0.6」就是它，悬停看全的。Claude 手写出图记录时不写 `how`。
- **`runs[].from`、`op`、`box`（操作的结果，小应用自动写）：** 修手、修脸修好贴回的图记成原图的后续：`from` 是原图的 run id，`op` 是操作（`fix-hand`、`fix-face`），`box` 是贴回的范围 `[x0, y0, x1, y1]`（原图像素）。**局部重绘**（用户自己圈的范围）也记成后续：`op` 是 `inpaint`，`box` 是裁出来重画的范围（圈的范围外扩一圈、凑成常见比例），多一个 `region: { box: 圈的范围外框, shape: "rect"（只用了框）| "brush"（用过画笔）, prompt: 用户写的「这块改成什么」 }`；文件是 `<原名>-局部重绘.png`，只有圈里换了，圈外和原图一模一样。角色参考图上圈的存成同造型、同图类的新参考图（`refs/…/<原名>-局部重绘.png`），卡片里那条多 `from`（原图）、`op`、`box`、`region`。版本、变体跟原图一样，文件存在原图旁边（`<原名>-修手.png`）。**转像素**（2026-11-29 以前在出图上直接转的，现在只显示不新建，新的用转换配方）也记成后续：`op` 是 `pixel`，没有 `box`，多一个 `pixel: { size: [原尺寸宽, 高（格）], scale: 图里每格放大的倍数, colors: 颜色数, uncertain?: true（原图格子大小不一，转出来只供参考）, nogrid?: true（没找到格子，只并了颜色）, cell?: 8（用户选了「按 8 像素一格」：不找格子，直接按原图 8 像素一格缩小再并色）, bg?: { cells, color }（去掉了纯色背景，输出带透明）或 { skipped: "busy" }（要去，但四边不是纯色，没去） }`；文件是 `<原名>-转像素.png`，按整数倍最近邻放大过，除以 `scale` 就是一格一像素的原尺寸；转换用可选的 image-inspection skill 的 `look.py pixel --snap`（`app/pixel.py`）。小应用把它排在原图后面，放大看图能和原图前后对比；版本、模型的平均分不算它（平均分是看提示词好坏的），最高分、封面、待评分照常算；AI 打分会附上原图，按细则第 5 条看别的地方变没变。见 character-design skill 的 `references/operations.md`。
- **`runs[].gen`（出图参数，小应用自动写）：** 加图时，小应用从 PNG 里读 ComfyUI 写的 `prompt`（节点图）或 A1111 / Forge 写的 `parameters`，存成 `{ tool, checkpoint, seed, steps, cfg, sampler, scheduler, size, denoise, loras: [{name, weight}], ipadapter: [{weight, type}], images, positive, negative }`，读不到的字段不写。即梦等网页下载的图没有这些，没有 `gen`。`runs[].model` 没写时，按 `checkpoint` 对模型档案的 `aliases` 认出模型，认不出就写 checkpoint 文件名。改版、打分时用 `gen` 对照实际用的参数，不要猜。配方页「用 ComfyUI 出图」出的图还多记 `comfy: { scheme, workflow, checkpoint, loras: [{ file, name, strength }] }`，是这一批实际用的组成（出图框里临时改过 LoRA 强度的，记的是改过的）。
- **负向提示词：** 主提示词旁边的 `negative`、`renders[].negative`（本地模型用），小应用在提示词下面单独显示。
- **`lessons`：** 每条写 `scope`（这条经验管到哪）和 `verifiedOn`（在哪些模型上出图验证过）。**`text` 里不写分数**（分数会过时，10 分制以前写的就全错了），写 `evidence`：`compare` 是比的哪两边，每边是版本 id、`{ "version": "v8", "model": "Seedream 5.0 flash" }`（同一版换模型）、可加 `variant`（只看某个分支）、`配方id:v7`（别的配方）；`runs` 是几张能说明问题的出图 id。页面按 evidence 现场算两边张数、用户和 AI 的平均分、变化（只算提示词直接出的图；没写 `model` 算这一版设置的那组，写了 `model` 算这个模型照方案出的），并提醒「没写依据」「样本少（我评过的不到 4 张）」「文字里写死了分数」「找不到 v99 / r404」。旧经验没有 evidence 的照常显示，用户点「让 AI 补依据」时先列表给用户看，同意了再改。
  - `通用`：换什么模型都成立，如不留占位符、构图写比例。
  - `多图参考`：传参考图、用文字点名图几的模型（即梦这类）。
  - 写具体模型名：只在那个模型上成立，如参考强度的数值。

  换模型时，`verifiedOn` 里没有新模型的经验要重新测，测过就把新模型加进 `verifiedOn`。旧的纯字符串经验照样能显示。

## 转换配方：recipes/<id>/recipe.json 里 `kind: "convert"`

做法固定、每次换一张要转的图（转像素；以后还有换风格、修图、去背景、做贴纸）。和普通配方同一个文件夹、同一套版本、出图记录、打分、经验。

```json
{
  "id": "convert__pixel-cell8",
  "kind": "convert",
  "name": "转像素 · 8 像素一格",
  "style": "pixel-sprite",
  "status": "试验中",
  "sources": { "3fa9c2e1": { "file": "inputs/3fa9c2e1.png", "name": "v3-2.webp", "date": "2026-11-30", "from": { "recipe": "cirra__anime-cel__jimeng", "run": "r12" } } },
  "versions": [{ "id": "v2", "date": "2026-11-30", "basedOn": "v1", "summary": "颜色 16 → 12",
                 "steps": [{ "type": "pixel", "cell": 8, "colors": 12, "cutBg": true }], "changes": [{ "problem": "", "fix": "颜色 16 → 12" }] }],
  "runs": [{ "id": "r7", "version": "v2", "date": "2026-11-30", "source": "3fa9c2e1", "file": "outputs/v2/3fa9c2e1-1.png",
             "steps": [{ "type": "pixel", "pixel": { "size": [110, 148], "scale": 7, "colors": 12, "cell": 8, "bg": { "cells": 9120, "color": "#3c9a4e" } } }],
             "score": 8, "notes": "" }],
  "lessons": []
}
```

- **没有** `character`、`look`、`target`；`name` 是用户起的（不拼「角色 × 风格」，改角色名时不跟着改）。id 是 `convert__<英文名或名字>`。`style` 可选：新建时像素步骤的初值从它的 `pixel` 来。
- **版本没有** `prompt`、`uploads`、`intent`、`renders`、`extras`，做法在 `steps` 里，按顺序跑，上一步的输出是下一步的输入。步骤类型（代码 `app/convert.mjs` 的 `STEP_TYPES`）：
  - `ai` AI 改图（只能是第一步，最多一步）：`{ "type": "ai", "model": "jimeng" 或模型档案 id, "jimengModel"?: "seedream_5.5", "resolution"?: "2K", "prompt": "…", "negative"?: "…", "denoise"?: 0.5, "loras"?: { "<模型文件 id>": 0.4 }, "refs": "style" | ["数据文件夹里的路径"] | [] }`。`loras` 只给本地模型：改出图方案里 LoRA 的强度（0 = 这一步不挂，方案里没有的会加上），只写和方案不一样的。
    - `model: "jimeng"`：即梦多图参考，原图是**图1**，`refs` 的参考图接在后面（`"style"` = 风格卡的参考图，默认）；提示词照即梦的写法点名「图1」「图2」。花积分：小应用先报价，用户同意了才出。
    - 本地模型：模型档案要写 `img2img: { "workflow": "<图生图工作流>" }`（默认的 `noobai-xl-1.1`、`noobai-xl-1.1-pixel-lora` 都写了通用的 `sdxl-i2i`，像素 LoRA 由方案的 `comfy.loras` 接进去）。只用原图和提示词（风格参考图要 IP-Adapter，还没做，`refs` 对它不起作用）；`denoise` 是改多少（0.05～1，默认 0.55；0.3～0.5 保留轮廓、只改画风，0.6 以上会改形），提示词照档案的 `promptStyle` 写（NoobAI 写英文标签）。
  - `pixel` 转像素（本机，不花钱）：`colors` 2～64（默认 16）；`cell` 不写 = 自动找格子（AI 画的「像素风」图），写了 = 按原图几像素一格直接缩（NoobAI 这类 SDXL 出的图写 8）；`cutBg: true` 去掉纯色背景。
  - 下面四步也是本机、不花钱（`app/imgops.py`，要 Python + Pillow + NumPy，不要 look.py），能放在任何位置、按需要排顺序：
    - `cut-bg` 去背景：`tol` 色差 5～120（默认 30）。从四边起，和边上颜色接近、连成一片的变透明；四边大多不像背景色（场景图）就不去，结果记 `skipped: "busy"`。`edge` 收边几圈 0～4（不写 = 0，小应用新加的这一步写 2）：去掉人物边上背景色混出来的那圈颜色。`holes` 去被围住的背景，面积至少几像素才去（不写 = 0 = 不去，小应用新加的这一步也不写）：两腿、胳膊中间和背景同色的块也去掉；人物身上有和背景接近的颜色（白底白衣、白发，深色底配深色描边）时别写，会把那块衣服、头发一起去掉。
    - `trim` 裁边：`margin` 裁完四周留几像素（默认 0）；`tol` 图没有透明时认空白的色差（默认 10）。
    - `pad` 补边：`px` 每边加几像素、`ratio` 补成的比例（`"1:1"`，图放中间），至少写一个；`color` `"#rrggbb"`，不写 = 透明。
    - `resize` 缩放：`long` 长边几像素或 `scale` 倍数（只写一个）；`nearest: true` 最近邻（像素画，格子不糊）。
    - 这几步在 `runs[].steps` 里记 `image`：`{ size: [宽, 高], … }`（去背景还记 `removed` 去掉几个像素、`color` 背景色）。
- **做法变了就是新的一版**：已经转过图的版本不改，另写一版（`basedOn`、`summary`、`changes`）；还没转过图的可以直接改。小应用的「改做法」也按这个规矩。
- `sources`：原图登记，键是内容的 sha1 前 8 位，文件复制在 `inputs/`；同一张图放第二次还是那个键，所以同一张原图能拿新旧版本比。`from` 只是来历（`{ recipe, run }` 或 `{ path }`，拖进来的不写）。小应用写，不要改。
- `runs[].source` 是原图的键；`runs[].steps` 是这次每一步的结果（`pixel` 那一步的 `pixel` 和下面「转像素」后续的写法一样；`ai` 那一步记 `model`、`file`（中间图）、即梦的 `jimeng` 或 ComfyUI 的 `workflow`）。结果在 `outputs/<版本>/<原图键>-N.png`，AI 那一步的中间图在 `outputs/<版本>/_steps/<原图键>-N-ai.png`（`_` 开头的子文件夹不是动作，读库不记成出图）。手放进 `outputs/<版本>/` 的图也会记成出图，只是没有 `source`。
  - `runs[].refs`：这次另换的参考图（只在换了时写），小应用标「换了参考图」，平均分照算。
  - `runs[].reused: { "run": "r3" }`：AI 那一步没重出，沿用 r3 的中间图（新版本只改了本机步骤时，不花钱）。
  - `runs[].failed: { "step": 1, "error": "…" }`：AI 那一步出好了、第 `step` 步（从 0 数）的本机步骤出错；`file` 先指着中间图，用户点「重试」只重跑本机步骤，好了就去掉 `failed`。
  - 改版时比 AI 那一步要看中间图（`steps[0].file`）：分清是 AI 改得不好，还是转像素转坏了。
- 平均分每条都算（评的就是做法，不像普通配方那样不算后续）。
- **版本对比**（小应用的「和 vN 对比」）：做法逐项比，下面「同一张原图」把两版都转过的原图并排放（各取最新一张），平均分只算这几对。改版、写 `lessons` 的 `evidence` 时也照这个比：同一批原图在两版上的结果，别拿不同的原图比。
- **批量重转**：用户在小应用里选几张原图用某一版再转一遍（本机步骤直接跑、ComfyUI 排队、即梦先合计报价确认了才出），结果和一张张转的一样记进 `runs`。
- **AI 盲评**（「让 AI 打分」）：话里每张给「原图 →（AI 中间图 →）结果」和这一版的做法；细则（`app/public/score-rules.js` 的 `ConvertRules`）：① 原图保住没有（最重要；人物结构崩了总分最多 5；像素画本来会简化的不算丢）② 转得对不对（AI 改图要的画风到没到、不该改的有没有改）③ 像素规格（有转像素才看：格子整齐、颜色数、描边、去背景干不干净；格子乱总分最多 6）。中间图只用来分清坏在哪一步。照样不打开 `recipe.json`，只写 `ai-scores.json`；一次最多 5 张（每张要附 2～3 张图）。
- 出图命令也能转：`node tools/draw.mjs --convert <id> --input <图>`（见 quick-draw skill），结果照样记进这个转换配方。

## models/<id>.json（模型档案：默认的在 app/defaults/models/，数据文件夹的 models/ 同名的优先）

一个模型一个文件，按官方文档整理。`tool` 写出图工具的名字（`app/defaults/tools/` 里的 `name` 或 `aliases`，如 `即梦`、`ComfyUI`、`Midjourney`），ArtLoom 按工具分成本地模型、在线模型两大类；工具清单里没有的，在数据文件夹的 `tools/<id>.json` 加一份（`{ name, kind: "online" | "local", aliases, cost, site, draw: null, note }`），或在档案里直接写 `kind`。配方页拿它检查这一版：提示词超字数、参考图超张数、分辨率没有这一档、模型即将下线；页面上也会显示「模型档案」。`settings.模型` 按 `name`、`aliases` 或文件名对上档案。

```json
{ "name": "Seedream 5.5", "aliases": ["即梦 5.5", "doubao-seedream-5-5-261028"], "tool": "即梦", "family": "多图参考",
  "apiId": "doubao-seedream-5-5-261028", "status": "推荐 | 示例 | 可选 | 试验性 | 即将下线（冒号后面可以写一句适合做什么；自带的本地出图方案写「示例」）", "maxRefs": 10, "resolutions": ["1K", "1.5K", "2K"],
  "promptLimit": 300, "refSyntax": "怎么指代参考图", "params": ["能调的设置"], "promptTips": ["官方的写法建议"],
  "strengths": ["擅长"], "limits": ["限制"], "source": ["官方文档 URL"], "checked": "2026-11-23" }
```

- 写新配方、改版前，先读 `settings.模型` 对应的档案：提示词控制在 `promptLimit` 以内（字数不算空白），参考图不超过 `maxRefs`，分辨率从 `resolutions` 里选。
- 档案里只写官方文档能查到的，并写上 `source` 和 `checked`。自己出图验证出来的经验写进配方的 `lessons`，不写进档案。
- **`operations`（能做哪些操作）：** `{ "fix-hand": {}, "fix-face": { "workflow": "qwen-image-2.1-edit" }, "turnaround": {}, "base-body": {}, "expression": {} }`。键是操作（`app/operations.mjs` 里的），空对象 = 手动在网页上做，写了 `workflow` = 小应用用 ComfyUI 跑那套工作流。配方页只列选中模型支持的操作；加新模型只写这一栏。见 character-design skill 的 `references/operations.md`。
- **出图条（配方页提示词下面那一行）：** 模型（设置里勾了的，本地 / 在线分组）、本地模型的 LoRA（方案里的能改强度、去掉，「＋」挂装好的、和底模同一系的）、张数、在线模型的比例和分辨率、「改参数」，都只管这一批，不改配方和方案。模型跟着提示词走：这一版给它写过（主提示词或 `renders`）就用那份；没写过、但和某一份同一种写法（英文标签 / 中文多图参考）的直接用那份；都没有就显示「没提示词 · 让 AI 写」（照 `intent` 写一份 `renders`）。所以给本地模型写 `renders` 时 `model` 用档案的名字（或 id），出图条才认得出。
- **用 ComfyUI 出图：** 档案里写了 `comfy: { workflow }` 的模型，在出图条上选它，点「出图」。小应用用这一版的 `uploads`（按顺序接到工作流的参考图）和那份提示词（主提示词或 `renders` 里的）出图，出好的图存进 `outputs/<版本>/comfy-<日期>-<seed>.png`，并记成出图记录（`model`、`gen` 都写好）。工作流是 `app/defaults/workflows`（数据文件夹 `workflows/` 同名优先）里导入的 ComfyUI 节点图，出图时按方案接上底模和 LoRA（`app/comfy.mjs` 的 `buildGraph`）；出图记录多记 `comfy: { scheme, workflow, checkpoint, loras: [{ file, name, strength }] }`。Qwen-Image-2.1 Turbo 用 `<image1>`…… 指代参考图，`renders[].settings` 里的 `尺寸`（如「1344×768」）和 `参考图分辨率`（默认 1024）会被读出来用。档案里写了 `comfy.home`（ComfyUI 便携版的文件夹）时，ComfyUI 没开会被自动在后台启动；设置里能释放显存、关闭。Claude 不能自己点这个按钮，写好提示词后告诉用户去点。
- **本地模型档案**（Qwen-Image-2.1 这类多图参考的本地模型 `family` 写 `多图参考`，SDXL 这类靠 IP-Adapter、LoRA 的写 `本地工作流`；如 `qwen-image-2.1-turbo.json`、`noobai-xl-1.1.json`）多几个字段：`promptStyle`（提示词怎么写）、`defaults`（起步参数）、`vram`。还没选定底模时是模板：`template: true`、`status: "模板：还没装"`、`note` 写明是通用经验不是官方文档。选定底模后，把底模文件名加进 `aliases`（加图时靠它认出模型），按那个底模的说明改 `promptStyle` 和 `defaults`，去掉 `template`。
- **本地模型分两层**：
  - **模型文件** `model-files/<id>.json`（默认的在 `app/defaults/model-files`，数据文件夹同名优先；用户自己训的 LoRA 只放数据文件夹）：`{ "name", "short": "拼组成时的短名", "type": "checkpoint | diffusion | text-encoder | vae | lora | ipadapter | clip-vision | upscale", "arch": "sdxl | qwen-image | …", "file": "ComfyUI 下拉框里的文件名", "folder"?, "bytes", "sha256", "source": [], "license", "trigger": ["LoRA 的触发词"], "strength": 建议强度, "trainedOn", "modelOnly"?, "character"?: "角色 LoRA 对应的角色 id", "note", "checked" }`。
  - **出图方案** 就是 `models/<id>.json`（id、`name`、`aliases` 不改，配方和出图记录靠它们认）：`"comfy": { "workflow": "sdxl-t2i", "checkpoint": "<模型文件 id>", "loras": [{ "file": "<模型文件 id>", "strength": 0.75, "clip"?: 0.75 }] }`、`"img2img": { "workflow": "sdxl-i2i" }`。LoRA 出图时自动接进通用工作流，**加一个 LoRA 组合不复制工作流**，只加一个方案；`basedOn: "<方案 id>"` 沿用那个方案没写的栏（提示词写法、默认参数……，只一层；`strengths`、`limits`、`status` 不沿用）。某个操作不想带 LoRA：`operations.<操作>.loras: false`。
  - LoRA 的 `arch` 要和底模一样（SDXL 的 LoRA 挂不到 Qwen-Image 上）；没登记的文件不能挂。
  - 旧格式档案（还写着 `files` 文字，数据文件夹里用户自己的）照样能用，「检查本机」照旧从文字里找文件名；不要替用户改写。
- 用户换了新模型而 `app/defaults/models`、数据文件夹的 `models/` 里都没有：查官方文档补一份，查不到的字段不写。

- `uploads[].file` 相对数据文件夹；`runs[].file` 相对配方文件夹。
- **意图和提示词分两层：** `intent` 是这一版想要的画面，不分模型；`prompt` + `settings` + `extras` 是给 `settings.模型` 写的那份（主模型）；`renders` 是同一个 intent 给别的模型写的提示词。
  - `intent` 栏目按顺序：`用途`、`角色`、`构图`、`动作`、`画风`、`文字`、`不要`。每栏一句话（字符串）或几条短句（数组），只写想要的画面，不写模型术语和写法技巧（「图1」「图2」可以写，那是上传顺序，各模型一样）。小应用在配方页「这一版想要什么」里显示。
  - 和角色卡冲突时以角色卡为准。intent 写的是本意，提示词写错了（比如泪痣写成右眼）就在下一版的提示词里改，不改 intent 迁就提示词。
  - 改版顺序：先改 intent（这版想要的画面变了什么），再按模型档案重写提示词；`changes` 照旧一条问题对应一条改法。只是提示词写法不好、画面目标没变的，只改提示词。
  - `renders`：照 intent 和那个模型的档案写，不是翻译主提示词；参考图和 `uploads` 一样（一版的参考图是定死的）。`lessons` 里 `scope` 是「通用」的照用，是别的具体模型的不照搬。替换段（`extras` 的变体）只属于主提示词。
  - 出图记录的 `runs[].model` 写了 renders 里的模型，就是用那份提示词出的；AI 打分时对照那份。配方页切到某个模型的标签时，拖进来的出图自动记成那个模型。
  - 小应用：没有 intent 的版本有「让 AI 从提示词里提炼」按钮；有 intent 的，在提示词上方「给别的模型写」列出能用的（设置里勾了的）、不是即将下线、还没写过的模型（配方 `target` 那个工具的排前面）。旧版本可以没有 intent。
- 配方的 `look` 是用角色的哪个造型（没写时小应用填第一个服装造型）。提示词里的角色部分 = 角色 `promptBlock` + 这个造型的 `promptBlock`（或 `outfit`）。**一个配方只画一套衣服。** 换造型 = 新建配方（id 是原 id 加 `__<造型英文名>`，名字后面小应用会写上造型），照原配方最高分那一版写第一版，原配方不动；换动作、换构图写成同一版的分支。旧配方里几版画了不同衣服的，用户在配方页点「按造型拆开」（看每版上传的角色参考图在哪个造型文件夹里），版本、出图、文件、收藏一起挪进新配方，经验两边各留一份。
- **每一版的 `uploads` 是定死的**：出图记录按版本打分，换了图就说不清分数是哪组图出的。小应用里用户点「换一张」：这一版还没有出图记录就直接改（`changes` 里记一条「手动换图」）；有出图记录就另存成新的一版（`basedOn` 上一版，提示词不变，`summary`「换了图N的参考图」）。加图、减图会让「图N」的编号变，提示词要跟着改，这种只由 Claude 做。
- 配方的 `name` 固定写「角色名 × 风格名」。小应用显示时按卡片现拼；用户在小应用里给角色或风格改名时，所有配方的 `name` 会一起改。改名只改 `name`，`id` 和文件夹名不变。
- 参考图有两个来源：`refs`（上传的，存在卡片的 `refs/` 里）和 `refFolder`（关联的文件夹，只看这一层的图片，不复制）。关联文件夹里的图，路径写成 `<characters|styles>/<id>/@folder/<文件名>`，可以放进 `uploads[].file`；要亲眼看这张图，去读 `refFolder` 下的同名文件。风格卡也可以有 `refFolder`。
- `analyzedRefs`：Claude 已经分析过、写进卡片的参考图（写法和 `refs[].file` 一样，相对卡片文件夹；关联文件夹里的写 `@folder/<文件名>`），角色卡和风格卡都有。小应用把不在里面的图标「新」，提醒用户让 Claude 分析。没有这个字段的旧卡片，`refs` 里的图都算分析过。用户在小应用里点「不用分析」，也会写进这里。
- 小应用会改卡片的 `palette`（页面上改名、改色号、删、加）、`looks`（新建、改名、改类型、对应文件夹、删除；配方在用的不让删）、`ignoreFolders`、`refs[].look`、配方的 `versions`（只在用户手动换图时）、`name`、`alias`/`summary`、`analyzedRefs`、`refs`（上传、改说明、删除；删的图移到 `refs/_deleted/`，配方还在用的不让删）、`refFolder`、`refFolderNotes`。改卡片前先重新读文件。
- `score` 是用户自己打的分，`aiScore` 是 Claude 打的分，都是 0～10 的整数（很早的旧记录是 0～5、步长 0.5，已经乘 2 换算过）；用户没打写 `null`，Claude 没打就不写 `aiScore`。小应用分开显示两个分（打过 AI 分的图上有「AI x 分」小标），挑最高分、选默认封面时用户的分优先，没有才看 `aiScore`。
- **挑图 `pick`（小应用写，Claude 不写）：** 用户在一批出好的图里点「最好」「不要」：`runs[].pick` 是 `"best"`、`"ok"`（同一批没点的，第一次点时一起记上）或 `"drop"`，没挑过就没有这个字段。「不要」的图不删，只是折起来。算分时一张图的「用户的分」= `score`，没打星就按挑的折算：最好 8、一般 6、不要 3；再没有才看 `aiScore`。改下一版时 `pick` 和 `score` 一样当用户的判断看：最好的是要保住的，不要的是要改掉的。哪几张算一批：本地出图看 `comfy.batch`，即梦一次记进来的看 `runs[].batch`。
- **默认出法 `versions[].draw`（小应用写，Claude 不写）：** `{ "model": 档案 id, "loras": [{ "file": 模型文件 id, "strength" }], "params"?: { "count", "ratio", "resolution" }, "from"?: 出图 id }`。这一版还没有时，用户挑出第一张「最好」就自动记成那张的模型 + LoRA（`from` 是那张）；以后在配方页出图组的「⋯」里「设成这一版的默认」改。有它时这一版「主要那组」平均分、出图条预选、出图提议不写的模型 / LoRA / 张数 / 比例都照它，没有才照 `settings.模型` + 方案挂的 LoRA。转换配方没有这个字段。写新版本时不抄 `draw`（新提示词要重新挑）。
- **评价分两份：** `notes` 是用户自己写的，`aiNotes` 是 Claude 写的，都分两行写：`好：……` 和 `不好：……`（小应用分成「好」「不好」两栏显示和编辑，存回去还是这个格式）。没写这两个开头的旧内容，小应用整段放在「不好」那栏。出图卡片上不放评价框：鼠标移到图上显示两份评价，点开大图在右边编辑。改版时两份都要看，用户的 `notes` 优先。
- **封面 `cover`（小应用的列表页缩略图，用户在页面里点「设为封面」）：** 角色卡、风格卡写参考图路径（和 `refs[].file` 一样写法，关联文件夹里的写 `@folder/...`），没写就用第一张；配方写出图记录的 `id`（如 `"r12"`），没写就用最高分那张。删了那张图或记录时，小应用会退回默认。
- **一版里的几个动作（变体）：** `extras` 里替换主提示词一段、出另一种画面的（比如几个动作），写 `"variant": true`；没写的，名字以「动作、姿势、构图、视角、镜头、机位、表情」开头，或者是「短名字 + 大写字母 + ：」（如「视角C：」「场景B（雪地）」）也算；**新写变体时直接写上 `"variant": true`**，`"variant": false` 可以排除。补充说明（「可选：加道具」「写实度还不够时」）不算。变体的名字是 `label` 里第一个「：」或括号前的部分（如「动作B」）。出图记录的 `runs[].variant` 写这个名字，用的是主提示词就不写。小应用按版本、再按变体给出图分组，每组能直接拖图进来，也能单独让 Claude 打分。
- **出图按文件夹放：** 用主提示词出的图放 `outputs/<版本>/`，某个动作出的放 `outputs/<版本>/<动作>/`，**所在文件夹决定 `version` 和 `variant`**。小应用每次读库都会理顺：给每版、每个动作建好文件夹；文件夹里新放进来的图（用户从网页下载后直接放进去，不改名）记成新出图（不打分，和已有出图内容一样的跳过）；用户手动挪了文件，`version`/`variant` 跟着文件夹改；旧放法（`outputs/` 顶层）挪进对应文件夹；图被删了、又没打分没写问题的记录删掉。在页面里改「用的哪个动作」也会挪文件。Claude 要改某条出图属于哪个动作，就把文件挪过去再改 `file`，或者只改 `variant` 让小应用挪——别让两边对不上。
- **Claude 打分（盲评）：** 小应用里点「让 AI 打分」会请 Claude 给某版（或某个变体）`aiScore` 还没打的出图打分（都打过了就是「重新打分」，全部重打）；在单张出图上点右键「让 AI 给这张打分」只打这一张。**不打开 `recipe.json`**：用户的 `score`、`notes` 在里面，看了会往用户的分上靠（评审时算过两者相关只有 0.61、AI 从没给过 10 分）。要对照的提示词（按版本、分支、模型分组）、画面要求、细则和图都写在话里；角色卡的当前造型、风格卡照样读。亲眼看图，打分后只用 Write 新建 `recipes/<配方>/ai-scores.json`：`{"runs": [{"id": "r12", "aiScore": 7, "aiNotes": "好：……
不好：……"}]}`，每张一条，结构问题写在「不好：」最前面。这句说完后小应用把它并进对应出图的 `aiScore`、`aiNotes`（压成 0～10 的整数，找不到的 id 跳过并提示），然后删掉文件；能撤销。Claude 那边有钩子拦读 `recipe.json`、关了 Grep；Codex 只是在话里请它别看。设定图（三视图、素体、表情差分、Live2D 立绘）话里会多一套细则：几个视图之间对不对得上、不对称特征有没有画反。
  - **细则：** 每只看得见的手都要在回复里逐根列出手指再写总数（只在心里数会把六指数成五指）。先看人体结构（手指数、指节方向、手指粘连、手和手腕怎么接；五官位置、两眼方向；四肢比例和关节；身体和衣服道具的穿插）。手或脸明显崩了（多指、少指、手指融成一团、手长反、五官错位）总分最多 5，小瑕疵最多 8；被画面边缘切掉、被挡住或画风简化的不算崩也不算瑕疵（只看画出来的部分对不对），看不清就写「手看不清」、不扣分。封顶以内再按角色还原、画风、提示词三项整体给分：都好 9～10，一项明显偏 7～8，两项以上偏 5～6，都不像 4 以下。
  - **手、脸放大图：** 打分时小应用用检测模型从原图裁出手（每张最多 2 只）和脸（1 张），长边 384，标成「图N·手1」「图N·脸1」跟在缩略图后面；有放大图就以放大图为准。手看两遍：缩到 640 按模型门槛一遍，再缩到 1024、门槛 0.2 补漏，补上的标「检测不太确定」（常是冰链、冰棱，不是手就忽略）。检测仍会漏手，图里看得见的手没有放大图也要数。
- **收藏：** `favorites.json`，`{ "files": [{ "path": "数据文件夹里的相对路径", "at": "时间", "auto": true }] }`。用户在图上点 ♡ 收藏；设成桌面背景、放进壁纸文件夹、设为封面时小应用自动收藏（`auto`）。小应用挪图、改名时会跟着改 `path`；Claude 挪了收藏的图，也要改这里。
- 小应用把最后一个版本当默认版本，最高分出图所在的版本标 ★。
- 小应用会改 `runs`（新增、打分、问题、用的哪个变体、删除），改 `runs` 前先重新读文件。

## 出图提议：.chat/draw-plan.json（「问 AI」面板里用）

AI 不能自己出图，只能写提议；用户在对话里的卡片上点「出图」才出。后台每句话之前把能选的写进 `.chat/draw-options.json`（只读：`models` 是设置里勾上的出图模型，带 `kind` 本地 / 在线、`fit` 能不能跑、`secsPerImage`、`caps.count` 张数范围、`loraChoices`；`recipes` 是当前页面相关的配方，带最近几版、每版的默认模型和分支）。AI 说完后，后台读 `draw-plan.json`、校验、删掉，卡片跟在这句回复后面。

```json
{ "plans": [
  { "kind": "recipe", "recipe": "<配方 id>", "version": "v3", "variant": "<分支 id，可不写>",
    "model": "<模型 id 或名字，可不写>", "count": 4, "ratio": "3:4", "resolution": "2k",
    "loras": { "<LoRA id>": 0.8 }, "why": "v3 平均分最高，本机 4 张约 1 分钟" },
  { "kind": "draft", "prompt": "……", "refs": ["characters/<id>/refs/front.png"], "model": "…", "count": 2, "why": "…" }
] }
```

- 只有一个提议时可以不套 `plans`，直接写那一个对象。最多 3 个，多的不要。
- `version` 不写 = 最新一版；`model` 不写 = 这一版的默认模型（连同方案挂的 LoRA）；`loras` 写了就整个换掉默认的。
- 校验：配方、版本不存在，模型没在设置里勾上，这一版没写这个模型的提示词，参考图太多或找不到，都会挡着不能出（卡片上一行原因 +「让 AI 改」）；张数超了按上限出，比例、分辨率不支持换成能用的，分支、LoRA 不认识的去掉，这些自动纠正的卡片上不提示。
- **积分上限、报价不能写**（`maxCredits`、`credits`、`resume`、`quote`）：写了也不算数，在线模型一律卡片上先报价、用户点了才出。
