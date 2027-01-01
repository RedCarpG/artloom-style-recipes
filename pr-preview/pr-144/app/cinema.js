// ArtLoom 前端 ·「放映」样式的共用件，全站都用。样式在 cinema.css，方向见 docs/DESIGN.md。
// 图标 cineIcon、比例框 ratioBox、把下拉框变成看得见的选项 pickTiles、从图里取主色 cineTone、侧面板开合 cinePanel。
// 普通脚本（不是模块），排在 lists.js 前面；加载顺序见 index.html。
'use strict';

const CINE_PATHS = {
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="m4 18 5.5-5 3.5 3 3-2.5 4.5 4"/>',
  video: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3z"/>',
  '3d': '<path d="m12 3 8 4.500v9L12 21l-8-4.500v-9zM4 7.500l8 4.5 8-4.500M12 12v9"/>',
  chip: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/>',
  cloud: '<path d="M7 18a4 4 0 0 1-.5-8A6 6 0 0 1 18 9.500a4.3 4.3 0 0 1-.5 8.500z"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.500c5 5 5 12 0 17c-5-5-5-12 0-17"/>',
  tune: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  filter: '<path d="M4 5h16l-6 8v6l-4-2v-4z"/>', x: '<path d="m6 6 12 12M18 6 6 18"/>', right: '<path d="m10 6 6 6-6 6"/>', left: '<path d="m14 6-6 6 6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>', up: '<path d="M12 19V5M6 11l6-6 6 6"/>', coin: '<circle cx="12" cy="12" r="8.5"/><path d="m12 8 4 4-4 4-4-4z"/>', out: '<path d="M9 5H5v14h14v-4M13 5h6v6M19 5l-8 8"/>', clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.500V12l3 2"/>',
  heart: '<path d="M12 20S4 15 4 9.300A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 8 2.300C20 15 12 20 12 20z"/>', redo: '<path d="M19 12a7 7 0 1 1-2.2-5M19 3v4.500h-4.5"/>', hide: '<path d="M4 4l16 16M10 6.200A9 9 0 0 1 21 12a14 14 0 0 1-2.5 3.200M6 7.500A14 14 0 0 0 3 12c2.5 4.5 7 7 12 5.3"/>',
  check: '<path d="m5 12.500 4.5 4.5L19 7.500"/>', star: '<path d="m12 4 2.5 5.200 5.700.700-4.200 3.900 1.100 5.600L12 16.600l-5.100 2.800L8 13.800 3.800 9.900l5.700-.700z"/>', folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2.500h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>', chat: '<path d="M4 5h16v11H10l-4 4v-4H4z"/>', bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.500h4"/>',
  clay: '<circle cx="12" cy="12" r="8.5"/><path fill="currentColor" stroke="none" d="M17.500 5.600A8.500 8.500 0 1 1 5.600 17.500 10 10 0 0 0 17.500 5.600z"/>',
  eye: '<path d="M2.5 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z"/><circle cx="12" cy="12" r="2.800"/>',
  play: '<path d="M8 5.500v13l10.500-6.500z"/>', pause: '<path d="M9 6v12M15 6v12"/>',
  phone: '<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 18h2"/>', brush: '<path d="M20 4 10.5 13.500M9 13a3.500 3.500 0 0 0-3.500 3.500c0 1.500-1 2.500-2 3 3 1 8 .5 8-3.500A3 3 0 0 0 9 13z"/>', desk: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M9 20h6M12 16v4"/>', box: '<path d="M4 8h16v11H4zM3 5h18v3H3zM10 12h4"/>', layers: '<path d="m12 4 8.500 4.500L12 13 3.500 8.500zM4 13l8 4.300 8-4.300"/>',
  who: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/>', plus: '<path d="M12 5v14M5 12h14"/>', find: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>', card: '<rect x="4" y="5" width="11" height="15" rx="2"/><path d="m9 5 1-2 10 3-3 12-2 .5"/>',
};
const cineIcon = (n, size = 20) => `<svg class="ci" viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true">${CINE_PATHS[n] || ''}</svg>`;
// 空的、找不到的、没装好的：一个大图标、一句标题、怎么办、按钮
const emptyHtml = (icon, title, text = '', acts = '') => `<div class="empty-state">${cineIcon(icon, 56)}<b>${title}</b>${text ? `<p>${text}</p>` : ''}${acts ? `<div class="acts">${acts}</div>` : ''}</div>`;
// 详情页（配方、角色、风格、模型）顶上的大图：铺满页宽、往下淡进背景。竖图靠右整张露出来，后面垫一层模糊的
const heroHtml = src => src ? `<div class="hero" aria-hidden="true"><img class="hero-blur" src="${thumbOf(src)}" alt=""><img class="hero-img" src="${src}" alt=""></div>` : '';
function bindHero() {
  const box = view.querySelector('.hero'), img = box?.querySelector('.hero-img');
  if (img) { const fit = () => { box.classList.toggle('tall', img.naturalWidth < img.naturalHeight * 1.25); box.classList.add('ready'); }; if (img.complete && img.naturalWidth) fit(); else img.onload = fit; img.onerror = () => box.remove(); }
  view.querySelectorAll('.rhead:not(.rhead-card), .page-toc').forEach(cineStick);
}
// 贴在顶栏下面的一行：没贴住时透明（大图透出来），贴住了才有底色
function cineStick(el) {
  const mark = document.createElement('i'); mark.className = 'stick-mark';
  el.before(mark);
  new IntersectionObserver(([e]) => {
    el.classList.toggle('stuck', !e.isIntersecting && e.boundingClientRect.top < 100);
    view.querySelector(':scope > .recipe-body, :scope > .split')?.style.setProperty('--vbar', el.offsetHeight + 'px'); // 贴住时矮一点，下面贴顶的跟着
  }, { rootMargin: '-60px 0px 0px' }).observe(mark);
}
// 比例画成框：长边 max 像素
function ratioBox(r, max = 22) {
  const [a, b] = String(r).split(':').map(Number), k = max / Math.max(a, b);
  return a > 0 && b > 0 ? `<i class="ratio-box" style="width:${Math.max(6, Math.round(a * k))}px;height:${Math.max(6, Math.round(b * k))}px"></i>` : '';
}
const cineWide = () => innerWidth >= 900;

// 把一个下拉框变成一组看得见的选项。下拉框留在原处（看不见、键盘不停在上面），值和 onchange 还归它，原来的逻辑不用改。
// draw(option) 返回这一项画什么；title 是小标题；more：只显示前几项，其余点开
function pickTiles(sel, { title, cls = '', draw }) {
  if (!sel) return;
  const from = sel.closest('label'), box = document.createElement('div'), name = title || sel.getAttribute('aria-label') || '';
  box.className = `opts ${cls}`;
  box.innerHTML = `${name ? `<h3>${esc(name)}</h3>` : ''}<div class="opts-list" role="group" aria-label="${esc(name)}"></div>`;
  (from || sel).replaceWith(box);
  box.append(sel);
  sel.classList.add('vh'); sel.tabIndex = -1; sel.setAttribute('aria-hidden', 'true');
  const list = box.querySelector('.opts-list');
  const paint = () => {
    let group = null;
    list.innerHTML = [...sel.options].map(o => {
      const g = o.parentElement.tagName === 'OPTGROUP' ? o.parentElement.label : '', head = g && g !== group ? `<span class="opts-group">${esc(g)}</span>` : '';
      group = g;
      return `${head}<button type="button" data-opt="${esc(o.value)}" aria-pressed="${o.selected}" ${sel.disabled ? 'disabled' : ''} title="${esc(o.textContent.trim())}">${draw(o)}</button>`;
    }).join('');
  };
  paint();
  list.onclick = e => {
    const b = e.target.closest('[data-opt]');
    if (!b || sel.value === b.dataset.opt) return;
    const key = sel.getAttributeNames().find(a => a.startsWith('data-')), v = b.dataset.opt;
    sel.value = v; paint();
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    // 改完多半重画了：键盘焦点回到同一项上
    requestAnimationFrame(() => document.querySelector(`.opts:has(> [${key}]) [data-opt="${CSS.escape(v)}"]`)?.focus({ preventScroll: true }));
  };
  return box;
}

// 一张图的主色（按钮用）：取鲜艳的像素平均，再提亮到能压深色字。取不到返回 ''
const cineTones = new Map();
function cineTone(src) {
  if (!src) return Promise.resolve('');
  if (!cineTones.has(src)) cineTones.set(src, (async () => {
    try {
      const im = new Image(); im.src = src; await im.decode();
      const c = Object.assign(document.createElement('canvas'), { width: 24, height: 24 }), g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(im, 0, 0, 24, 24);
      const d = g.getImageData(0, 0, 24, 24).data, sum = [0, 0, 0]; let w = 0;
      for (let i = 0; i < d.length; i += 4) { const k = ((Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2])) / 255) ** 2 + 0.001; w += k; for (let j = 0; j < 3; j++) sum[j] += d[i + j] * k; }
      const v = sum.map(x => x / w), k = 225 / Math.max(1, ...v);
      return `rgb(${v.map(x => Math.round(Math.min(255, x * k * 0.75 + 64))).join(' ')})`;
    } catch { return ''; }
  })());
  return cineTones.get(src);
}

// 侧面板（创作页的设置、作品页的筛选）：宽屏停在右边、记住开合；窄屏从底部升起，每次进来是收着的
const CINE_PANEL = 'artloom.panel.';
const cinePanelOpen = (key, min = 900) => { if (innerWidth < 900) return false; try { const v = localStorage.getItem(CINE_PANEL + key); return v ? v === '1' : innerWidth >= min; } catch { return innerWidth >= min; } };
function cinePanel(root, key, on) {
  const was = root.classList.contains('pane');
  root.classList.toggle('pane', on);
  // 作品页宽屏：面板从右边滑进来（别的开合动画在 cinema.css）。只在点开时动，重画不动
  if (on && !was && cineWide() && key === 'works' && !matchMedia('(prefers-reduced-motion: reduce)').matches) root.querySelector('.pane-box').animate([{ transform: 'translateX(48px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 260, easing: 'cubic-bezier(.2, .7, .2, 1)' });
  root.querySelectorAll('[data-pane=""]').forEach(b => b.setAttribute('aria-expanded', on));
  if (cineWide()) try { localStorage.setItem(CINE_PANEL + key, on ? '1' : '0'); } catch { /* 不记 */ }
}
const cinePanelHtml = (id, title, body, foot = '') => `<button type="button" class="pane-shade" data-paneclose tabindex="-1" aria-label="收起${title}"></button><aside class="pane-box" id="${id}" aria-label="${title}"><header><h2>${title}</h2><button type="button" class="cine-btn" data-paneclose title="收起" aria-label="收起${title}">${cineIcon('x')}</button></header><div class="pane-body">${body}</div>${foot ? `<footer>${foot}</footer>` : ''}</aside>`;
// 左右划：手指横着划过 50 像素，且横向明显多于纵向
function cineSwipe(el, go) {
  let at = null;
  el.addEventListener('touchstart', e => { at = e.touches.length === 1 && !e.target.closest('textarea, input, video, model-viewer, vrm-view, .swipe-skip') ? [e.touches[0].clientX, e.touches[0].clientY] : null; }, { passive: true });
  el.addEventListener('touchend', e => {
    if (!at) return;
    const dx = e.changedTouches[0].clientX - at[0], dy = e.changedTouches[0].clientY - at[1]; at = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.6) go(dx < 0 ? 1 : -1);
  });
}
