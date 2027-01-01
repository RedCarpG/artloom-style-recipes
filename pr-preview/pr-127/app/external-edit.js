// ArtLoom 前端 · 用外部软件打开出图（图片「⋯」菜单）：后台拷一份交给图片软件，回到页面时问一次有没有存过盘，存过就记成原图的后续。
// 用外部软件打开 3D 模型、设置里的「图片软件」「3D 查看软件」也在这里。后台在 app/external-edit.mjs、app/open-model.mjs。
'use strict';

// 用过才在回到窗口时去问：记在这个浏览器里，两周内（后台只留两周）有效
const EXT_KEY = 'extEditAt', EXT_KEEP = 14 * 864e5;
const extPending = () => { try { return Date.now() - Number(localStorage.getItem(EXT_KEY) || 0) < EXT_KEEP; } catch { return true; } };

async function openExternal(run) {
  try {
    const d = await api('POST', `/api/recipes/${encodeURIComponent(run.r.id)}/runs/${encodeURIComponent(run.x.id)}/open-external`);
    try { localStorage.setItem(EXT_KEY, String(Date.now())); } catch { /* 存不了就每次都问 */ }
    toast(`已用${d.editor}打开，保存后返回此页即可存入`);
  } catch (e) { toast(e.message); }
}

let extChecking = false;
async function checkExternal() {
  if (DEMO || extChecking || !extPending()) return;
  extChecking = true;
  try {
    const { imported, problems } = await api('POST', '/api/edits/check');
    if (imported.length) {
      await load();
      // 开着窗口（看大图、填表单）时不重画，关掉再刷新
      if (modal.open || viewerLayer.open) viewerDirty = true;
      else { const y = scrollY; render(); scrollTo(0, y); }
      const [a] = imported;
      toast(imported.length > 1 ? `已存入 ${imported.length} 张外部编辑的图` : a.updated ? `已更新 ${a.child}（从 ${a.run} 改来）` : `已存为 ${a.child}（从 ${a.run} 改来），原图未改动`);
    }
    if (problems.length) toast('外部编辑的图未能存入：' + problems[0]);
  } catch { /* 后台没开、旧版后台：下次再问 */ }
  finally { extChecking = false; }
}
window.addEventListener('focus', checkExternal);
checkExternal();

// ---- 用外部软件打开 3D 模型（作品、角色定稿旁边的「打开」）：只传编号，后台（app/open-model.mjs）找文件、启动设置里的「3D 查看软件」 ----
let opening3d = false; // 没选程序时要先问 Windows 有没有默认程序，得等一两秒：先说一声，重复点不算
async function openModel3d(id) {
  if (opening3d) return;
  opening3d = true; toast('正在打开…');
  const open = () => api('POST', '/api/models3d/open', { id });
  try {
    let r = await open();
    // 系统默认打不开、选过的程序没了：当场选一个，选好接着打开
    if (r.choose) { if (!await pickExtApp('set-viewer3d', await api('GET', EXT_APPS['set-viewer3d'].url), r.choose)) return; r = await open(); }
    toast(r.viewer ? `已用${r.viewer}打开` : r.choose);
  } catch (e) { toast(e.message); } finally { opening3d = false; }
}
const open3dBtn = (id, cls = 'class="btn"') => id ? `<button type="button" ${cls} data-open3d="${esc(id)}" title="用外部软件打开，在设置的「3D 查看软件」中选择">打开</button>` : '';

// ---- 设置里的「图片软件」「3D 查看软件」 ----
const EXT_APPS = {
  'set-editor': { name: '图片软件', url: '/api/image-editor', icon: 'brush', tip: '图片「⋯」菜单里「用外部软件打开」使用的程序。Windows 的系统默认通常是只能查看的「照片」，建议选择绘图软件' },
  'set-viewer3d': { name: '3D 查看软件', url: '/api/model-viewer', icon: '3d', tip: '3D 模型旁「打开」使用的程序，需支持 GLB、VRM' },
};
const extAppHtml = (id, d = null) => { const a = EXT_APPS[id]; return `<div class="set-row"><h3 title="${a.tip}">${cineIcon(a.icon)}${a.name}</h3>
  ${!d ? '<span class="muted small">查询中…</span>' : d.missing ? `<span class="state-chip" data-state="bad" title="${esc(d.path)}">未找到</span>` : `<span class="small" title="${esc(d.path)}">${esc(d.name || '系统默认')}</span>`}
  <button type="button" class="btn" data-editor ${d ? '' : 'disabled'}>更换…</button></div>`; };
// 选一个程序并存下，返回新的设置；取消、没存成返回 null。why：因为系统默认打不开才弹出来的，写明原因，不再列「系统默认」
async function pickExtApp(id, d, why = '') {
  const { name, url } = EXT_APPS[id], own = d.path && !d.missing && !d.found.some(e => e.path === d.path) ? [{ path: d.path, name: d.name }] : [];
  const opt = (v, text, on) => `<option value="${esc(v)}" ${on ? 'selected' : ''}>${esc(text)}</option>`, list = [...own, ...d.found];
  const f = await askForm(name, `${why ? `<p class="small">${esc(why)}，请选择一个程序。</p>` : ''}<label>程序<select name="pick">${!why ? opt('', '系统默认', !d.path) : list.length ? '' : opt('', '请选择', true)}${list.map(e => opt(e.path, e.name, e.path === d.path)).join('')}${opt('own', '其他程序…')}</select></label>
    <label data-own hidden>程序的完整路径<input type="text" name="path" autocomplete="off" spellcheck="false"></label>`, form => {
    const sel = form.pick, box = form.querySelector('[data-own]'), ok = form.querySelector('button[value=ok]');
    let was = sel.value;
    // 「其他程序…」：弹出系统的选择文件窗口，选好的直接进列表；弹不了的系统才显示路径框
    sel.onchange = async () => {
      box.hidden = true;
      if (sel.value !== 'own') { was = sel.value; return; }
      sel.disabled = ok.disabled = true;
      const r = await api('POST', '/api/pick-program').catch(e => { toast(e.message); return {}; });
      sel.disabled = ok.disabled = false;
      if (r.unsupported) { box.hidden = false; form.path.focus(); return; }
      if (r.path && ![...sel.options].some(o => o.value === r.path)) sel.lastElementChild.before(new Option(r.path.split(/[\\/]/).pop().replace(/\.exe$/i, ''), r.path));
      sel.value = was = r.path || was;
    };
  }, why ? '保存并打开' : '保存');
  if (!f) return null;
  const p = f.get('pick') === 'own' ? String(f.get('path')).trim() : f.get('pick');
  if (!p && (why || f.get('pick') === 'own')) { toast('尚未选择程序'); return null; }
  try { return await api('POST', url, { path: p }); } catch (e) { toast(e.message); return null; }
}
async function bindExtApp(id, still) {
  const el = document.getElementById(id), { url } = EXT_APPS[id];
  const paint = d => {
    el.innerHTML = extAppHtml(id, d);
    el.querySelector('[data-editor]').onclick = async () => { const n = await pickExtApp(id, d); if (n) { paint(n); toast('已保存'); } };
  };
  const d = await api('GET', url).catch(() => null);
  if (!still() || !el.isConnected) return;
  if (d) paint(d); else el.remove(); // 旧后台没有这个接口
}
