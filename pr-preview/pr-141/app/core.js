// ArtLoom 前端 · 公共：全局状态（LIB、view、modal、ui、FAV）、esc、api、toast、读 ArtLoom（load）、配方名和参考图的小工具、确认框和小表单（askConfirm、askForm）、拖放区（bindDrop）
// 从 app.js 拆出来的普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

let LIB = null;
const view = document.getElementById('view');
const modal = document.getElementById('modal');
const ui = { version: {}, filter: {}, branch: {}, only: {}, model: {}, render: {}, picked: [], want: {} };
// 页面上显示着进度的出图任务：任务 id（GET /api/jobs 里的，draw:… / comfy:… / batch:…）→ 显示在哪一页（#/…）。
// 页面开始看一个任务的进度时记一笔；左下角「出图中」小卡（draw-card.js）在那一页不重复显示，点小卡也跳回这一页
const drawShown = new Map();
const drawCardTrack = (id, hash = location.hash) => { if (id) drawShown.set(id, hash); };
// 当前配方页看的是哪个模型的提示词（不是这一版主模型时，拖进来的出图记成这个模型）
let curRenderModel = ''; // 每个配方当前看的版本、出图筛选（这一版 'this' / 全部 'all'、分支、收藏/打分）、对比选中的两张

// ---------- 页面看不看得见 ----------
// document.hidden 只管标签页切走、窗口最小化。ArtLoom 嵌在别的软件的窗口里（iframe）、那边切到别的页时它仍是 false，
// 定时器也照走，所以再看整个页面还在不在窗口的可见范围里（不显示、移到外面都算不在；只盖住、设成透明的认不出，照常查询）。
// 看不见时不用的定时查询停下，用 onPageSight 登记的函数在变化时调：f(true) 是回来了，马上查一次。等出图结果的查询不停，完成提醒靠它
let pageOffView = false;
const pageUnseen = () => document.hidden || pageOffView;
const pageSightFns = [];
const onPageSight = f => pageSightFns.push(f);
const pageSightTell = () => pageSightFns.forEach(f => f(!pageUnseen()));
document.addEventListener('visibilitychange', pageSightTell);
if (window.IntersectionObserver) {
  // 看一块固定铺满窗口的空元素，不看 <html>：<html> 要是写了 height: 100%，滚过一屏它就出了窗口，会误判成看不见
  const eye = document.createElement('div');
  eye.id = 'page-eye'; eye.setAttribute('aria-hidden', 'true');
  eye.style.cssText = 'position:fixed;inset:0;z-index:-1;visibility:hidden;pointer-events:none';
  document.documentElement.append(eye);
  new IntersectionObserver(l => {
    const off = !l.at(-1).isIntersecting;
    if (off !== pageOffView) { pageOffView = off; pageSightTell(); }
  }).observe(eye);
}

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- 演示版（GitHub Pages 上的静态网站，tools/build-site.mjs 生成）----------
// 构建时在 <html> 上写 data-demo；本机正常运行时没有这个标记，下面这些都不起作用。
// 演示版没有后台：读的接口改读构建时存好的 JSON（demo/api/…），写的、出图、问 AI 的一律提示下载到本机。
// 地址都用相对的（demo/…），放在子路径下（/仓库名/app/、/仓库名/pr-preview/pr-N/app/）也能用。
const DEMO = document.documentElement.hasAttribute('data-demo');
const DEMO_MSG = '演示版不能用，下载到本机运行';
// 没存 JSON、但页面一打开就会问的状态接口：直接给「什么都没开」的回答，免得到处报错
const DEMO_STUBS = {
  '/api/comfy/status': { status: null, url: '', home: '', starting: false, busy: false, queue: null, local: false },
  '/api/comfy/home': { home: '', setting: '' },
  '/api/local-setup': null, // 演示版不装东西
  '/api/comfy/resource': { reserveGB: 0, freeMinutes: 10, stopMinutes: 60, gpuCheck: true, gpu: null },
  '/api/comfy/jobs': [], '/api/civitai/jobs': [], '/api/jobs': { jobs: [] },
  '/api/busy': { draw: 0, comfy: 0, batch: 0, download: 0, plugin: 0, running: 0 },
  // ComfyUI 插件：演示版没有本机 ComfyUI，按钮都是灰的（点了写操作也只会报「演示版不能用」）
  '/api/comfy/plugins': { home: '', reason: DEMO_MSG, git: '', plugins: [], bad: [], jobs: [] }, '/api/comfy/plugins/jobs': [],
  '/api/site-windows': { open: [] },
  '/api/web-pages': { pages: [] }, // 「网页」标签的列表是每台电脑自己加的
  '/api/drafts': { groups: [], sources: {}, tasks: [], oldQuick: 0 }, // 草稿是每台电脑自己的，演示版没有
  '/api/credits': { tools: [] }, '/api/spend': { months: [] },
  '/api/ai/status': {},
  // 设置的「出图模型」：演示版没有这台电脑的设置，给一份示例（勾选会报「演示版不能用」）
  '/api/draw/choices': { chosen: null, kinds: { local: { name: '本地模型', hint: '使用本机显卡出图，免费' }, online: { name: '在线模型', hint: '在网站或接口上出图，花积分或订阅' } },
    choices: [{ id: 'qwen-image-2.1-turbo', name: 'Qwen-Image-2.1 Turbo', kind: 'local', engine: 'comfyui', chosen: true, status: { state: 'bad', text: '未找到 ComfyUI', why: '演示版没有本机 ComfyUI' } },
      { id: 'jimeng', name: '即梦', kind: 'online', engine: 'jimeng', chosen: true }] },
  '/api/chat': { messages: [], ready: false, hint: DEMO_MSG, models: [], busy: false },
};
// 演示版的一次请求 → { status, json }。GET 先看上面的现成回答，再看构建时存了哪些（demo/api/index.json 列着），
// 存了就读 demo/api/<路径>.json，都没有就说演示版不能用（不去请求不存在的文件，控制台不报 404）
let demoSaved = null;
async function demoRequest(method, url) {
  const p = decodeSafe(String(url).split('?')[0]);
  if (method !== 'GET' && method !== 'HEAD') return { status: 403, json: { error: DEMO_MSG } };
  if (Object.hasOwn(DEMO_STUBS, p)) return { status: 200, json: DEMO_STUBS[p] };
  demoSaved ||= demoFetch('demo/api/index.json').then(r => r.json()).then(a => new Set(a)).catch(() => new Set());
  if ((await demoSaved).has(p)) {
    const rel = p.replace(/^\/api\//, '').split('/').map(encodeURIComponent).join('/');
    const r = await demoFetch(`demo/api/${rel}.json`).catch(() => null);
    if (r?.ok) return { status: 200, json: await r.json() };
  }
  return { status: 404, json: { error: DEMO_MSG } };
}
const demoFetch = window.fetch.bind(window);
if (DEMO) {
  // 页面里还有几处直接 fetch('/api/…')（问 AI 的流式回答、导出训练集、等重启）：统一接到这里，不发到后台
  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input?.url || '';
    if (!url.startsWith('/api/')) return demoFetch(input, init);
    const { status, json } = await demoRequest(String(init.method || 'GET').toUpperCase(), url);
    return new Response(JSON.stringify(json), { status, headers: { 'Content-Type': 'application/json' } });
  };
  // 最上面一条醒目的说明：这是演示版、去哪下载（介绍页在上一层）。贴在顶上不随页面滚走；
  // 它有多高写进 --demo-h，顶栏和别的贴顶的栏往下让这么多（style.css 的「演示版」一节）
  document.querySelector('header.top')?.insertAdjacentHTML('beforebegin', `<div class="demo-bar" role="note"><b class="demo-badge">演示版</b>
    <span class="demo-text">只能看，不能保存、出图、问 AI<span class="demo-more">；数据和图都是示例</span>。</span>
    <span class="demo-links"><a href="../#install">下载到本机运行</a><a class="demo-more" href="https://github.com/RedCarpG/artloom-style-recipes" target="_blank" rel="noopener">GitHub</a></span></div>`);
  const bar = document.querySelector('.demo-bar');
  const fitBar = () => document.documentElement.style.setProperty('--demo-h', (bar?.offsetHeight || 0) + 'px');
  fitBar();
  if (bar && window.ResizeObserver) new ResizeObserver(fitBar).observe(bar);
}

const dataUrl = rel => (DEMO ? 'demo/data/' : '/data/') + rel.split('/').map(encodeURIComponent).join('/');
// 格子里显示的小图（服务器做的，短边 480，几十 KB）；点开放大、复制、设壁纸、角标的尺寸都还是按原图
const thumbOf = src => src && src.startsWith('/data/') ? '/thumb/' + src.slice(6) : src && src.startsWith('/draft-ref/') ? '/draft-thumb/' + src.slice(11) : src;
const thumbUrl = rel => thumbOf(dataUrl(rel));
// 格子里的图：滚到附近才下载，解码不卡页面
const LAZY = 'loading="lazy" decoding="async"';
const byId = (list, id) => list.find(x => x.id === id);
// 模型档案（app/defaults/models + 数据文件夹的 models/）：按 id、名字或别名找，大小写和空格不计较；
// jimeng:xxx、「即梦 · …（花积分）」这些旧写法也认（model-ref.js 的 resolveModelRef，后台用的也是它）
const normName = t => String(t || '').toLowerCase().replace(/\s+/g, '');
// 模型档案的 status：推荐 / 示例（自带的出图方案）/ 可选 / 试验性 / 即将下线，冒号后面可以写一句适合做什么；没写算推荐。旧档案的「在用」也算推荐
const isRecommended = s => /^(推荐|示例|在用)/.test(String(s || '推荐'));
const modelProfile = name => { const id = name && LIB ? resolveModelRef(name, LIB.models || []) : ''; return id ? byId(LIB.models || [], id) || null : null; };
// 一张出图实际用的模型：记录里写了就用它，没写就跟这一版设置里的「模型」
const runModel = (r, x) => x.model || byId(r.versions || [], x.version)?.settings?.['模型'] || '';
// 提示词字数：不算空白（官方的 300 字上限是按中文字数说的）
const promptLen = t => [...String(t || '').replace(/\s/g, '')].length;

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.remove('has-act'); t.classList.add('show');
  clearTimeout(toast.timer); toast.timer = setTimeout(() => t.classList.remove('show'), 2200);
}
// 带「撤销」的提示：删了东西不先问，提示条上留 8 秒撤销按钮
function toastUndo(msg, token) {
  if (!token) return toast(msg);
  toastAct(msg, '撤销', async () => {
    try { await api('POST', '/api/undo', { token }); await load(); render(); toast('已撤销'); } catch (e) { toast(e.message); }
  });
}
// 带一个按钮的提示（撤销、「设成这一版的默认」这类）：留 8 秒
function toastAct(msg, label, fn) {
  const t = document.getElementById('toast');
  t.innerHTML = `${esc(msg)} <button type="button" class="toast-act">${esc(label)}</button>`;
  t.classList.add('show', 'has-act');
  t.querySelector('button').onclick = () => { t.classList.remove('show'); fn(); };
  clearTimeout(toast.timer); toast.timer = setTimeout(() => t.classList.remove('show'), 8000);
}

async function api(method, url, body) {
  if (DEMO) {
    const { status, json } = await demoRequest(method, url);
    if (status === 200) return json;
    if (method !== 'GET') toast(DEMO_MSG); // 写的、出图的：就算调用的地方没接住错，也要让人看到这句
    throw new Error(json.error || DEMO_MSG);
  }
  const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  // 本机出图前发现显卡正被别的程序占着（后台 comfy-jobs.mjs 的 checkGpuFree）：问一句，继续就带 gpuOk 再发一次
  if (r.status === 409 && j.gpuBusy) {
    if (await askConfirm('显卡正被其他程序占用', `${j.gpuBusy}。\n继续出图会变慢，也可能使该程序卡顿。`, { ok: '继续出图' })) return api(method, url, { ...body, gpuOk: true });
    throw new Error('已取消出图');
  }
  if (!r.ok) throw new Error(j.error || '出错');
  return j;
}

let FAV = new Set(); // 收藏的图：data 里的相对路径
let libText = ''; // 上次读到的 ArtLoom 原文，切回窗口时比一下变没变
async function libraryText() {
  const r = await fetch(DEMO ? 'demo/api/library.json' : '/api/library');
  const t = await r.text();
  if (!r.ok) { let err = ''; try { err = JSON.parse(t).error; } catch { /* 不是 JSON */ } throw new Error(err || '出错'); }
  return t;
}
function useLibrary(t) { libText = t; LIB = JSON.parse(t); cleanScores(LIB); FAV = new Set((LIB.favorites || []).map(f => f.path)); }
// 出图的 score、aiScore 是 AI 直接写进 recipe.json 的，服务器读的时候不校验：读进来先统一成数字。
// 页面上很多地方直接把分数拼进 HTML（没过 esc），这里不收口的话，写进去一段 HTML 就会被执行
const toScore = v => { const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN; return Number.isFinite(n) ? n : null; };
// 挑图 run.pick 也一样：只认 best、ok、drop，别的当没挑
function cleanScores(lib) {
  for (const r of lib.recipes || []) for (const x of r.runs || []) {
    for (const k of ['score', 'aiScore']) if (k in x) x[k] = toScore(x[k]);
    if ('pick' in x && !(x.pick in PICK_SCORE)) delete x.pick;
  }
}
// 地址里的百分号编码解不开时，原样用，不让页面卡在上一页
const decodeSafe = s => { try { return decodeURIComponent(s); } catch { return s; } };
async function load() { useLibrary(await libraryText()); }

// ---------- 小工具 ----------
// 挑图（pick-grid.js）折算成分：最好 8、一般 6、不要 3（挑出来的是「这一批里最好的」，不等于满分；要更准就打具体的分）
const PICK_SCORE = Object.freeze(Object.assign(Object.create(null), { best: 8, ok: 6, drop: 3 }));
const PICK_WORD = { best: '最好', ok: '一般', drop: '不要' };
// 我的分：打了分看分，没打看挑的；runScore 再没有就用 AI 打的
const myScore = x => x.score ?? PICK_SCORE[x.pick] ?? null;
const runScore = x => myScore(x) ?? x.aiScore ?? null;
// 一批：本地出图记在 run.comfy.batch，即梦那次记进来的记在 run.batch（和后台 recipes.mjs 的 runBatch 一样）
const runBatch = x => x?.comfy?.batch || x?.batch || '';
// 平均分只算提示词直接出的图：修手、修脸这些后续（runs[].from）不算，免得把这一版、这个模型抬高。最高分、封面、待评分照常算
const rawRuns = rs => rs.filter(x => !x.from);
// 算平均分的：再去掉参数和这一版对不上的（出图框里临时改过提示词、步数、LoRA 强度……，或拖进来的图读出的提示词不一样；
// 后台算好放在 run._off，见 comfy-overrides.mjs 的 runMismatch）。seed 不算
const scoredRuns = rs => rawRuns(rs).filter(x => !x._off?.length);
// 「参数改过的 N 张不算平均分」：悬停说哪几张改了哪些
const offList = rs => rawRuns(rs).filter(x => x._off?.length); // 改过参数、不算平均分的
const offNote = rs => { const off = offList(rs);
  return off.length ? `<span class="off-note" title="${esc(off.map(x => `${x.id}：${x._off.map(o => o.field).join('、')}`).join('\n'))}">参数改过的 ${off.length} 张不算平均分</span>` : ''; };
function bestRun(r) {
  const b = (r.runs || []).filter(x => runScore(x) != null).sort((a, b) => runScore(b) - runScore(a))[0];
  return b ? { ...b, score: runScore(b) } : null;
}
// 列表页封面：用户选的那张；没选（或那张删了）就用最高分的，再没有就用最新的
function recipeCover(r) {
  const b = (r.runs || []).find(x => x.id === r.cover) || bestRun(r) || (r.runs || []).at(-1);
  return b ? dataUrl(`${r._dir}/${b.file}`) : '';
}
function charOf(r) { return byId(LIB.characters, r.character); }
function styleOf(r) { return byId(LIB.styles, r.style); }
// 配方名 = 角色名 × 风格名；同一对角色×风格有好几个配方（不同出图工具）时，后面加上工具名
// 这个配方的版本画了几套衣服（按每一版上传的角色参考图在哪个造型文件夹里认；和后台 lora.mjs 的 lookOfVersion 一样）
function splitLooks(r, c) {
  const found = new Set();
  for (const v of r.versions || []) {
    if (v.look) { found.add(v.look); continue; }
    const pre = `${c._dir}/`, here = new Set();
    for (const u of v.uploads || []) {
      const f = String(u.file || '');
      const m = f.startsWith(pre) && (/^refs\/([^/]+)\/[^/]+$/.exec(f.slice(pre.length)) || /^@folder\/([^/]+)\/[^/]+$/.exec(f.slice(pre.length)));
      const l = m && (c.looks || []).find(x => x.kind !== 'base' && (x.folder === m[1] || (x.linkFolder ?? x.folder) === m[1]));
      if (l) here.add(l.id);
    }
    if (here.size === 1) found.add([...here][0]);
  }
  return found.size;
}
// 同一对角色×风格按造型拆成了几个配方时，后面加造型名。不带出图工具（模型在出图条上随时换，r.target 只当默认）：
// 造型也一样的，有用途写用途，没有就按 id 排第几个写（2）（3）
function recipeName(r) {
  if (r.kind === 'convert') return r.name || r.id; // 转换配方：用户起的名字
  const base = `${charOf(r)?.name ?? r.character} × ${styleOf(r)?.name ?? r.style}`;
  const twins = LIB.recipes.filter(x => x.character === r.character && x.style === r.style);
  if (twins.length < 2) return base;
  const looks = new Set(twins.map(x => x.look || ''));
  const c = charOf(r);
  const name = looks.size > 1 && r.look ? `${base}（${c ? lookName(c, r.look) : r.look}）` : base;
  const same = twins.filter(x => (x.look || '') === (r.look || '')).sort((a, b) => a.id.localeCompare(b.id));
  if (same.length < 2) return name;
  if (r.purpose && same.filter(x => x.purpose === r.purpose).length === 1) return `${name} · ${r.purpose}`;
  const i = same.indexOf(r);
  return i > 0 ? `${name}（${i + 1}）` : name;
}
// Claude 还没分析过的参考图。没有 analyzedRefs 的旧卡片：上传的图都算分析过
function newRefs(x) {
  const done = x.analyzedRefs ?? (x.refs || []).map(f => f.file);
  return allRefs(x).filter(f => !done.includes(f.file));
}
function analyzeAsk(kind, x) {
  return `用 ArtLoom，按新参考图更新${kind === 'characters' ? '角色' : '风格'}「${x.name}」（${x._dir}）`;
}
// 卡片上的全部参考图：先是上传的，再是关联文件夹里的
// 角色参考图的「图类」下拉（上传时、写说明时都用）：整理文件名按它起名，导出训练集按它写标注
const viewSelect = cur => `<label>图类（整理文件名时用）<select name="view"><option value="">自动：按文件名认</option>${
  (LIB.views || []).map(([id, zh]) => `<option value="${id}" ${cur === id ? 'selected' : ''}>${esc(zh)}（${id}）</option>`).join('')}</select></label>`;
function allRefs(x) {
  return [...(x.refs || []).map(f => ({ ...f, folder: false })), ...(x._folderRefs || []).map(f => ({ ...f, folder: true }))];
}

// 我的评分写成字：打了分写分，没打写挑的
const myScoreText = x => x.score != null ? `${x.score} 分` : x.pick in PICK_SCORE ? PICK_WORD[x.pick] : '未挑选';

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('已复制');
  } catch { toast('复制失败，请手动选择文字复制'); }
}

// 剪贴板只收 png，所以先画到 canvas 转一次
async function copyImage(url) {
  try {
    const img = new Image(); img.src = url; await img.decode();
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    const blob = await new Promise(res => c.toBlob(res, 'image/png'));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    toast('图片已复制，可以直接粘贴到即梦');
  } catch (e) { toast('复制图片失败：' + e.message); }
}

// 另存一份到自己选的位置；浏览器不支持选位置时按普通下载走
async function saveImage(url) {
  const name = decodeURIComponent(new URL(url, location.href).pathname.split('/').pop());
  try {
    if (typeof showSaveFilePicker === 'function') {
      const to = await showSaveFilePicker({ suggestedName: name });
      const res = await fetch(url);
      if (!res.ok) throw new Error('无法读取图片');
      const w = await to.createWritable(); await w.write(await res.blob()); await w.close();
      return toast('已保存');
    }
    const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  } catch (e) { if (e.name !== 'AbortError') toast('保存失败：' + e.message); }
}
async function reveal(rel) {
  try { await api('POST', '/api/reveal', { path: rel }); toast('已在文件夹中显示'); }
  catch (e) { toast(e.message); }
}

// 通用的小表单弹窗：点保存返回 FormData，点取消返回 null
// 应用自己的确认框（代替浏览器的 confirm）：单独一个弹窗，放大看图开着时也能叠在上面
// text 可以有几行（\n 分段）；danger：确定按钮用红色（删除、关掉这类）
function askConfirm(title, text, { ok = '确定', cancel = '取消', danger = false } = {}) {
  let dlg = document.getElementById('confirm-dlg');
  if (!dlg) { dlg = document.createElement('dialog'); dlg.id = 'confirm-dlg'; document.body.append(dlg); }
  dlg.innerHTML = `<form class="dlg form confirm" method="dialog"><b>${esc(title)}</b>
    ${String(text || '').split('\n').filter(Boolean).map((t, i) => `<p class="${i ? 'muted small' : ''}">${esc(t)}</p>`).join('')}
    <div class="acts"><button class="btn" value="">${esc(cancel)}</button><button class="btn ${danger ? 'danger-fill' : 'primary'}" value="ok">${esc(ok)}</button></div></form>`;
  dlg.returnValue = '';
  dlg.showModal();
  dlg.querySelector('[value=ok]').focus();
  return new Promise(resolve => { dlg.onclose = () => resolve(dlg.returnValue === 'ok'); });
}

// 已经开着对话框（生成设定图的窗口、大图……）时，表单开在叠上去的一层（form-layer），关掉就回到下面那个，内容和进度不动；
// 没开着的时候照旧用 modal。那一层第一次要用时才建
let formLayer = null;
const formLayerOpen = () => !!formLayer?.open;
function getFormLayer() {
  if (formLayer) return formLayer;
  formLayer = document.createElement('dialog');
  formLayer.id = 'form-layer';
  document.body.append(formLayer);
  formLayer.addEventListener('click', e => { if (e.target === formLayer || e.target.closest('[data-close]')) formLayer.close(); });
  return formLayer;
}
const anyDialogOpen = () => [...document.querySelectorAll('dialog')].some(d => d.open && d !== formLayer);
function askForm(title, inner, setup, okText = '保存') {
  return new Promise(resolve => {
    const dlg = formLayerOpen() || anyDialogOpen() ? getFormLayer() : modal;
    // 叠的那层已经有一张表单（表单里又问表单）：换掉，上一张当取消
    if (dlg !== modal && dlg.open) { const prev = dlg.onclose; dlg.onclose = null; dlg.returnValue = ''; prev?.(); }
    dlg.innerHTML = `<form class="dlg form" method="dialog"><b>${esc(title)}</b>${inner}
      <div class="acts"><button type="button" class="btn" data-close>取消</button><button class="btn primary" value="ok">${esc(okText)}</button></div></form>`;
    const form = dlg.querySelector('form');
    setup?.(form);
    dlg.returnValue = '';
    if (!dlg.open) dlg.showModal();
    [...dlg.querySelectorAll('input,textarea')].find(x => x.offsetParent)?.focus(); // 藏着的不算
    // 点「保存」时在提交那一刻就拿结果，不等 close 事件（页面在后台时 close 事件可能迟迟不来）
    let settled = false;
    const done = v => { if (!settled) { settled = true; dlg.onclose = null; resolve(v); } };
    form.addEventListener('submit', e => { if (e.submitter?.value === 'ok' || !e.submitter) done(new FormData(form)); });
    dlg.onclose = () => done(dlg.returnValue === 'ok' ? new FormData(form) : null);
  });
}

// 拖放区。已经有图了（small）就收成标题行右边的一个按钮，拖着文件进窗口时再展开成整块（style.css 的 .drop.small）
const dropLabel = ({ id, file, small, text, title = '' }) => `<label class="drop ${small ? 'small-drop' : ''}" id="${id}" title="${esc(title || (small ? text : ''))}">${small ? `<span class="drop-btn">添加图片…</span><span class="drop-text">${esc(text)}</span>` : esc(text)}<input type="file" id="${file}" accept="image/*" multiple hidden></label>`;
// 拖放区 + 选文件 + 本页 Ctrl+V 粘贴
function bindDrop(dropId, fileId, onFiles) {
  const drop = document.getElementById(dropId), file = document.getElementById(fileId);
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); onFiles([...e.dataTransfer.files]); });
  file.onchange = () => onFiles([...file.files]);
  document.onpaste = e => {
    if (modal.open) return;
    const fs = [...e.clipboardData.files].filter(f => f.type.startsWith('image/'));
    if (fs.length) onFiles(fs);
  };
}
