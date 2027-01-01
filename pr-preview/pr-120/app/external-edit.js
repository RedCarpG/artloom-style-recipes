// ArtLoom 前端 · 用外部软件打开出图（图片「⋯」菜单）：后台拷一份交给图片软件，回到页面时问一次有没有存过盘，存过就记成原图的后续。
// 设置里的「图片软件」也在这里。后台在 app/external-edit.mjs。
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

// ---- 设置里的「图片软件」 ----
const editorSectionHtml = d => `<div class="set-row"><h3 title="图片「⋯」菜单里「用外部软件打开」使用的程序。Windows 的系统默认通常是只能查看的「照片」，建议选择绘图软件">${cineIcon('brush')}图片软件</h3>
  ${!d ? '<span class="muted small">查询中…</span>' : d.missing ? `<span class="state-chip" data-state="bad" title="${esc(d.path)}">未找到</span>` : `<span class="small" title="${esc(d.path)}">${esc(d.name || '系统默认')}</span>`}
  <button type="button" class="btn" data-editor ${d ? '' : 'disabled'}>更换…</button></div>`;
async function bindEditorSection(still) {
  const el = document.getElementById('set-editor');
  const paint = d => {
    el.innerHTML = editorSectionHtml(d);
    el.querySelector('[data-editor]').onclick = async () => {
      const own = d.path && !d.found.some(e => e.path === d.path);
      const opt = (v, name, on) => `<option value="${esc(v)}" ${on ? 'selected' : ''}>${esc(name)}</option>`;
      const f = await askForm('图片软件', `<label>程序<select name="pick">${opt('', '系统默认', !d.path)}${d.found.map(e => opt(e.path, e.name, e.path === d.path)).join('')}${opt('own', '其他程序…', own)}</select></label>
        <label data-own>程序的完整路径<input type="text" name="path" value="${esc(own ? d.path : '')}" autocomplete="off" spellcheck="false"></label>`, form => {
        const sel = form.querySelector('select'), box = form.querySelector('[data-own]');
        (sel.onchange = () => { box.hidden = sel.value !== 'own'; })();
      });
      if (!f) return;
      const p = f.get('pick') === 'own' ? f.get('path') : f.get('pick');
      if (f.get('pick') === 'own' && !String(p).trim()) return toast('未填写程序路径');
      try { paint(await api('POST', '/api/image-editor', { path: p })); toast('已保存'); } catch (e) { toast(e.message); }
    };
  };
  const d = await api('GET', '/api/image-editor').catch(() => null);
  if (!still() || !el.isConnected) return;
  if (d) paint(d); else el.remove(); // 旧后台没有这个接口
}
