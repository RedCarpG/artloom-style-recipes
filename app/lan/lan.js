// 手机页（局域网访问）：看配方的出图、左右滑、挑图、打分、收藏。接口见 app/lan.mjs，只有那几个
'use strict';
const app = document.getElementById('app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const enc = rel => rel.split('/').map(encodeURIComponent).join('/');
const PICKS = [['best', '最好'], ['ok', '一般'], ['drop', '不要']];
const pickName = p => (PICKS.find(x => x[0] === p) || [])[1] || '';
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
let LIB = null, FAV = new Set(), onlyNew = false, close = null;

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.timer); toast.timer = setTimeout(() => t.classList.remove('show'), 2200);
}
async function api(method, url, data) {
  let r;
  try { r = await fetch(url, { method, headers: data ? { 'Content-Type': 'application/json' } : {}, body: data ? JSON.stringify(data) : undefined }); }
  catch { throw new Error('无法连接，请确认电脑上的 ArtLoom 正在运行'); }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && url !== '/api/login') { loginPage(); throw new Error('请输入口令'); }
  if (!r.ok) throw new Error(j.error || '操作失败');
  return j;
}
async function load() { LIB = await api('GET', '/api/lan/library'); FAV = new Set(LIB.favorites); }

function loginPage() {
  close?.();
  app.innerHTML = `<form class="login"><h1>ArtLoom</h1><label class="muted" for="code">口令见电脑上 ArtLoom 的「设置」→「局域网访问」</label>
    <input id="code" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="one-time-code" aria-label="口令" required>
    <button>进入</button><p class="err" role="alert"></p></form>`;
  const f = app.querySelector('form');
  f.onsubmit = async e => {
    e.preventDefault();
    try { await api('POST', '/api/login', { code: f.querySelector('input').value }); await start(); }
    catch (err) { const p = app.querySelector('.err'); if (p) p.textContent = err.message; }
  };
  f.querySelector('input').focus();
}

const relOf = (r, x) => `${r.dir}/${x.file}`;
const fresh = x => !x.pick && x.score == null;
function homePage() {
  const cards = LIB.recipes.map(r => {
    const c = r.runs.find(x => x.id === r.cover) || r.runs.find(x => x.pick === 'best') || r.runs[r.runs.length - 1], n = r.runs.filter(fresh).length;
    return `<a class="card" href="#/r/${encodeURIComponent(r.id)}"><img src="/thumb/${esc(enc(relOf(r, c)))}" alt="" loading="lazy"><div><b>${esc(r.name)}</b><span class="muted">${r.runs.length} 张${n ? ` · 未挑选 ${n}` : ''}</span></div></a>`;
  }).join('');
  app.innerHTML = `<header class="bar"><h1>ArtLoom</h1><button class="btn" data-reload>刷新</button></header>${cards ? `<div class="cards">${cards}</div>` : '<p class="empty">暂无出图</p>'}`;
  app.querySelector('[data-reload]').onclick = () => load().then(render, e => toast(e.message));
}
function recipePage(r) {
  const list = r.runs.filter(x => !onlyNew || fresh(x)).slice().reverse();
  const groups = new Map();
  for (const x of list) { const k = x.version + (x.variant ? ' · ' + x.variant : ''); groups.set(k, [...(groups.get(k) || []), x]); }
  const order = [...groups.values()].flat();
  const cell = x => `<button class="cell ${x.pick === 'drop' ? 'drop' : ''}" data-i="${order.indexOf(x)}" aria-label="${esc(`${x.id} ${pickName(x.pick)}`)}"><img src="/thumb/${esc(enc(relOf(r, x)))}" alt="" loading="lazy">
    ${num(x.score) != null || x.pick ? `<span class="tag">${num(x.score) != null ? num(x.score) + ' 分' : pickName(x.pick)}</span>` : ''}${FAV.has(relOf(r, x)) ? '<span class="fav">♥</span>' : ''}</button>`;
  app.innerHTML = `<header class="bar"><a class="back" href="#/" aria-label="返回">‹</a><h1>${esc(r.name)}</h1><button class="btn ${onlyNew ? 'on' : ''}" aria-pressed="${onlyNew}" data-new>未挑选</button></header>
    ${[...groups].map(([k, xs]) => `<h2>${esc(k)} <span class="muted">${xs.length} 张</span></h2><div class="grid">${xs.map(cell).join('')}</div>`).join('') || '<p class="empty">没有未挑选的图</p>'}`;
  app.querySelector('[data-new]').onclick = () => { onlyNew = !onlyNew; render(); };
  app.querySelectorAll('[data-i]').forEach(b => { b.onclick = () => viewer(r, order, Number(b.dataset.i)); });
}

// 看大图：左右滑或点左右两侧换图；手机的返回键关掉它（多压一条历史）
function viewer(r, list, i) {
  const el = document.createElement('div');
  el.className = 'viewer'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true');
  document.body.append(el);
  document.body.style.overflow = 'hidden';
  history.pushState({ viewer: true }, '');
  let busy = false;
  const go = d => { if (list[i + d]) { i += d; paint(); } };
  const save = async (x, patch) => {
    if (busy) return false;
    busy = true;
    try {
      await api('PATCH', `/api/recipes/${encodeURIComponent(r.id)}/runs/${encodeURIComponent(x.id)}`, patch);
      // 一批里挑出第一张时，后台会把同批别的记成「一般」：重新读，照实显示
      await load();
      const now = LIB.recipes.find(z => z.id === r.id);
      if (now) for (const y of list) Object.assign(y, now.runs.find(z => z.id === y.id) || {});
      return true;
    } catch (e) { toast(e.message); return false; } finally { busy = false; }
  };
  const paint = () => {
    const x = list[i], rel = relOf(r, x), fav = FAV.has(rel), s = num(x.score);
    el.innerHTML = `<div class="top"><button data-x aria-label="关闭">✕</button><span>${i + 1} / ${list.length} · ${esc(x.version)} · ${esc(x.id)}${num(x.aiScore) != null ? ` · AI ${num(x.aiScore)} 分` : ''}</span>
        <button class="fav ${fav ? 'on' : ''}" data-fav aria-pressed="${fav}" aria-label="收藏">${fav ? '♥' : '♡'}</button></div>
      <div class="stage"><img src="/data/${esc(enc(rel))}" alt="" draggable="false"></div>
      <div class="rate">${PICKS.map(([k, n]) => `<button data-p="${k}" class="${x.pick === k ? 'on' : ''}" aria-pressed="${x.pick === k}">${n}</button>`).join('')}
        <select aria-label="评分"><option value="">评分</option>${Array.from({ length: 10 }, (_, n) => 10 - n).map(n => `<option ${s === n ? 'selected' : ''} value="${n}">${n} 分</option>`).join('')}${s != null && !(Number.isInteger(s) && s >= 1 && s <= 10) ? `<option selected value="${s}">${s} 分</option>` : ''}</select></div>`;
    if (list[i + 1]) new Image().src = '/data/' + enc(relOf(r, list[i + 1]));
    el.querySelector('[data-x]').onclick = () => history.back();
    el.querySelector('[data-fav]').onclick = async () => { try { await api('POST', '/api/favorites', { path: rel, on: !fav }); if (fav) FAV.delete(rel); else FAV.add(rel); if (list[i] === x) paint(); } catch (e) { toast(e.message); } };
    el.querySelectorAll('[data-p]').forEach(b => { b.onclick = async () => {
      const off = x.pick === b.dataset.p;
      if (!await save(x, { pick: off ? '' : b.dataset.p }) || list[i] !== x) return;
      if (!off && list[i + 1]) go(1); else { paint(); if (!off) toast('已是最后一张'); }
    }; });
    el.querySelector('select').onchange = async e => { await save(x, { score: e.target.value === '' ? null : Number(e.target.value) }); if (list[i] === x) paint(); };
    const st = el.querySelector('.stage');
    let from = null;
    st.ontouchstart = e => { from = e.touches.length === 1 && (window.visualViewport?.scale || 1) < 1.05 ? [e.touches[0].clientX, e.touches[0].clientY] : null; };
    st.ontouchend = e => {
      if (!from || e.touches.length) return;
      const dx = e.changedTouches[0].clientX - from[0], dy = e.changedTouches[0].clientY - from[1];
      from = null;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx < 0 ? 1 : -1);
    };
  };
  const keys = e => { if (e.key === 'ArrowLeft') go(-1); else if (e.key === 'ArrowRight') go(1); else if (e.key === 'Escape') history.back(); };
  addEventListener('keydown', keys);
  close = () => { close = null; removeEventListener('keydown', keys); el.remove(); document.body.style.overflow = ''; };
  paint();
}
addEventListener('popstate', () => { if (close) { close(); if (LIB) render(true); } });

let shown = null;
function render(keep) {
  if (!LIB) return;
  const y = scrollY, m = /^#\/r\/(.+)$/.exec(location.hash);
  let id = ''; try { id = m ? decodeURIComponent(m[1]) : ''; } catch { /* 地址坏了就回首页 */ }
  const r = LIB.recipes.find(x => x.id === id);
  if (r) recipePage(r); else homePage();
  scrollTo(0, keep === true || shown === id ? y : 0);
  shown = id;
}
addEventListener('hashchange', render);
async function start() { await load(); render(); }
start().catch(e => { if (!app.querySelector('.login')) app.innerHTML = `<p class="empty">${esc(e.message)}</p>`; });
