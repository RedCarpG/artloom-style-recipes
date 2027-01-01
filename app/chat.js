// 「问 AI」对话面板：右侧抽屉，跟着当前页面（角色、风格、配方）换话题。
// 依赖 app.js 里的 api、esc、load、render、toast、LIB。
'use strict';

// sends：发过几句。读对话记录要等后台（后台查 Claude 登录时会卡一两秒），等回来时已经发出新的一句，就不能拿旧记录盖掉
const chatUi = { open: false, ctx: null, messages: [], busy: false, ready: true, abort: null, sends: 0, picks: [], picking: false, draft: '' };
// 长回复收起、展开：用户点过的记在这里（「页面#第几条」→ true 展开 / false 收起），重画面板时照用
const chatFold = new Map();
const foldKey = i => `${chatUi.ctx}#${i}`;

// 「问 AI」用哪家的 AI。wired = 已经接好（后台 chat.mjs 的 PROVIDERS 里有它）；没接的只在设置里占个位置。
// 再接一家：后台 chat.mjs 加实现、PROVIDERS 加 id，这里加一项、wired 设成 true
const AI_PROVIDERS = [
  { id: 'claude', name: 'Claude', how: '用本机登录的 Claude Code，用量算在你的 Claude 订阅里，不用 API key',
    models: [['sonnet', 'Sonnet'], ['haiku', 'Haiku 省']], modelTip: 'Haiku 便宜、快，适合小改动；看图打分、改提示词用 Sonnet', wired: true },
  { id: 'codex', name: 'Codex', how: '用本机的 Codex（OpenAI），给 ArtLoom 单独登录一次，用量算在你的 ChatGPT 订阅里',
    models: [], modelTip: '「默认」由 Codex 按账号自动选择；名称带 Luna 的费用低、速度快，适合小改动', wired: true }, // 能选哪些由后台按账号给（chatUi.models）
  { id: 'openai-compatible', name: '其他 AI（OpenAI 兼容接口）', how: 'DeepSeek、通义千问、本机 Ollama 这类，填地址和 key 就能用', models: [], wired: false },
];
const aiPrefs = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* 没有本地存储 */ } } };
function chatProvider() { return AI_PROVIDERS.find(p => p.wired && p.id === aiPrefs.get('aiProvider')) || AI_PROVIDERS[0]; }
function setChatProvider(id) { aiPrefs.set('aiProvider', id); }
// 用哪个模型：每家分开记（Claude 沿用原来的 chatModel），默认用这家的第一个。记在本机浏览器里
const MODEL_OPTS = () => chatProvider().id === 'codex'
  ? [['', '默认'], ...(chatUi.models || []).map(m => [m.id, m.name])]
  : chatProvider().models;
const modelKey = () => chatProvider().id === 'claude' ? 'chatModel' : 'chatModel:' + chatProvider().id;
function chatModel() { const opts = MODEL_OPTS(), m = aiPrefs.get(modelKey()); return opts.some(([v]) => v === m) ? m : opts[0]?.[0] || ''; }
function setChatModel(m) { aiPrefs.set(modelKey(), m); }

function ctxFromHash() {
  const [, kind, id] = (location.hash.slice(1) || '/').split('/').map(s => { try { return decodeURIComponent(s); } catch { return s; } });
  return ['character', 'style', 'recipe'].includes(kind) && id ? `${kind}:${id}` : 'home';
}
function ctxLabel(ctx) {
  const [kind, id] = ctx.split(':');
  if (!LIB) return '';
  if (kind === 'character') return '角色：' + (LIB.characters.find(c => c.id === id)?.name ?? id);
  if (kind === 'style') return '风格：' + (LIB.styles.find(c => c.id === id)?.name ?? id);
  if (kind === 'recipe') { const r = LIB.recipes.find(x => x.id === id); return '配方：' + (r ? recipeName(r) : id); }
  return '整个 ArtLoom';
}
function ctxSuggestions(ctx) {
  const kind = ctx.split(':')[0];
  if (kind === 'character') return ['分析还没分析过的参考图，更新这张角色卡', '对照参考图检查一下，卡片里有没有写错的地方', '这个角色出图时有哪些易错点？'];
  if (kind === 'style') return ['分析还没分析过的参考图，更新这张风格卡', '每张参考图适合配什么样的角色？'];
  if (kind === 'recipe') return ['按出图记录改下一版', '最近的出图有哪些地方与角色卡不一致？', '这一版提示词还能怎么改？'];
  return ['给角色和风格配一个新配方', '我有哪些角色和风格？'];
}

// ---- 简单排版：**粗体**、`代码`、[文字](链接)、网址、表格、### 小标题 ----
// AI 提到的图片路径（`outputs/v4/xx.png` 这种，常常是相对配方或卡片文件夹写的，还可能用 … 省略中间）
// 能对上库里的某张图，就做成可点的链接，点了弹出大图

// 库里所有图片的相对路径（data 里的写法），LIB 变了才重算
let imgIndex = { lib: null, list: [] };
function libImages() {
  if (imgIndex.lib === LIB) return imgIndex.list;
  const list = [];
  for (const x of [...(LIB?.characters || []), ...(LIB?.styles || [])]) for (const f of allRefs(x)) list.push(`${x._dir}/${f.file}`);
  for (const r of LIB?.recipes || []) for (const x of r.runs || []) list.push(`${r._dir}/${x.file}`);
  imgIndex = { lib: LIB, list };
  return list;
}
const IMG_RE = /\.(png|jpe?g|webp|gif|bmp)$/i;
function findImage(p) {
  p = p.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  const list = libImages();
  if (list.includes(p)) return p;
  // 相对卡片或配方文件夹写的：按结尾对上，只认唯一的那张；没写扩展名的（`v3-mwsab3fh`）也认，但至少 6 个字、不带空格
  const noExt = !IMG_RE.test(p) && !p.includes('…');
  if (noExt && (p.length < 6 || /\s/.test(p) || /\.\w+$/.test(p))) return null;
  const tail = list.filter(r => (noExt ? r.replace(IMG_RE, '') : r).endsWith('/' + p));
  if (tail.length === 1) return tail[0];
  // 用 … 省略了中间：每一段按顺序都出现在路径里
  if (p.includes('…')) {
    const parts = p.split('…').filter(Boolean);
    const hit = list.filter(r => { let i = 0; for (const s of parts) { const j = r.indexOf(s, i); if (j < 0) return false; i = j + s.length; } return true; });
    if (hit.length === 1) return hit[0];
  }
  return null;
}

// 图片在对话里显示成什么名字：出图写「版本 · 动作 · 编号」（即梦下载的文件名又长又看不出是哪张），参考图写「卡片名 · 文件名」
let imgNames = { lib: null, map: new Map(), runs: new Map() };
const shortName = n => n.length > 28 ? n.slice(0, 16) + '…' + n.slice(-10) : n;
function imgLabel(p) {
  if (imgNames.lib !== LIB) {
    const map = new Map(), runs = new Map(); // runs：「配方 id/出图 id」→ 图，AI 说「r54」时认出是哪张
    for (const r of LIB?.recipes || []) for (const x of r.runs || []) {
      map.set(`${r._dir}/${x.file}`, `${x.version}${x.variant ? ' · ' + x.variant : ''} · ${x.id}`);
      runs.set(`${r.id}/${x.id}`, `${r._dir}/${x.file}`);
    }
    for (const x of [...(LIB?.characters || []), ...(LIB?.styles || [])]) for (const f of allRefs(x)) map.set(`${x._dir}/${f.file}`, `${x.name} · ${shortName(f.file.split('/').pop())}`);
    imgNames = { lib: LIB, map, runs };
  }
  return imgNames.map.get(p) || shortName(p.split('/').pop());
}
// 点开看大图的链接；text 不给就用上面的名字，完整路径放在鼠标悬停的提示里
// 出图前面带一张小缩略图：「r54」这种编号光看名字认不出是哪张
// code：不给就用上面的名字（AI 直接写编号 r54 时只显示编号，完整名字放在提示里，免得表格第一列太宽）
const imgLink = (img, text, code) => `<a href="#" class="path" data-chatimg="${esc(img)}" title="看大图：${esc(code ? imgLabel(img) : img)}">${
  !text && /\/outputs\//.test(img) ? `<img class="chatthumb" src="${dataUrl(img)}" loading="lazy" alt="">` : ''}${text ? esc(text) : `<code>${esc(code || imgLabel(img))}</code>`}</a>`;
// 当前配方里的出图编号（r54）→ 图；不在配方页、或者没有这条出图，返回 null
function runImage(id) {
  const [kind, rid] = String(chatUi.ctx || '').split(':');
  if (kind !== 'recipe') return null;
  imgLabel('');
  return imgNames.runs.get(`${rid}/${id}`) || null;
}
// 库里每张图能被认出来的写法：完整路径、相对卡片或配方文件夹的路径、文件名（只有一张叫这个名字时），按长短排好
let names = { lib: null, list: [] };
function knownNames() {
  if (names.lib === LIB) return names.list;
  const pairs = [], count = new Map();
  const add = (dir, file) => {
    const img = `${dir}/${file}`, base = file.split('/').pop();
    pairs.push([img, img], [file, img]);
    count.set(base, [...(count.get(base) || []), img]);
  };
  for (const x of [...(LIB?.characters || []), ...(LIB?.styles || [])]) for (const f of allRefs(x)) add(x._dir, f.file);
  for (const r of LIB?.recipes || []) for (const x of r.runs || []) add(r._dir, x.file);
  for (const [base, imgs] of count) if (imgs.length === 1) pairs.push([base, imgs[0]]);
  const seen = new Set();
  names = { lib: LIB, list: pairs.filter(([n]) => n.length >= 6 && !seen.has(n) && seen.add(n)).sort((a, b) => b[0].length - a[0].length) };
  return names.list;
}
// 没加 ` 的文件名：前面可能粘着中文（「图片jimeng-….png」），从左往右找第一个能对上库里图片的开头
function bareImage(tok) {
  for (let i = 0; i < tok.length; i++) {
    if (i && !(/[^A-Za-z0-9_\-]/.test(tok[i - 1]) && /[A-Za-z0-9_@]/.test(tok[i]))) continue;
    const t = tok.slice(i);
    const img = findImage(t) || (/\.{3,}/.test(t) ? findImage(t.replace(/\.{3,}/, '…')) : null);
    if (img) return { head: tok.slice(0, i), img };
  }
  return null;
}

// 一行里的排版（输入是原文，输出是安全的 HTML）
function fmtInline(s) {
  const out = [];
  // 先把 `代码` 和 [文字](链接) 拿出来，免得里面的 ** 之类被当成格式
  const keep = html => `\u0000${out.push(html) - 1}\u0000`;
  s = s.replace(/`([^`\n]+)`/g, (_, c) => {
    const img = findImage(c);
    return keep(img ? imgLink(img) : `<code>${esc(c)}</code>`);
  });
  s = s.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (_, t, u) => {
    if (/^https?:\/\//i.test(u)) return keep(`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(t)}</a>`);
    let dec; try { dec = decodeURIComponent(u); } catch { dec = u; } // 「[8 分](80%)」这种解不开的，原样当文字，不能让整个面板白屏
    const img = findImage(dec);
    return keep(img ? imgLink(img, IMG_RE.test(t) ? '' : t) : esc(t)); // 链接文字本身就是文件名的，换成好认的名字
  });
  s = s.replace(/https?:\/\/[^\s<>"'）)\]，。]+/g, u => keep(`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(u)}</a>`));
  // 没加 ` 的图片路径、文件名也变成链接。先按库里真实的名字找（即梦的文件名里有（）：，下面的通用写法会断开），长的先换
  for (const [name, img] of knownNames()) if (s.includes(name)) s = s.split(name).join(keep(imgLink(img)));
  s = s.replace(/[^\s`|<>()（）\[\]"'：:\u0000]+(?:\.|…)(?:png|jpe?g|webp|gif|bmp)/gi, tok => {
    const hit = bareImage(tok);
    return hit ? hit.head + keep(imgLink(hit.img)) : tok;
  });
  // 出图编号（r54）：换成带缩略图的链接
  s = s.replace(/(?<![A-Za-z0-9_\-\/.])r\d{1,4}(?![A-Za-z0-9_])/g, id => { const img = runImage(id); return img ? keep(imgLink(img, '', id)) : id; });
  let h = esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/&lt;br\s*\/?&gt;/gi, '<br>');
  return h.replace(/\u0000(\d+)\u0000/g, (_, i) => out[i]);
}

const cells = line => line.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
const isSep = line => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);

function fmt(s) {
  const lines = String(s || '').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // 表格：| 表头 |，下一行是 |---|，后面连着的 | 行都是表身
    if (/^\s*\|.*\|\s*$/.test(line) && isSep(lines[i + 1] || '')) {
      const head = cells(line);
      const rows = [];
      i += 2;
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(cells(lines[i++]));
      i--;
      // 一列里最长的格子也很短（分数、「没问题」、图名），这一列就不换行；有长句的列照常换行，免得表格被撑得很宽
      const plain = c => String(c || '').replace(/[`*_[\]()]/g, '').trim();
      const short = head.map((_, j) => j < head.length - 1 && rows.every(r => [...plain(r[j])].length <= 12));
      const td = (r, j) => `<td${short[j] ? ' class="nw"' : ''}>${fmtInline(r[j] || '')}</td>`;
      const n = head.length;
      // 最后一列是长句（打分的「理由」）、前面几列都短：长句单独占一整行放在下面，不再挤成窄窄一条占很多竖向位置
      const split = n >= 3 && short.slice(0, n - 1).every(Boolean) && rows.some(r => [...plain(r[n - 1])].length > 30);
      out.push(split
        ? `<div class="tbl"><table class="longrow"><thead><tr>${head.slice(0, n - 1).map(c => `<th>${fmtInline(c)}</th>`).join('')}</tr></thead>${
          rows.map(r => `<tbody><tr>${head.slice(0, n - 1).map((_, j) => td(r, j)).join('')}</tr><tr class="detail"><td colspan="${n - 1}"><span class="dl">${fmtInline(head[n - 1])}</span>${fmtInline(r[n - 1] || '')}</td></tr></tbody>`).join('')}</table></div>`
        : `<div class="tbl"><table><thead><tr>${head.map(c => `<th>${fmtInline(c)}</th>`).join('')}</tr></thead><tbody>${
          rows.map(r => `<tr>${head.map((_, j) => td(r, j)).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    const hd = /^\s*#{1,4}\s+(.+)$/.exec(line);
    out.push(hd ? `<b class="hd">${fmtInline(hd[1])}</b>` : fmtInline(line));
  }
  // 表格前后不要多出空行（.msg 是 pre-wrap）
  return out.join('\n').replace(/\n*(<div class="tbl">.*?<\/table><\/div>)\n*/g, '$1');
}

// 点 AI 回复里的图片路径：弹出大图
document.addEventListener('click', e => {
  const a = e.target.closest('[data-chatimg]');
  if (!a) return;
  e.preventDefault();
  showImage(dataUrl(a.dataset.chatimg), `${imgLabel(a.dataset.chatimg)}　${a.dataset.chatimg}`);
});

const panel = document.createElement('aside');
panel.id = 'chat';
panel.setAttribute('aria-label', '问 AI');
document.body.appendChild(panel);

// 面板宽度：左边缘拖（键盘 ←→ 也行，双击回到默认），头部「放大」占窗口七成、「还原」回到拖出来的宽度。
// 记在本机浏览器（chatWidth、chatMax）。设成 <html> 上的 --chat-w：面板、页面让位（main 的 margin-right）、配方抽屉的位置都跟着它（style.css）。
// 让位不做动画（见 style.css），拖着时页面一步一步跟着变，不闪。
const CHAT_W = { def: 460, min: 360, maxFrac: 0.7, step: 24 };
const chatSize = { w: Number(aiPrefs.get('chatWidth')) || CHAT_W.def, max: aiPrefs.get('chatMax') === '1' };
// 最宽：窗口的七成（窗口窄时至少照旧 460，再窄就是占满宽，CSS 管）
const chatMaxW = () => Math.max(CHAT_W.def, Math.round(innerWidth * CHAT_W.maxFrac));
const chatWidthNow = () => chatSize.max ? chatMaxW() : Math.min(Math.max(chatSize.w, CHAT_W.min), chatMaxW());
function applyChatWidth() {
  const w = chatWidthNow();
  document.documentElement.style.setProperty('--chat-w', w + 'px');
  const h = panel.querySelector('.chat-resize');
  if (h) { h.setAttribute('aria-valuenow', w); h.setAttribute('aria-valuemax', chatMaxW()); }
  const m = document.getElementById('chat-max');
  if (m) {
    m.textContent = chatSize.max ? '还原' : '放大';
    m.title = chatSize.max ? '回到原来的宽度' : '占窗口的大半，看长回复、大表格用';
    m.setAttribute('aria-pressed', String(chatSize.max));
  }
}
function setChatWidth(w, save = true) {
  chatSize.max = false;
  chatSize.w = Math.round(Math.min(Math.max(w, CHAT_W.min), chatMaxW()));
  applyChatWidth();
  if (save) { aiPrefs.set('chatWidth', String(chatSize.w)); aiPrefs.set('chatMax', ''); }
}
function toggleChatMax() {
  chatSize.max = !chatSize.max;
  aiPrefs.set('chatMax', chatSize.max ? '1' : '');
  applyChatWidth();
}
// 拖：监听整个窗口（拖到嵌着的网页上也不断，CSS 在拖着时让 iframe 不接鼠标）；面板重画把手被换掉也不影响
panel.addEventListener('pointerdown', e => {
  const h = e.target.closest('.chat-resize');
  if (!h || e.button !== 0) return;
  e.preventDefault();
  document.body.classList.add('chat-resizing');
  let raf = 0, x = e.clientX;
  const move = ev => { x = ev.clientX; raf ||= requestAnimationFrame(() => { raf = 0; setChatWidth(innerWidth - x, false); }); };
  const up = () => {
    removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up);
    cancelAnimationFrame(raf);
    document.body.classList.remove('chat-resizing');
    setChatWidth(innerWidth - x);
  };
  addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up);
});
panel.addEventListener('dblclick', e => { if (e.target.closest('.chat-resize')) setChatWidth(CHAT_W.def); });
panel.addEventListener('keydown', e => {
  if (!e.target.closest('.chat-resize')) return;
  const d = { ArrowLeft: CHAT_W.step, ArrowRight: -CHAT_W.step }[e.key];
  if (!d) return;
  e.preventDefault();
  setChatWidth(chatWidthNow() + d);
});
addEventListener('resize', applyChatWidth);
applyChatWidth();
// 顶栏的「问 AI」（index.html）：点一下打开，再点收起；窗口窄时只留图标
const askBtn = document.getElementById('ask-ai');
askBtn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h16v11H10l-5 4v-4H4z"/></svg><span>问 AI</span>';
askBtn.onclick = () => setChatOpen(!chatUi.open);
// 面板开没开：顶栏按钮跟着亮
function markChatOpen(open) {
  document.body.classList.toggle('chat-open', open);
  askBtn.classList.toggle('on', open);
  askBtn.setAttribute('aria-expanded', String(open));
}

function setChatOpen(open) {
  chatUi.open = open;
  if (!open) setPicking(false);
  markChatOpen(open);
  try { localStorage.setItem('chatOpen', open ? '1' : ''); } catch { /* 存不了就算了 */ }
  if (open) refreshChat(); else panel.addEventListener('transitionend', clearClosed); // 滑出去之后再清空，收起时内容还在
}
function clearClosed(e) {
  if (e.target !== panel || e.propertyName !== 'transform') return;
  panel.removeEventListener('transitionend', clearClosed);
  if (!chatUi.open) panel.innerHTML = '';
}

// 交给 AI 之前先看它能不能用：没装、没登录就说清楚怎么办，不让人填完表单、发出去才报错。问不到状态时照常往下走
async function aiReady() {
  if (chatUi.busy) { toast('AI 正在回复，请稍后再试'); return false; }
  const p = chatProvider(), st = (await api('GET', '/api/ai/status').catch(() => null))?.[p.id];
  if (!st || st.ready) return true;
  if (await askConfirm(`${p.name} ${st.installed ? '未登录' : '未安装'}，暂时无法使用 AI`, st.hint || '', { ok: '前往设置', cancel: '关闭' })) settingsDialog();
  return false;
}

// 打开面板，把一句话直接发出去（表单已经填好、确认过的用：新建配方、换造型、取色板）；show：气泡里显示的短句
function askNow(text, show) {
  if (chatUi.busy) return toast('AI 正在回复，请稍后再试');
  setChatOpen(true);
  setTimeout(() => sendChat(text, { show }), 50);
}
// 打开面板，把一句话填进输入框（不发送），给还要用户补充几句的按钮用
async function prefillChat(text) {
  chatUi.open = true;
  markChatOpen(true);
  await refreshChat();
  const ta = document.getElementById('chat-text');
  if (!ta || ta.disabled) return toast('AI 正在回复，请稍后再发送');
  ta.value = chatUi.draft = text; ta.focus(); ta.setSelectionRange(text.length, text.length);
}

async function refreshChat() {
  if (!chatUi.open) return;
  const ctx = ctxFromHash();
  if (ctx !== chatUi.ctx || !chatUi.busy) {
    chatUi.ctx = ctx;
    const sends = chatUi.sends;
    try { const t = await api('GET', `/api/chat?ctx=${encodeURIComponent(ctx)}&provider=${chatProvider().id}`);
      if (sends !== chatUi.sends) return; // 等的时候发出了新的一句（页面按钮常这样）：面板由 sendChat 画，旧记录不要
      chatUi.messages = t.messages; chatUi.ready = t.ready; chatUi.hint = t.hint; chatUi.models = t.models; chatUi.busy = t.busy; chatUi.totals = t.totals; }
    catch (e) { if (sends !== chatUi.sends) return; chatUi.messages = []; toast(e.message); }
  }
  drawChat();
}

// ---- 选图再说：页面上的图附在自己打的话里。三种加法：输入框左边「选图」后点图、图片菜单和大图里的「问 AI」、直接拖进面板 ----
const CHAT_PICKS = 8;
// 出图写成「r3 · v2」，别的写文件名
function pickName(rel) {
  const m = /^recipes\/([^/]+)\/(.+)$/.exec(rel), x = m && byId(LIB?.recipes || [], m[1])?.runs?.find(r => r.file === m[2]);
  return x ? `${x.version} · ${x.id}` : rel.split('/').pop();
}
function togglePick(rel) {
  const i = chatUi.picks.indexOf(rel);
  if (i >= 0) chatUi.picks.splice(i, 1);
  else if (chatUi.picks.length >= CHAT_PICKS) return toast(`一次最多附 ${CHAT_PICKS} 张图`);
  else chatUi.picks.push(rel);
  drawPicks();
}
// 已选的图画在输入框上面；页面上选中的描边用一条样式，页面重画也还在
const pickMarks = document.head.appendChild(document.createElement('style'));
function drawPicks() {
  pickMarks.textContent = chatUi.picking && chatUi.picks.length
    ? `${chatUi.picks.map(r => `main img[data-zoom=${JSON.stringify(dataUrl(r))}]`).join(',')} { outline: 3px solid var(--accent); outline-offset: -3px; }` : '';
  const box = document.getElementById('chat-picks');
  if (!box) return;
  box.innerHTML = (chatUi.picking ? `<span class="muted small">点页面上的图，再点取消</span><button type="button" class="btn small-btn" data-pickdone>完成</button>` : '')
    + chatUi.picks.map(r => `<span class="chat-pic"><img src="${thumbUrl(r)}" alt="${esc(pickName(r))}" title="${esc(pickName(r))}"><button type="button" data-unpick="${esc(r)}" aria-label="移除 ${esc(pickName(r))}" title="移除">✕</button></span>`).join('');
  box.querySelectorAll('[data-unpick]').forEach(b => b.onclick = () => togglePick(b.dataset.unpick));
  const done = box.querySelector('[data-pickdone]');
  if (done) done.onclick = () => { setPicking(false); document.getElementById('chat-text')?.focus(); };
  const btn = document.getElementById('chat-pick');
  btn.classList.toggle('on', chatUi.picking);
  btn.setAttribute('aria-pressed', String(chatUi.picking));
}
function setPicking(on) {
  if (on === chatUi.picking) return;
  chatUi.picking = on;
  document.body.classList.toggle('chat-picking', on);
  drawPicks();
}
// 图片菜单、大图里的「问 AI」：附上这张，打开面板等用户说
async function askAboutImage(rel) {
  if (viewerLayer.open) viewerLayer.close();
  if (modal.open) modal.close();
  if (!chatUi.picks.includes(rel)) togglePick(rel);
  if (!chatUi.open) { chatUi.open = true; markChatOpen(true); await refreshChat(); }
  const ta = document.getElementById('chat-text');
  if (ta && !ta.disabled) ta.focus();
}
// 别的窗口（生成设定图……）开着时不给：关掉它会丢正在填的
const canAskImage = () => !modal.open || !!modal.querySelector(':scope > .viewer, :scope > .draft-info');
addEventListener('click', e => {
  if (!chatUi.picking || panel.contains(e.target) || e.target.closest?.('dialog')) return;
  const img = e.target.closest?.('[data-zoom]') || e.target.closest?.('.works-img, .run-img, .works-pic')?.querySelector('[data-zoom]');
  const rel = img && !e.target.closest('.imgmenu, .imgfav') && relOf(img.dataset.zoom);
  if (!rel) return; // 点的不是图：照常（可以换到别的页接着选）
  e.preventDefault(); e.stopPropagation();
  togglePick(rel);
}, true);
addEventListener('keydown', e => { if (e.key === 'Escape' && chatUi.picking && !document.querySelector('dialog[open]')) { e.preventDefault(); setPicking(false); } }, true);
// 拖进来：只认页面上自己的图
const dragRel = e => { try { return relOf(new URL(e.dataTransfer.getData('text/uri-list').split('\n')[0]).pathname); } catch { return ''; } };
panel.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('text/uri-list')) { e.preventDefault(); panel.classList.add('dropping'); } });
panel.addEventListener('dragleave', e => { if (!panel.contains(e.relatedTarget)) panel.classList.remove('dropping'); });
panel.addEventListener('drop', e => {
  panel.classList.remove('dropping');
  if (!e.dataTransfer.types.includes('text/uri-list')) return;
  e.preventDefault(); e.stopPropagation();
  const rel = dragRel(e);
  if (rel && !chatUi.picks.includes(rel)) togglePick(rel);
});

// ---- 改了什么：后台给每一处改动前后的字（chat-diff.mjs），这里逐字标出来 ----
const DIFF_KEEP = 24; // 没变的长段只留改动前后这么多字
const shorten = (s, first, last) => {
  const c = [...s];
  if (c.length <= DIFF_KEEP * 2 + 8) return s;
  return (first ? '' : c.slice(0, DIFF_KEEP).join('')) + ' … ' + (last ? '' : c.slice(-DIFF_KEEP).join(''));
};
const diffRowHtml = r => {
  // 「60 → 70」这种短的不逐字比
  if (r.a && r.b && r.a.length + r.b.length <= 24) return `<div class="chg-row"><div class="chg-what"><b>${esc(r.what)}</b><span><del class="d-del">${esc(r.a)}</del> → <ins class="d-ins">${esc(r.b)}</ins></span></div></div>`;
  const segs = textDiff(r.a, r.b), n = diffCount(segs);
  return `<div class="chg-row"><div class="chg-what"><b>${esc(r.what)}</b>${n.ins ? `<span class="chg-n ins">+${n.ins}</span>` : ''}${n.del ? `<span class="chg-n del">−${n.del}</span>` : ''}</div>
    <div class="chg-text">${diffHtml(segs.map((g, i) => 'eq' in g ? { eq: shorten(g.eq, i === 0, i === segs.length - 1) } : g), 'both')}</div></div>`;
};
function diffsHtml(m, i) {
  const ds = (m.diffs || []).filter(d => d.rows.length);
  if (!ds.length) return '';
  const n = ds.reduce((s, d) => s + d.rows.length + (d.more || 0), 0), key = foldKey('d' + i);
  const open = chatFold.has(key) ? chatFold.get(key) : m === chatUi.messages.at(-1);
  return `<details class="chg" data-chg="${i}"${open ? ' open' : ''}><summary>看改了什么（${n} 处）</summary>${ds.map(d => {
    const rid = /^recipes\/([^/]+)\//.exec(d.file)?.[1], v = d.version;
    return (v ? `<div class="chg-head">${esc(v.id)}${v.base ? `，在 ${esc(v.base)} 基础上改` : ''}${v.base && rid ? ` <a href="${diffHash(rid, v.base, v.id)}">并排对比</a>` : ''}</div>` : ds.length > 1 && d.name ? `<div class="chg-head">${esc(d.name)}</div>` : '')
      + d.rows.map(diffRowHtml).join('') + (d.more ? `<div class="muted small">还有 ${d.more} 处</div>` : '');
  }).join('')}</details>`;
}

// 正在说的时候标记可能已经出来了，不显示；说完后台会去掉
const askText = t => t.replace(/\s*【等同意】\s*$/, '');
function messageHtml(m, i) {
  if (m.role === 'user' && m.auto) return `<div class="msg user auto"><div>${fmt(m.show)}</div>`
    + `<details class="sent-full"><summary>发给 AI 的完整内容</summary>${fmt(m.text)}</details></div>`;
  if (m.role === 'user') return `<div class="msg user">${m.images?.length ? `<div class="msg-pics">${m.images.map(r => `<img src="${thumbUrl(r)}" data-zoom="${dataUrl(r)}" data-caption="${esc(pickName(r))}" title="${esc(pickName(r))}" alt="${esc(pickName(r))}">`).join('')}</div>` : ''}${fmt(m.text)}</div>`;
  const tools = m.tools?.length ? `<details class="steps"><summary>做了 ${m.tools.length} 步</summary>${m.tools.map(t => `<div>${esc(t)}</div>`).join('')}</details>` : '';
  const changed = m.changed?.length ? `${m.undone ? '' : diffsHtml(m, i)}<div class="changed">${m.undone ? '已撤销这些改动：' : '改了：'}${m.changed.map(f => { const n = m.diffs?.find(d => d.file === f)?.name; return n ? `<span title="${esc(f)}">${esc(n)}</span>` : `<code>${esc(f)}</code>`; }).join(' ')}
      ${m.undone ? '' : `<button class="btn" data-undo="${esc(m.turn)}" title="把这几个文件恢复成这句话之前的样子">撤销</button>`}</div>` : '';
  const err = m.error ? `<div class="err">${esc(m.error)}</div>` : '';
  // AI 在等用户点头（后台 chat.mjs 认「【等同意】」）：最后一条给「同意」，不用打字。只管改文件；出图花费一律在出图卡片上点
  const agree = m.ask && !m.error && !chatUi.busy && m === chatUi.messages.at(-1)
    ? '<div class="chat-agree"><button type="button" class="btn primary" data-agree title="按上述内容修改文件；出图仍需另行确认">同意</button><span class="muted small">如需调整，请在下方输入</span></div>' : '';
  const body = m.text ? fmt(askText(m.text)) : (chatUi.busy && m === chatUi.messages.at(-1) ? '<span class="muted">思考中…</span>' : '');
  // 「展开全文」按钮先藏着，画完量过高度、确实长才露出来（applyFold）
  // 出图提议：一份一张卡片（chat-draw.js），点了才出
  return `<div class="msg bot" data-i="${i}">${tools}<div class="text">${body}</div><button type="button" class="fold" hidden></button>${agree}${chatPlansHtml(m)}${changed}${err}${usageLine(m.usage)}</div>`;
}

// 长回复默认只露开头几行。最后一条（刚说完、正在看的）默认展开，正在说的那条不动；用户点过的照用户的
const FOLD_LINES = 10;
function applyFold() {
  const bots = [...panel.querySelectorAll('.msg.bot[data-i]')];
  bots.forEach((msg, n) => {
    const text = msg.querySelector('.text'), btn = msg.querySelector('.fold');
    const last = n === bots.length - 1;
    if (last && chatUi.busy) return;
    const line = parseFloat(getComputedStyle(text).lineHeight) || 23;
    text.style.setProperty('--fold-h', FOLD_LINES * line + 'px');
    // 比收起后的高度多出不到六成就不收：收了也省不了多少地方。面板宽度变了会重量一次，原来长的现在可能不长了
    if (text.scrollHeight <= FOLD_LINES * line * 1.6) { text.classList.remove('folded'); btn.hidden = true; return; }
    const key = foldKey(msg.dataset.i);
    const open = chatFold.has(key) ? chatFold.get(key) : last;
    setFold(msg, !open);
    btn.hidden = false;
    btn.onclick = () => {
      const shut = !text.classList.contains('folded');
      chatFold.set(key, !shut);
      setFold(msg, shut);
      if (shut) msg.scrollIntoView({ block: 'nearest' }); // 收起后回到这条开头，不然一下子跳到别处
    };
  });
}
// 面板宽度变了（窗口缩放、面板刚滑出来还没排好版）就重量：高度是按宽度量的
let foldWidth = 0;
new ResizeObserver(() => {
  if (!panel.offsetWidth || panel.offsetWidth === foldWidth) return;
  foldWidth = panel.offsetWidth;
  applyFold();
}).observe(panel);
function setFold(msg, shut) {
  msg.querySelector('.text').classList.toggle('folded', shut);
  const btn = msg.querySelector('.fold');
  btn.textContent = shut ? '展开全文' : '收起';
  btn.setAttribute('aria-expanded', String(!shut));
}

// 用量：k 为单位；cost 是 Claude Code 按 API 价算的，用订阅的话只当参考
const kTok = n => n >= 10000 ? Math.round(n / 1000) + 'k' : n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n);
// Codex 不报金额（记成 null），只用 Codex 时合计也是 0：都不显示
const usd = c => !c ? '' : ` · 约 $${c < 0.01 ? c.toFixed(3) : c.toFixed(2)}`;
function usageLine(u) {
  if (!u) return '';
  const read = u.input + u.cacheRead + u.cacheWrite;
  return `<div class="usage" title="读入 = 发给模型的内容（从缓存读取的部分费用较低）；写出 = 模型写的字。金额按 API 价估算，用订阅的话只当参考">用了 ${kTok(read + u.output)} tokens：读入 ${kTok(read)}（缓存 ${kTok(u.cacheRead)}）· 写出 ${kTok(u.output)}${usd(u.cost)}</div>`;
}
const totalsLine = t => t ? `今天 ${kTok(t.today.tokens)} tokens${usd(t.today.cost)} · 累计 ${kTok(t.all.tokens)}${usd(t.all.cost)}` : '';

function drawChat() {
  const ctx = chatUi.ctx;
  const empty = !chatUi.messages.length;
  panel.innerHTML = `
    <div class="chat-head"><div class="chat-who small muted" title="${esc([`在聊：${ctxLabel(ctx)}`, '回答的 AI 在右上角的设置里换', chatUi.totals ? `用量（所有对话加起来）：${totalsLine(chatUi.totals)}` : ''].filter(Boolean).join('\n'))}"><b>${esc(chatProvider().name)}</b> · 在聊：${esc(ctxLabel(ctx))}</div>
      <span><select id="chat-model" title="回答用的模型。${esc(chatProvider().modelTip || '')}">${MODEL_OPTS().map(([v, t]) => `<option value="${v}" ${v === chatModel() ? 'selected' : ''}>${t}</option>`).join('')}</select>
      <button class="btn" id="chat-new" title="清空这一页的对话，从头开始">新对话</button>
      <button class="btn" type="button" id="chat-max" aria-pressed="false">放大</button>
      <button class="btn" id="chat-close" aria-label="关闭">✕</button></span></div>
    <div class="chat-resize" role="separator" aria-orientation="vertical" aria-label="面板宽度" aria-valuemin="${CHAT_W.min}" tabindex="0" title="拖动改宽度（←→ 也行），双击回到默认"></div>
    <div class="chat-body" id="chat-body">
      ${!chatUi.ready && chatUi.hint ? `<div class="err">${esc(chatUi.hint)}</div>` : ''}
      ${empty ? `<div class="muted small">AI 可查看此处的图片和卡片，并修改卡片和配方；修改可一键撤销。输入「出 4 张」会生成出图卡片，点「出图」后才开始。它不能动你关联的参考图文件夹。</div>` : ''}
      ${chatUi.messages.map((m, i) => messageHtml(m, i)).join('')}
    </div>
    ${empty ? `<div class="sugs" title="点一下填进输入框，改好再发">${ctxSuggestions(ctx).map(s => `<button type="button" class="btn" data-sug="${esc(s)}">${esc(s)}</button>`).join('')}</div>` : ''}
    <div class="chat-picks" id="chat-picks"></div>
    <form class="chat-input" id="chat-form">
      <button type="button" class="btn icon-btn" id="chat-pick" aria-pressed="false" aria-label="选图" title="选图：点页面上的图，附在这句话里"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.500" cy="9.500" r="1.500"/><path d="m4 18 5.500-5 4 3.500 3-2.500L21 18"/></svg></button>
      <textarea id="chat-text" rows="3" placeholder="输入要求，Enter 发送，Shift+Enter 换行" ${chatUi.busy ? 'disabled' : ''}></textarea>
      ${chatUi.busy ? '<button type="button" class="btn danger" id="chat-stop">停止</button>' : '<button class="btn primary">发送</button>'}
    </form>`;
  applyFold();
  cdBind(panel);
  const b = document.getElementById('chat-body'); b.scrollTop = b.scrollHeight;
  const ta = document.getElementById('chat-text');
  ta.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendTyped(); } };
  if (!chatUi.busy) ta.value = chatUi.draft; // 换页、重画面板时，没发的字留着
  ta.oninput = () => { chatUi.draft = ta.value; };
  document.getElementById('chat-pick').onclick = () => setPicking(!chatUi.picking);
  drawPicks();
  document.getElementById('chat-form').onsubmit = e => { e.preventDefault(); sendTyped(); };
  document.getElementById('chat-close').onclick = () => setChatOpen(false);
  document.getElementById('chat-max').onclick = toggleChatMax;
  applyChatWidth();
  document.getElementById('chat-new').onclick = async () => {
    if (chatUi.busy || (chatUi.messages.length && !confirm('清空这一页的对话，从头开始？已经改好的文件不受影响。'))) return;
    await api('POST', '/api/chat/reset', { ctx });
    for (const k of chatFold.keys()) if (k.startsWith(foldKey(''))) chatFold.delete(k);
    refreshChat();
  };
  const sel = document.getElementById('chat-model');
  if (sel) sel.onchange = () => setChatModel(sel.value);
  const stop = document.getElementById('chat-stop');
  if (stop) stop.onclick = () => { chatUi.abort?.abort(); api('POST', '/api/chat/stop').catch(() => {}); };
  // 点常用说法：填进输入框（框里已有字就接在后面），光标放到末尾，不直接发送
  panel.querySelectorAll('[data-sug]').forEach(x => x.onclick = () => {
    if (ta.disabled) return;
    ta.value = ta.value.trim() ? `${ta.value.trimEnd()}\n${x.dataset.sug}` : x.dataset.sug;
    chatUi.draft = ta.value;
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  });
  panel.querySelectorAll('[data-chg]').forEach(x => x.ontoggle = () => chatFold.set(foldKey('d' + x.dataset.chg), x.open));
  panel.querySelectorAll('[data-agree]').forEach(x => x.onclick = () => sendChat('同意，按上面说的做。'));
  panel.querySelectorAll('[data-undo]').forEach(x => x.onclick = async () => {
    if (!confirm('把这句话改过的文件恢复成之前的样子？')) return;
    try {
      const r = await api('POST', '/api/chat/undo', { ctx, turn: x.dataset.undo });
      toast(r.conflicts?.length ? `已撤销；有 ${r.conflicts.length} 处之后又有修改，未撤销：${r.conflicts.slice(0, 3).join('，')}${r.conflicts.length > 3 ? '…' : ''}` : '已撤销');
      await load(); render(); refreshChat();
    }
    catch (e) { toast(e.message); }
  });
  if (!chatUi.busy) ta.focus();
}

// 输入框里自己打的话：带上选的图；发出去就清空
function sendTyped() {
  const text = document.getElementById('chat-text').value, images = chatUi.picks;
  if (!text.trim() || chatUi.busy) return;
  chatUi.draft = ''; chatUi.picks = [];
  setPicking(false);
  sendChat(text, { images });
}

// fresh：开新对话；images：一起发过去的图（data 里的相对路径）；crops：打分时再从原图裁出手和脸放大附上；model：不给就用对话框里选的
// show：页面按钮自动发的话，气泡里只显示这句短的（完整的折起来），整段照样发给 AI
async function sendChat(text, { fresh = false, images = [], model = chatModel(), show = '', crops = false, blind = false } = {}) {
  text = String(text || '').trim();
  if (!text || chatUi.busy) return;
  const ctx = chatUi.ctx = ctxFromHash();
  // 发的时候这个配方有哪些版本：等回答时切回窗口会先读到新的一版，到最后再记就看不出是新的了
  const rid = ctx.startsWith('recipe:') ? ctx.slice(7) : '', had = new Set((byId(LIB?.recipes || [], rid)?.versions || []).map(v => v.id));
  chatUi.sends++;
  chatUi.messages.push({ role: 'user', text, ...(show ? { auto: true, show } : images.length ? { images } : {}) });
  const reply = { role: 'assistant', text: '', tools: [], changed: [] };
  chatUi.messages.push(reply);
  chatUi.busy = true;
  drawChat();
  const textEl = () => panel.querySelector('.msg.bot:last-child .text');
  chatUi.abort = new AbortController();
  try {
    const r = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ctx, text, fresh, images, model, show, crops, blind, provider: chatProvider().id }), signal: chatUi.abort.signal });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || '出错');
    const reader = r.body.getReader(), dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const ev = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
        if (ev.type === 'text') { reply.text += ev.text; const el = textEl(); if (el) { el.innerHTML = fmt(askText(reply.text)); const b = document.getElementById('chat-body'); b.scrollTop = b.scrollHeight; } }
        else if (ev.type === 'tool') { reply.tools.push(ev.text); const el = textEl(); if (el && !reply.text) el.innerHTML = `<span class="muted">${esc(ev.text)}…</span>`; }
        else if (ev.type === 'done') { reply.changed = ev.changed || []; reply.turn = ev.turn; if (ev.ask) { reply.ask = true; reply.text = askText(reply.text); } if (ev.plans) reply.plans = ev.plans; if (ev.diffs) reply.diffs = ev.diffs; if (ev.usage) reply.usage = ev.usage; if (ev.totals) chatUi.totals = ev.totals; if (ev.error) reply.error = ev.error; }
        else if (ev.type === 'error') reply.error = ev.message;
      }
    }
  } catch (e) { reply.error = e.name === 'AbortError' ? '已停止' : e.message; }
  chatUi.busy = false; chatUi.abort = null;
  // 改了文件：重新读库，页面马上显示新内容
  if (reply.changed.length) {
    // AI 给正在看的配方写了新的一版：切过去，不用自己找
    await load();
    const last = byId(LIB.recipes || [], rid)?.versions?.at(-1);
    const isNew = last && had.size && !had.has(last.id);
    if (isNew) ui.version[rid] = last.id;
    render(); toast('AI 修改了 ' + reply.changed.length + ' 个文件，页面已更新');
    // 对话里已经给了这一版的出图卡片：卡片自己会报价，这里不重复报
    if (isNew && !reply.plans?.some(p => p.recipe === rid && p.version === last.id)) rdQuoteNew(rid, last.id);
  }
  if (chatUi.ctx === ctx) drawChat();
}

// 页面上的「让 Claude 分析」之类按钮：打开面板并直接发出去
// 带 data-askconfirm（{ title, text }）的先问一句，点「确定」才发（「让 AI 打分」用，防误触）
document.addEventListener('click', async e => {
  const t = e.target.closest('[data-askclaude]');
  if (!t) return;
  if (!await aiReady()) return;
  if (t.dataset.aiscore) fillAiScore(t); // 「让 AI 打分」：这时才拼要发的话（recipe-draw.js）
  if (!t.dataset.askclaude) return;
  if (t.dataset.askconfirm) {
    let c = {};
    try { c = JSON.parse(t.dataset.askconfirm); } catch { /* 写坏了也照样问 */ }
    if (!await askConfirm(c.title || '发给 AI？', c.text || '', { ok: '确定，开始打分' })) return;
  }
  setChatOpen(true);
  let images = [];
  try { images = JSON.parse(t.dataset.askimages || '[]'); } catch { /* 没给图 */ }
  const show = t.dataset.askshow || t.textContent.trim(); // 按钮没写短句就用按钮上的字
  setTimeout(() => sendChat(t.dataset.askclaude, { fresh: 'askfresh' in t.dataset, crops: 'askcrops' in t.dataset, blind: 'askblind' in t.dataset, images, show, ...(t.dataset.askmodel ? { model: t.dataset.askmodel } : {}) }), 50);
});
window.addEventListener('hashchange', () => { if (chatUi.open && !chatUi.busy) refreshChat(); else if (chatUi.open) drawChat(); });
try { if (localStorage.getItem('chatOpen')) setTimeout(() => setChatOpen(true), 300); } catch { /* 没有本地存储 */ }
