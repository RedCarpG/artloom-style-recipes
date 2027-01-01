// ArtLoom 前端：无框架，按地址栏 # 后面的路径切页面。
// 这里只剩入口：全局点击、按地址画页面（render）、切回窗口重读、启动。别的按页面和功能分在几个普通脚本里（不是模块），
// 共用全局变量和函数，index.html 按顺序加载：
//   model-ref.js 模型的名字、旧写法（jimeng:xxx 等）→ 模型档案 id（后台 app/model-caps.mjs 读同一个文件）
//   core.js 公共（LIB、view、modal、esc、api、toast、load、askConfirm；GitHub Pages 演示版的 DEMO 模式也在这里）· images.js 放大看图、壁纸、收藏、右键菜单、角标
//   notify.js 出图完成提醒（notifyDone：页面不在前台时改标题、弹系统通知，弹不了就在页面里放提醒卡）
//   settings.js 设置 · topbar.js 顶栏（出图工具菜单、积分、更新提示）· nav-history.js 顶栏的后退、前进，回到上一页时滚回原处
//   cinema.js「放映」样式的共用件：可见的选项、比例方框、侧面板、图标、取图的主色、详情页顶上的大图（样式在 cinema.css）
//   lists.js 列表页、收藏页
//   drafts.js「作品」页：出图命令出的图按来源分组，收进配方
//   create.js「创作」页（首页）：写要做什么、选用什么做，直接生成、先报价，或建一个在网站完成的任务；下面是待处理的
//   create-compare.js 创作页的「对比模型…」：同一份描述交给几个模型，合计报价、确认后并排出
//   draft-tasks.js「作品」页的导入、待在网站完成的任务、筛选
//   vrm-view.js VRM 角色的预览（卡通材质的阴影、描边；用到时才加载 vendor/three-vrm.min.js）
//   model3d.js 3D 模型：作品页的格子和可旋转的预览（用到时才加载 vendor/model-viewer.min.js）、创作页选哪一面、从作品和角色里挑图
//   clay3d.js 换一种画法看 3D 模型：素模、剪影、线框、打光（预览、3D 对比共用）
//   compare3d.js 两个 3D 模型的对比窗口（并排、叠放、找不同）· compare3d-scene.js 它的镜头和画面 · compare3d-marks.js 画线、上色、辅助线 · surface-shift.js 上色的算法（在后台线程里跑）· model-looks.js 照节点名认部件
//   character.js 角色页、风格页 · draw-bar.js 出图条（选模型、LoRA、比例、张数、改参数，设定图和局部重绘共用）
//   sheets.js 修图、设定图「生成…」、导出训练集 · palette.js 角色页的色板、拼设定表
//   recipe-diff.js 版本对比 · recipe-draw.js 配方页出图（即梦框、ComfyUI 框、进度条）· recipe.js 配方页
//   comfy-tab.js「ComfyUI」页（嵌本机 ComfyUI 的网页，从顶栏「模型与服务」进）
//   web-tabs.js ComfyUI 页上面一排「网页」标签：自己加的外部网页（Civitai……）嵌在沙箱里，嵌不进来的开 Edge 窗口
//   convert.js 转换配方（kind: "convert"）的配方页、新建、图片右键「送去转换…」 · cut-at.js 转换结果上点掉背景 · models.js 模型页
//   model-files.js 模型页的「模型文件」、方案页的「组成」、提示词缺 LoRA 触发词的提醒
//   model-fit.js 模型页的「适合这台电脑」（按显卡、显存、内存推荐模型和量化）、Civitai 页也用的 fitChip
//   local-setup.js 模型页最上面的「在本机出图」：装 ComfyUI、下模型，一个按钮做完
//   comfy-plugins.js 模型页的「ComfyUI 插件」、工作流「检查本机」缺节点旁的「安装」（只装模型档案、工作流里写明的插件）
//   civitai.js「Civitai」页（从模型页进）：搜底模、LoRA、工作流，下载装进 ComfyUI
//   chat-draw.js「问 AI」里的出图提议卡片（AI 写提议，用户点「出图」才出；chat.js 画消息时带上；排在 app.js 前，只放函数）
//   external-edit.js 用外部软件打开出图、回到窗口时收回改过的图、用外部软件打开 3D 模型、设置里的「图片软件」「3D 查看软件」
//   side-by-side.js 并排对比：作品多选后的「对比」、一批作品的「对比这一批」；几张同步放大（配方页的并排对比也用）
//   finder.js 快速查找：顶栏的「查找」和 Ctrl+K，找配方、角色、作品、模型、在线服务、页面和设置（新页面、新设置要在 FIND_PLACES 里加一行）
//   tool-jobs.js 创作页的「其他工具」：别的项目、AI 直接跑出图命令的任务，进度和成品（后台 app/tool-jobs.mjs）
//   draw-card.js 左下角「出图中」小卡：出图时去了别的页面，显示在出什么、进度，点了跳回发起的地方（GET /api/jobs）
// 加载时就要跑的语句只能用到排在前面的文件里的东西；函数里互相调用不受顺序限制。
'use strict';

// ---------- 全局点击 ----------
document.addEventListener('click', e => {
  const t = e.target.closest('[data-copy],[data-copyimg],[data-reveal],[data-open3d],[data-zoom]');
  if (!t) return;
  // 这两个在页面和对话框里都一样
  if (t.dataset.reveal) return void reveal(t.dataset.reveal);
  if (t.dataset.open3d) return void openModel3d(t.dataset.open3d); // external-edit.js
  // 对话框里别的按钮各自绑了事件；只有对话框里的图（[data-zoom]，大图本身除外）在这里管：大图叠在对话框上面开（images.js 的 viewerLayer）
  if (modal.contains(t) || viewerLayer.contains(t)) {
    if (t.dataset.zoom && !t.closest('.viewer')) { e.preventDefault(); const z = zoomItem(t); showImage(z.src, z.caption, z.ctx, zoomList(t)); }
    return;
  }
  if (t.dataset.copy != null) copyText(t.dataset.copy);
  else if (t.dataset.copyimg) copyImage(t.dataset.copyimg);
  else if (t.dataset.zoom) { const z = zoomItem(t); showImage(z.src, z.caption, z.ctx, zoomList(t)); }
});

// 重画同一页时，把展开、收起的折叠块（<details>）照原样留着：保存、打分、切回窗口后不会全部收回去。
// 按「第几个同名的折叠块」认，名字里的数字不算（「改了什么（3 处）」变成 4 处也认得出）
let keptFor = '', keptOpen = new Map();
const detailsKeys = () => { const seen = {}; return [...view.querySelectorAll('details')].map(d => {
  const name = (d.querySelector(':scope > summary')?.textContent || '').replace(/\d+/g, '#').trim();
  seen[name] = (seen[name] || 0) + 1;
  return [d, `${name}#${seen[name]}`];
}); };
let libError = ''; // 第一次读资料失败的原因
function render() {
  // 资料（LIB）还没读完：先说一句，读完了 load().then 会再画（刚打开页面就点了别的页、或直接打开角色页地址时）
  if (!LIB) { view.innerHTML = libError ? `<p>无法读取 ArtLoom：${esc(libError)}</p>` : '<p class="muted">读取中…</p>'; return; }
  // 同一页重画（新建造型、存了评分……）：整页和右栏的滚动位置都留住，不跳回最上面
  const same = keptFor === location.hash;
  const y = scrollY, colY = view.querySelector('.col-text')?.scrollTop || 0;
  if (same) for (const [d, k] of detailsKeys()) keptOpen.set(k, d.open);
  else keptOpen = new Map();
  // 地址里的百分号编码解不开（比如 #/recipe/%E0%A4%A）：显示一句话，不让页面卡在上一页
  try { renderPage(); } catch (e) { if (!(e instanceof URIError)) throw e; view.innerHTML = emptyHtml('globe', '找不到这个页面', '地址不正确。', '<a class="btn primary" href="#/">回首页</a>'); }
  keptFor = location.hash;
  for (const [d, k] of detailsKeys()) if (keptOpen.has(k)) d.open = keptOpen.get(k);
  if (same) {
    const col = view.querySelector('.col-text');
    if (col) col.scrollTop = colY;
    scrollTo(0, y);
  }
}
function renderPage() {
  document.onpaste = null;
  leaveComfy();
  const [, kind, id, sub, a, b] = (location.hash.slice(1) || '/').split('/').map(decodeURIComponent);
  // 从别的软件、通知打开的：#/recipe/<配方>/<版本> 切到那一版，#/drafts/<文件> 打开那件作品；读完就从地址里去掉
  const plain = to => history.replaceState(history.state, '', to);
  if (kind === 'recipe' && sub && sub !== 'diff') { ui.version[id] = sub; plain(`#/recipe/${encodeURIComponent(id)}`); }
  if (kind === 'drafts' && id) { plain('#/drafts'); return pageDrafts().then(() => draftItemOf(id).it ? draftInfo(id) : toast('找不到这件作品，可能已删除或移动')); }
  if (kind === 'recipe' && sub === 'diff') pageVersionDiff(id, a, b);
  else if (kind === 'recipe') pageRecipe(id);
  else if (kind === 'character') pageCharacter(id);
  else if (kind === 'style') pageStyle(id);
  else if (kind === 'characters' || kind === 'styles') pageList(kind);
  else if (kind === 'favorites') pageFavorites();
  else if (kind === 'drafts') pageDrafts();
  else if (kind === 'models') pageModels();
  else if (kind === 'model') pageModel(id);
  else if (kind === 'civitai') pageCivitai();
  else if (kind === 'comfy') pageComfy();
  else if (kind === 'web') pageWeb(id);
  else if (kind === 'recipes' || (DEMO && !kind)) pageHome(); // 演示版不能出图，首页先给看配方
  else pageCreate();
}

// 切页：新打开的页面从最上面开始；后退、前进回到的页面滚回离开时的位置（nav-history.js 记在那一条历史里）
window.addEventListener('hashchange', () => { ui.picked = []; render(); window.scrollTo(0, savedScroll()); });
// 回到窗口时重新读一次，Claude 改了配方也能马上看到。没变就什么都不做（不重画、图也不重新出现一遍）；
// 变了才重画，并留在原来滚到的地方。正在页面上打字时先不重画，免得打了一半的字没了，下次回到窗口再看
window.addEventListener('focus', async () => {
  if (modal.open) return;
  let t;
  try { t = await libraryText(); } catch { return; }
  if (t === libText || modal.open) return;
  const a = document.activeElement;
  if (a && view.contains(a) && (a.matches('input:not([type=checkbox], [type=radio], [type=button], [type=range]), textarea') || a.isContentEditable)) return;
  const y = scrollY;
  useLibrary(t);
  render();
  scrollTo(0, y);
});

view.innerHTML = '<p class="muted">读取中…</p>';
load().then(() => { render(); paintToolsStrip(); if (toolsMenu.matches(':popover-open')) fillToolsMenu(); })
  .catch(e => { libError = e.message; render(); });
