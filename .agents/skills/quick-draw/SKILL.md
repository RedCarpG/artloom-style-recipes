---
name: quick-draw
description: 用 ArtLoom 出图：随手要一张图、临时图、给别的工具或项目配图，或者用自己的角色出一张试试；按转换配方把一张图转成像素画这类（--convert）。调 tools/draw.mjs，即梦（花积分）或本机 ComfyUI（Qwen-Image 等，不花积分）；先报价、用户同意再出，记进出图记录。不用于正式配方的改版、打分。
---

# 出图（tools/draw.mjs）

ArtLoom 的出图入口，别的项目、工具也调它。不用开 ArtLoom 小应用：出好的图存进数据文件夹的**草稿** `drafts/<来源>/<日期>/`（旁边同名 `.json` 记着提示词、模型、参考图），每一单（报价、出好、出错）记进 `drafts/log.jsonl`。草稿不进 git；用户在 ArtLoom 的「草稿」页按来源看，满意的收进配方才保存进 git。

```
node <ArtLoom>\tools\draw.mjs "提示词" --model <模型> --ratio <比例> [--ref 图片 ...] [--count 1] [--from 谁要的] [--out 文件夹] [--name 名字] [--quote] [--json]
```

- **`--model` 和 `--ratio` 必须写，没有默认值。** `--list` 列出能用的模型；`--help` 看全部选项。
- `--from` 写是哪个项目或工具要的（不写就用当前目录名）：草稿按它分文件夹（`drafts/<来源>/`，名字里不能做文件夹名的字符换成 `_`），出图记录里也按它查。同一个项目每次写同一个名字。
- `--out` 把图另外复制到调用方要的位置；`--ref` 的相对路径按当前目录算。
- `--json` 时最后一行是 JSON：`{"ok":true,"files":[...],"kept":[...]}`（`files` 是给调用方的，`kept` 是草稿里那份的完整路径）。
- `--credits` 看即梦还剩多少积分；`--history [--last 20] [--from 名字]` 看出图记录。
- 以前的版本把图存在项目的 `tmp/quick/<日期>/`：`--migrate-quick` 按来源搬进草稿（先复制、确认好了再删原图，可以反复跑）；ArtLoom「草稿」页也有「搬进草稿」。

## 按转换配方转一张图（`--convert`）

别的项目（比如游戏要像素小人）要把一张现成的图转成固定的样子，用 ArtLoom 里的**转换配方**（做法固定、每次换一张图，比如「转像素」「AI 改成像素风再转像素」）：

```
node <ArtLoom>\tools\draw.mjs --convert <转换配方 id> --input <图> [--out 文件夹] [--from 谁要的] [--version v2] [--ref 风格图 ...] [--reuse] [--json]
```

- 转换配方的 id 在 ArtLoom 首页「转换」那一块（文件夹名，`convert__` 开头）。不知道用哪个就问用户。
- 结果**记进那个转换配方**（数据文件夹里，用户在 ArtLoom 里能看、能打分），`--out` 另复制一份给调用方；不进草稿。原图也复制进配方，同一张图不存两份。
- 只有本机步骤（转像素）的直接出，几秒，不花钱。
- 有「AI 改图」那一步的：**即梦照上面的规矩先报价**（不写 `--max-credits` 退出码 10，把报价告诉用户，同意了照续跑命令 `--resume <id> --max-credits <N>` 出）；本机 ComfyUI 图生图直接出（不花钱，占显卡）。
- `--ref` 是这次另换的风格参考图（即梦才接；不写就用做法里的，一般是风格卡的参考图）。`--reuse` 沿用以前同一张原图、同样 AI 做法出过的图，只重跑本机步骤（不花钱）。
- `--json` 的结果：`{"ok":true,"run":{...},"files":["结果图的完整路径"],"recipe":"<id>"}`；`run.failed` 有值表示 AI 那一步出好了、后面的转像素没成功（中间图留着，让用户在 ArtLoom 里点「重试」，不用再花钱）。
- `--override '<json>'` 只这一次换 AI 那一步的模型、LoRA、参数（`{"model":"<档案 id>"|"jimeng","jimengModel":…,"resolution":…,"denoise":…,"negative":…,"seed":…,"loras":{"<模型文件 id>":强度}}`），做法不变；结果记 `run.how`，按模型 + LoRA 单算一组平均分。用户没要求别加；不能和 `--reuse` 一起用。
- 转换配方的做法（提示词、强度、几色）不在这里改：让用户在 ArtLoom 里「改做法」，或者照 `recipes` skill 改。

## 先和用户确认三件事

出图前问清楚（用户已经说了的不用再问）：

1. **用哪个模型**：`--list` 分两类列——在线模型（现在接了即梦 `jimeng`，质量高、多图参考好，花积分）和本地模型（本机 ComfyUI，如 `qwen-image-2.1-turbo`，不花钱；没开会自动启动，占显存）。列在「没接出图命令」里的在线工具（如 Midjourney）这个命令出不了，让用户在它的网站出。
2. **尺寸**：比例（`--ratio`），即梦还有分辨率（`--resolution 1.5K/2K/3K`，默认 2K）；几张（`--count`）。
3. **花多少**：先加 `--quote` 报价，把报价原样告诉用户，同意了再出。

提示词里指代参考图：即梦写「图1」「图2」，Qwen-Image 写 `<image1>`、`<image2>`，按 `--ref` 的顺序。

**LoRA 强度（本地出图方案）：** 方案挂的 LoRA 和强度在模型档案的 `comfy.loras`（`--list` 每行括号里写着组成，比如「NoobAI-XL 1.1 + 像素 LoRA 0.6」）。这一次想换强度：`--lora <模型文件 id>=<强度>`，可以写好几个（`--lora pixel-art-xl-1.5=0.4 --lora cirra-v1=0.8`），`0` = 这次不挂，方案里没有的会加上（要先在 ArtLoom「模型文件」里登记过、和底模架构一样）。范围 -2～2，常用 0.5～1。只管这一次、方案不改，实际用的强度记进出图记录（`--history` 里 `comfy.loras`）。即梦不能用。比较强度时固定 `--seed`，只改 `--lora`。转换配方的做法里也能写（AI 改图那一步的 `loras: { "<模型文件 id>": 强度 }`，在 ArtLoom「改做法」里改）。

## 即梦的积分

- 不写 `--max-credits` 就**只报价**：建好节点、停在扣分前，退出码 10，输出里有「要多少积分、账户剩多少」和续跑命令（`--resume <id> --max-credits <N>`）。`--quote` 一样，只是退出码 0。
- 用户同意后照续跑命令出，不重新提交，也不要自己调高上限。
- 用户事先给了上限（「最多花 20 积分」）可以直接写 `--max-credits 20` 出；超了照样停下报价。
- 参考价：Seedream 5.5 一张 1.5K 约 4 积分、2K 约 6 积分，以报价为准。
- 报价要等一会儿（几十秒，参考图多更久）：要先把参考图传上去、建好节点，即梦才算得出价。同一张参考图 7 天内再报价、再出不重传（记在 `tmp/quick/jimeng-uploads.json`）；`--history` 里每单都有用了几秒。

## 用自己的角色

- 角色卡（数据文件夹的）`characters/<角色>/character.json`：`promptBlock` 是脸、发等共用特征，`looks[].promptBlock` 是各套衣服，`refs[].note` 说明每张图看什么，`pitfalls` 是常画错的地方。
- 参考图挑一张看脸的加一张当前造型的全身或半身。

## 出完

- **亲眼看图**（读图片文件），对照提示词和角色卡说哪里对、哪里不对，再把路径给用户。
- 图只进草稿，别自己往配方、角色卡里写（`--convert` 例外：结果记进那个转换配方）。告诉用户在 ArtLoom 的「草稿」页能看到（按 `--from` 的来源分组）；想留下的，在那里点「收进配方」选配方和版本（复制进那一版的出图记录，草稿留着），设定图在角色页「存进」。
- 草稿不进 git，删了、不收也不影响别的；「草稿」页能删（挪进 `_deleted`，能撤销）、给来源改显示名、把几个来源合并。
- 用了 ComfyUI 的话提醒用户它还开着、占显存，不用了在 ArtLoom「模型」页「释放显存」或「关闭 ComfyUI」。

## 出错

| 报错 | 怎么办 |
|---|---|
| 没找到即梦 CLI / 没登录 | 让用户双击 ArtLoom 的 `安装作图环境.cmd` |
| `local_state_io_failed` | 环境变量 `DREAMINA_CANVAS_STATE_DIR` 没指到 ArtLoom 的 `tmp\jimeng-state`，同上 |
| 这台电脑没选「X」 | 让用户在 ArtLoom 设置 →「出图模型」里勾上（马上生效；或运行 `tools\setup.ps1 -ChooseModels`），别替用户改 `models` |
| 找不到 ComfyUI | `tools\setup.ps1 -ComfyHome <便携版文件夹>` |
| 提交后超时 | 不重新提交；按输出里的 `operation wait` 命令接着等 |
| 上传参考图超时 | 超过 2 MB 的参考图出图命令会先用 Python（Pillow）压成同尺寸 JPG 再传（存在 `tmp/quick/ref-cache`）；没装 Pillow 就照原图传，还超时就自己先压小 |

正式的配方和改版用 `recipes`，造型、三视图用 `character-design`。
