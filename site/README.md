# 网站（GitHub Pages）

`https://redcarpg.github.io/artloom-style-recipes/`：介绍页 + 能浏览的演示版 ArtLoom。由 `tools/build-site.mjs` 生成，不手工维护第二份前端。

| 文件 | 管什么 |
| --- | --- |
| `site/index.html` | 介绍页（站点首页）。`{{shot:名字}}` 是截图位置 |
| `site/demo-data/` | 演示数据（只有 JSON）：在 `examples/data/` 上面再加的角色、风格、配方、出图记录、收藏，都是编的。内置风格（`app/defaults/styles`）构建时也拷进来、补两张占位参考图。目标是演示版里每个能放图的地方都有图（`tests/site.test.mjs` 查：每个角色、造型、风格、配方的每一版、每个模型都有图） |
| `site/demo-images.json` | 真图的网址（默认是空的，全用占位图） |
| `tools/build-site.mjs` | 生成网站，默认到 `tmp/site/` |
| `tools/serve-site.mjs` | 本机像 GitHub Pages 一样放在子路径下看 |
| `tools/placeholder-png.mjs` | 占位图：纯色块 + 文字 |
| `.github/workflows/pages.yml` | 推到 `main` 时发布到 `gh-pages` 分支根目录（不动 `pr-preview/`） |
| `.github/workflows/pr-preview.yml` | 每个 PR 发布到 `pr-preview/pr-<编号>/`，PR 关掉自动删 |

## 本机看

```
node tools/build-site.mjs
node tools/serve-site.mjs
```

打开 `http://127.0.0.1:4570/artloom-style-recipes/`。

## 演示版怎么工作

- 构建时在演示版的 `<html>` 上加 `data-demo`。`app/public/core.js` 看到它就进演示模式；本机正常运行时没有这个标记，什么都不变。
- 构建时用演示数据在随机端口起一个真的 ArtLoom 后台，把读的接口（`/api/library`、工作流）存成 `app/demo/api/*.json`，列在 `app/demo/api/index.json`。
- 演示模式下 `api()` 和页面里直接 `fetch('/api/…')` 的地方都不请求后台：读的读这些 JSON；开 ComfyUI、出图任务这类状态接口给「没开」；写的、出图、ComfyUI、即梦、Civitai、问 AI 统一提示「演示版不能用，下载到本机运行」。
- 地址都是相对的（`demo/api/…`、`demo/data/…`），放在任何子路径下都能用。
- 最上面一条黄色的「演示版」说明条贴顶不滚走（介绍页也有一条）；它的高度写进 `--demo-h`，顶栏和各页贴顶的栏往下让（`style.css` 的「演示版」一节）。

## 换成真图

现在所有图都是构建时生成的占位图。**不要用风格参考图和用它们出的图**（是别人的作品）。真图放公开的展示图仓库（README 用的那个），这里只写网址，代码仓库里不放图片：

1. 把图传到公开仓库，拿到 `https://raw.githubusercontent.com/…` 网址。传之前看一遍图里有没有本机路径、聊天记录、别人的作品。
2. 写进 `site/demo-images.json`：
   - `images`：演示数据里的图片路径（相对数据文件夹）→ 网址。路径就是占位图的位置，比如 `recipes/momo__watercolor-storybook__jimeng/outputs/v2/v2-2.png`、`characters/Momo/refs/momo_portrait-front.png`。全部路径和占位图尺寸：`node tools/build-site.mjs --list-images`。
   - `screenshots`：介绍页的截图位置（`recipe`、`character`、`models`）→ 网址。
3. 想让演示数据和真图对得上（角色、风格换成真图里的那个），改 `site/demo-data/` 里对应的 JSON。

构建时下载 `images` 里的图放进网站；没写的照旧用占位图。`tests/site.test.mjs` 会查 `images` 里写的路径演示数据真用到了。
