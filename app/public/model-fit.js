// ArtLoom 前端 · 模型页的「适合这台电脑」：按本机显卡、显存、内存给精选清单里的模型标「流畅 / 能跑 / 跑不动」，挑推荐的量化。
// 判断在后台（app/model-fit.mjs，GET /api/model-fit），这里只画。fitChip 也给 Civitai 页（civitai.js）用，两边同一个样子。
// 普通脚本（不是模块），和别的前端文件共用全局；加载顺序见 index.html。
'use strict';

const FIT_WORD = { smooth: '流畅', runs: '能跑', no: '跑不动', unknown: '不知道' };
const FIT_STATE = { smooth: 'on', runs: 'busy', no: 'bad', unknown: '' };
// 小标：流畅（绿）/ 能跑（黄）/ 跑不动（红），原因进悬停
function fitChip(fit, extra = '') {
  if (!fit) return '';
  const why = fit.reasons?.length ? fit.reasons.join('；') : '显存、内存都够';
  return `<span class="state-chip fit-chip" data-state="${FIT_STATE[fit.status] || ''}" title="${esc(why + (extra ? '。' + extra : ''))}">${FIT_WORD[fit.status] || fit.status}</span>`;
}
const fmtSecs = s => s == null ? '' : s < 90 ? `${s} 秒` : s < 5400 ? `${Math.round(s / 60)} 分钟` : `${(s / 3600).toFixed(1)} 小时`;
const gbOf = b => b ? `${(b / 2 ** 30).toFixed(b >= 10 * 2 ** 30 ? 0 : 1)} GB` : '?';

const fit = { r: null, err: '', busy: false, sel: {}, open: new Set(), showAll: false,
  use: (() => { try { return localStorage.getItem('fitUse') || ''; } catch { return ''; } })() };

async function loadModelFit(fresh = false) {
  if (fit.busy) return;
  fit.busy = true; paintModelFit();
  try { fit.r = await api('GET', '/api/model-fit' + (fresh ? '?fresh=1' : '')); fit.err = ''; }
  catch (e) { fit.err = e.message; }
  fit.busy = false; paintModelFit();
}

// 硬件那一行：显卡 · 显存 · 内存 · 硬盘；从哪读的、什么时候读的进悬停
const HW_VIA = { 'nvidia-smi': ' nvidia-smi ', registry: ' Windows 注册表', macos: ' macOS 系统信息', comfyui: ' ComfyUI ' };
function fitHwHtml(r) {
  const h = r.hw, when = h.at ? new Date(h.at).toLocaleString() : '';
  const tip = r.manual ? '手填的' : [
    `从${HW_VIA[h.via] || '系统'}读的${when ? `（${when}）` : ''}，点 ↻ 重读`,
    h.unified ? '统一内存：显存按内存的 3/4 算' : '',
    h.shared ? '核显用的是内存，没有独立显存' : '',
    h.comfyVram ? `ComfyUI 报的显存是 ${gbOf(h.comfyVram)}，以系统读到的为准` : '',
  ].filter(Boolean).join('。');
  if (!h.vram && !h.shared) return `<span class="state-chip" data-state="bad" title="系统里没读到显卡和显存：点「手填…」填一下">没读到显卡</span>`;
  const parts = [h.gpu ? h.gpu + (h.shared ? '（核显）' : '') : (r.manual ? '' : '显卡'), h.vram ? `显存 ${gbOf(h.vram)}` : '', h.ram ? `内存 ${gbOf(h.ram)}` : '', h.diskFree != null ? `硬盘剩 ${gbOf(h.diskFree)}` : ''].filter(Boolean);
  return `<span class="fit-hw small" title="${esc(tip)}">${esc(parts.join(' · '))}</span>`;
}

function fitRowHtml(m) {
  const i = fit.sel[m.id] ?? Math.max(0, m.rec), q = m.quants[i] || m.quants[0], f = q.fit, key = m.id, open = fit.open.has(key);
  const files = [{ name: `主模型 ${q.label}`, bytes: q.bytes * (q.copies || 1), installed: q.installed, folder: q.folder, file: q.file }, ...m.extras];
  const total = files.reduce((a, x) => a + (Number(x.bytes) || 0), 0);
  const sizeTip = files.map(x => `${x.name} ${gbOf(x.bytes)}`).join(' + ');
  const speed = q.secs == null ? '' : `约 ${fmtSecs(q.secs)}${m.unit === '段' ? ' / 段' : ''}`;
  const measured = q.installed && m.measured;
  const act = q.installed
    ? (m.missingExtras ? `<span class="state-chip" data-state="bad" title="主模型在，配套的文本编码器、VAE 缺 ${m.missingExtras} 个：展开看是哪几个">缺配套</span>` : `<span class="state-chip" data-state="on" title="本机 ComfyUI 里有">已装</span>`)
    : m.installed ? `<span class="state-chip" data-state="on" title="本机装的是 ${esc(m.installed)}">已装 ${esc(m.installed)}</span>`
    : q.source ? `<a class="small" href="${esc(q.source)}" target="_blank" rel="noopener" title="去下载页：${esc(q.file || '')} 放进 ComfyUI 的 models/${esc(q.folder || '')}；配套文件展开看">下载 ↗</a>` : '';
  const opt = (x, k) => `<option value="${k}" ${k === i ? 'selected' : ''}>${esc(x.label)} · ${gbOf(x.bytes * (x.copies || 1))}${x.fit.status === 'unknown' ? '' : ' · ' + FIT_WORD[x.fit.status]}${k === m.rec ? '（推荐）' : ''}</option>`;
  const li = (x, extra = '') => `<li>${x.installed === true ? '<span class="tag ok">在</span>' : x.installed === false ? '<span class="tag">没装</span>' : ''} ${esc(x.name)} <span class="muted">${gbOf(x.bytes)}${x.approx ? '（约）' : ''}${x.file ? ` · ${esc(x.file)}` : ''}${x.folder ? ` → models/${esc(x.folder)}` : ''}</span>${extra}</li>`;
  return `<div class="fit-row">
    <button type="button" class="mf-toggle fit-name" data-fitrow="${esc(key)}" aria-expanded="${open}" title="${open ? '收起' : '展开看原因、包含的文件、许可'}"><span class="mf-caret">${open ? '▾' : '▸'}</span>
      <span class="fit-title" title="${esc([m.note, m.license].filter(Boolean).join('。'))}"><b>${esc(m.name)}</b><span class="muted small">${esc([m.licenseShort, m.note].filter(Boolean).join(' · '))}</span></span></button>
    <span class="muted small fit-date">${esc(m.released || '')}</span>
    ${fitChip(f)}
    <span class="small muted fit-why" title="${esc(f.reasons.join('；'))}">${f.status === 'unknown' ? '' : esc(f.reasons[0] || '')}</span>
    ${m.quants.length > 1 ? `<select class="fit-quant" data-fitq="${esc(key)}" aria-label="量化版本" title="量化越小越省显存，画质掉一点；推荐的是这台电脑上最合适的">${m.quants.map(opt).join('')}</select>` : `<span class="small fit-quant" title="只有这一个版本">${esc(q.label)}</span>`}
    <span class="small fit-size" title="${esc(sizeTip)}">${gbOf(total)}</span>
    <span class="small fit-speed" title="${measured ? `出图记录实测：最近 ${m.measured.n} 单每${m.unit || '张'}的中位数` : '没实测：按参数量、量化、放内存多少和显卡估的'}">${esc(speed)}${speed && !measured ? ' <span class="muted">估</span>' : ''}</span>
    <span class="fit-act">${act}</span>
  </div>
  ${open ? `<div class="mf-more small">
    <div><b>判断</b> ${f.reasons.length ? esc(f.reasons.join('；')) : '显存、内存都够'}。出图时显卡里约要 ${gbOf(f.need.vram)}，全部文件 ${gbOf(f.need.total)}${f.download ? `，还要下 ${gbOf(f.download)}` : ''}。</div>
    <div><b>包含</b></div><ul class="list">${li(files[0], q.source ? ` <a href="${esc(q.source)}" target="_blank" rel="noopener">下载页 ↗</a>` : '')}${m.extras.map(x => li(x)).join('')}</ul>
    ${m.recipes ? `<div><b>适合</b> ${esc(m.recipes)}</div>` : ''}
    ${m.needs?.length ? `<div><b>要装的插件</b> ${esc(m.needs.join('、'))}</div>` : ''}
    <div><b>许可</b> ${esc(m.license || '没写')}</div>
    ${m._from === 'data' ? '<div class="muted">这条在数据文件夹的 model-catalog.json</div>' : ''}</div>` : ''}`;
}

function paintModelFit() {
  paintModelSums(); // models.js
  const el = document.getElementById('model-fit');
  if (!el) return;
  const r = fit.r;
  const open = panelOpen.has('fit');
  // 收起时标题行只给个数：流畅几个、能跑几个
  const count = st => r ? r.models.filter(m => m.status === st).length : 0;
  const sum = open ? '' : !r ? (fit.err ? `<span class="state-chip" data-state="bad" title="${esc(fit.err)}">查不到</span>` : '') : [['smooth', 'on'], ['runs', 'busy']].filter(([k]) => count(k)).map(([k, s]) => `<span class="state-chip" data-state="${s}">${FIT_WORD[k]} ${count(k)}</span>`).join(' ');
  const head = `<div class="panel-head"><h2>${panelToggleHtml('fit', '适合这台电脑', '按 app/defaults/model-catalog.json 里的精选清单，看哪些模型这台电脑跑得动；量化下拉里标了推荐的')} ${r ? fitHwHtml(r) : ''} ${sum}</h2>
    <span class="set-acts"><button class="btn small-btn" data-fithw title="显卡、显存读不到，或想看换一张卡会怎样">${r?.manual ? '改硬件…' : '手填…'}</button>
      <button class="icon-link${fit.busy ? ' spin' : ''}" data-fitre title="重新读硬件、重新扫本机文件">↻</button></span></div>`;
  if (!r || !open) { el.innerHTML = head + (!open ? '' : fit.err ? `<p class="warn small">${esc(fit.err)}</p>` : '<p class="muted small">读取中…</p>'); bindFit(el); return; }
  const uses = Object.entries(r.uses);
  const inUse = r.models.filter(m => !fit.use || m.uses.includes(fit.use));
  const rank = { smooth: 0, runs: 1, unknown: 2, no: 3 };
  const sorted = inUse.slice().sort((a, b) => rank[a.status] - rank[b.status]);
  const hidden = fit.showAll ? [] : sorted.filter(m => m.status === 'no');
  const shown = sorted.filter(m => !hidden.includes(m));
  el.innerHTML = head + `<div class="fit-uses" role="group" aria-label="按用途">${[['', '全部'], ...uses].map(([k, v]) => `<button class="btn small-btn${fit.use === k ? ' primary' : ''}" data-fituse="${k}">${esc(v)}</button>`).join('')}</div>
    ${shown.map(fitRowHtml).join('') || '<p class="muted small">这一类没有这台电脑能跑的。</p>'}
    ${hidden.length ? `<p class="small fit-more"><button data-fitall>还有 ${hidden.length} 个跑不动的</button> <span class="muted">${esc(hidden.map(m => m.name).join('、'))}</span></p>`
      : fit.showAll && sorted.some(m => m.status === 'no') ? '<p class="small fit-more"><button data-fitall>收起跑不动的</button></p>' : ''}`;
  bindFit(el);
}
function bindFit(el) {
  bindPanelToggle(el, 'fit', paintModelFit);
  el.querySelector('[data-fitre]')?.addEventListener('click', () => loadModelFit(true));
  el.querySelector('[data-fithw]')?.addEventListener('click', askHardware);
  el.querySelectorAll('[data-fituse]').forEach(b => b.onclick = () => { fit.use = b.dataset.fituse; try { localStorage.setItem('fitUse', fit.use); } catch { /* 存不了就算了 */ } paintModelFit(); });
  el.querySelector('[data-fitall]')?.addEventListener('click', () => { fit.showAll = !fit.showAll; paintModelFit(); });
  el.querySelectorAll('[data-fitrow]').forEach(b => b.onclick = () => { const k = b.dataset.fitrow; fit.open.has(k) ? fit.open.delete(k) : fit.open.add(k); paintModelFit(); });
  el.querySelectorAll('[data-fitq]').forEach(s => s.onchange = () => { fit.sel[s.dataset.fitq] = +s.value; paintModelFit(); });
}
async function askHardware() {
  const h = fit.r?.hw || {}, g = b => b ? Math.round(b / 2 ** 30) : '';
  const v = await askForm('手填硬件', `<p class="muted small">读不到显卡，或想看换一张卡会怎样。都清空就改回自动读。</p>
    <label>显存（GB）<input name="vramGB" type="number" min="0" max="512" step="1" value="${g(h.vram)}"></label>
    <label>内存（GB）<input name="ramGB" type="number" min="0" max="4096" step="1" value="${fit.r?.manual ? g(h.ram) : ''}" placeholder="不填用这台电脑的"></label>`);
  if (!v) return;
  try { await api('POST', '/api/model-fit/hardware', { vramGB: Number(v.get('vramGB')) || 0, ramGB: Number(v.get('ramGB')) || 0 }); toast('记下了'); }
  catch (e) { return toast(e.message); }
  fit.r = null; loadModelFit(true);
}
