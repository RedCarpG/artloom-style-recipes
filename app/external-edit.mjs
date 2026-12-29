// 用外部软件打开出图：拷一份给图片软件改，存盘后回到 ArtLoom 就记成原图的后续（op: 'external'），原图不动。
// 一次打开 = 一个文件夹 <数据文件夹>/.chat/edits/<随机>/（不进 git）：拷出来的图 + session.json。
// 不盯着文件，页面回到前台时问一次（POST /api/edits/check）：内容变了就收。
// 同一次打开里反复存盘，更新同一条后续；那条已经挑过、打过分、又被接着改过，就另记一条，不盖掉用户评过的图。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { DATA, IMAGE_EXT, inside, readJson, readSettings, updateSettings, writeJsonAtomic } from './paths.mjs';
import { safeName } from './cards.mjs';
import { nextRunId, recipePath } from './recipes.mjs';
import { today, withRecipeLock } from './convert.mjs';
import { body, imageDims } from './http.mjs';
import { findRun } from './ops.mjs';
import { routes } from './routes.mjs';

const EDITS = path.join(DATA, '.chat', 'edits');
const KEEP_DAYS = 14;
const sha = buf => crypto.createHash('sha1').update(buf).digest('hex');

// ---- 用哪个软件 ----
// 常见图片软件的安装位置（Windows），* 是版本号那一段。只列真的装着的
const KNOWN = [['Krita', 'Krita (x64)/bin/krita.exe'], ['Photoshop', 'Adobe/Adobe Photoshop*/Photoshop.exe'], ['CLIP STUDIO PAINT', 'CELSYS/CLIP STUDIO */CLIP STUDIO PAINT/CLIPStudioPaint.exe'],
  ['GIMP', 'GIMP */bin/gimp-*.exe'], ['Aseprite', 'Aseprite/Aseprite.exe'], ['Aseprite', 'Steam/steamapps/common/Aseprite/Aseprite.exe'], ['Paint.NET', 'paint.net/paintdotnet.exe'], ['SAI', 'PaintToolSAI*/sai*.exe']];
export function findEditors(roots) {
  const out = [];
  for (const root of roots) for (const [name, pat] of KNOWN) {
    let at = [root];
    for (const seg of pat.split('/')) {
      if (!seg.includes('*')) { at = at.map(d => path.join(d, seg)); continue; }
      const re = new RegExp('^' + seg.split('*').map(s => s.replace(/[.\\+?^${}()|[\]]/g, '\\$&')).join('.*') + '$', 'i');
      at = at.flatMap(d => { try { return fs.readdirSync(d).filter(n => re.test(n)).map(n => path.join(d, n)); } catch { return []; } });
    }
    const hit = at.filter(p => fs.existsSync(p)).sort().pop();
    if (hit && !out.some(e => e.name === name)) out.push({ name, path: hit });
  }
  return out;
}
const programRoots = () => process.platform === 'win32' ? [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')].filter(Boolean) : [];
export function editorView() {
  const own = readSettings().imageEditor || '', found = findEditors(programRoots());
  return { path: own, name: own ? found.find(e => e.path === own)?.name || path.basename(own).replace(/\.(exe|app)$/i, '') : '', missing: !!own && !fs.existsSync(own), found };
}
export function setEditor(p) {
  const s = String(p || '').trim().replace(/^"(.*)"$/, '$1');
  if (s) {
    if (!path.isAbsolute(s) || !fs.existsSync(s)) throw new Error('找不到此程序，请填写完整路径');
    // 直接当程序启动：只收程序本身，脚本、文档不收
    if (process.platform === 'win32' ? !/\.exe$/i.test(s) : fs.statSync(s).isDirectory() && !/\.app$/.test(s)) throw new Error('请选择图片软件的程序文件' + (process.platform === 'win32' ? '（.exe）' : ''));
  }
  updateSettings(x => { if (s) x.imageEditor = s; else delete x.imageEditor; });
  return editorView();
}
function launch(file) {
  const ed = editorView();
  if (ed.missing) throw new Error('设置中的图片软件已不存在，请在「设置」中重新选择：' + ed.path);
  // 没选就交给系统：Windows 是看图默认用的那个程序
  const [cmd, args] = ed.path ? (process.platform === 'darwin' && /\.app$/.test(ed.path) ? ['open', ['-a', ed.path, file]] : [ed.path, [file]])
    : process.platform === 'win32' ? ['explorer.exe', [file]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [file]];
  return new Promise((resolve, reject) => {
    const c = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    c.once('error', e => reject(new Error('图片软件启动失败：' + e.message)));
    c.once('spawn', () => { c.unref(); resolve(ed.name || '系统默认软件'); });
  });
}

// ---- 一次次打开的记录 ----
const sessionFile = dir => path.join(dir, 'session.json');
function sessions() {
  let names; try { names = fs.readdirSync(EDITS); } catch { return []; }
  return names.flatMap(n => { const dir = path.join(EDITS, n); try { return [{ ...readJson(sessionFile(dir)), dir }]; } catch { return []; } });
}
const saveSession = ({ dir, ...s }) => writeJsonAtomic(sessionFile(dir), s);

export async function openExternal(id, runId) {
  const { src } = findRun(id, runId), buf = fs.readFileSync(src), hash = sha(buf);
  // 上次打开过、还没改的那份接着用，不越积越多
  let s = sessions().find(z => z.recipe === id && z.run === runId && z.hash === hash && !z.child && fs.existsSync(path.join(z.dir, z.name)) && sha(fs.readFileSync(path.join(z.dir, z.name))) === hash);
  if (!s) {
    const dir = path.join(EDITS, crypto.randomBytes(6).toString('hex'));
    fs.mkdirSync(dir, { recursive: true });
    s = { dir, recipe: id, run: runId, name: `${safeName(id).slice(0, 60)}-${safeName(runId)}${path.extname(src).toLowerCase()}`, hash, at: new Date().toISOString() };
    fs.writeFileSync(path.join(dir, s.name), buf);
    saveSession(s);
  }
  return { editor: await launch(path.join(s.dir, s.name)), file: s.name };
}

// 软件可能正写到一半：刚动过的等它停下来，还要读得出宽高；PNG 要有结尾
async function settled(file) {
  for (let i = 0; i < 6; i++) {
    let st; try { st = fs.statSync(file); } catch { return null; }
    if (Date.now() - st.mtimeMs > 400) {
      const buf = fs.readFileSync(file);
      const whole = buf.length > 32 && imageDims(file, st) && (buf[0] !== 0x89 || buf.subarray(-12).includes('IEND'));
      if (whole) return buf;
    }
    await new Promise(r => setTimeout(r, 250));
  }
  return null;
}
// 改过的收进来 → [{ recipe, run（原图）, child, updated }]
let checking = null;
export function checkEdits() { return checking ||= doCheck().finally(() => { checking = null; }); }
async function doCheck() {
  const out = [], problems = [];
  for (const s of sessions()) {
    const file = path.join(s.dir, s.name);
    let st; try { st = fs.statSync(file); } catch { continue; } // 用户自己删了那份
    if (s.mtime === st.mtimeMs) { prune(s, st); continue; }
    const buf = await settled(file);
    if (!buf) continue; // 还没写完，下次再看
    const hash = sha(buf), mtime = fs.statSync(file).mtimeMs;
    if (hash === s.hash) { saveSession({ ...s, mtime }); continue; }
    try {
      const got = keep(s, buf, hash);
      saveSession({ ...s, hash, mtime, child: got.child });
      out.push(got);
    } catch (e) { problems.push(`${s.recipe} ${s.run}：${e.message}`); saveSession({ ...s, mtime }); }
  }
  return { imported: out, problems };
}
// 存进配方：能更新上次那条后续就更新，不能就另记一条
function keep(s, buf, hash) {
  const p = recipePath(s.recipe);
  if (!fs.existsSync(p)) throw new Error(`配方已不存在，修改后的图保留在 ${s.dir}`);
  return withRecipeLock(p, () => {
    const r = readJson(p), dir = path.dirname(p), x = r.runs?.find(z => z.id === s.run);
    if (!x) throw new Error(`原图已删除，修改后的图保留在 ${s.dir}`);
    const c = s.child && r.runs.find(z => z.id === s.child && z.op === 'external' && z.from === s.run);
    const cf = c && inside(dir, c.file);
    if (cf && fs.existsSync(cf) && c.score == null && !c.pick && c.aiScore == null && !c.notes && !r.runs.some(z => z.from === c.id) && sha(fs.readFileSync(cf)) === s.hash) {
      const tmp = cf + '.tmp';
      fs.writeFileSync(tmp, buf); fs.renameSync(tmp, cf);
      return { recipe: s.recipe, run: s.run, child: c.id, updated: true };
    }
    const folder = path.posix.dirname(x.file), stem = safeName(path.posix.basename(x.file, path.posix.extname(x.file)).slice(0, 60) + '-外部编辑'), ext = path.extname(s.name);
    let rel = path.posix.join(folder, stem + ext);
    for (let k = 2; fs.existsSync(path.join(dir, rel)); k++) rel = path.posix.join(folder, `${stem}-${k}${ext}`);
    const run = { id: nextRunId(r), version: x.version, date: today(), ...(x.variant ? { variant: x.variant } : {}), ...(x.source ? { source: x.source } : {}), file: rel,
      from: x.id, op: 'external', score: null, notes: '', ...(x.how ? { how: x.how } : {}) };
    fs.writeFileSync(path.join(dir, rel), buf);
    r.runs.push(run);
    writeJsonAtomic(p, r);
    return { recipe: s.recipe, run: s.run, child: run.id, updated: false };
  });
}
// 两周没动的收拾掉：只删自己拷出来的那张和记录，软件存在旁边的工程文件（.kra、.psd）留着
function prune(s, st) {
  if (Date.now() - Math.max(st.mtimeMs, Date.parse(s.at) || 0) < KEEP_DAYS * 864e5) return;
  fs.rmSync(path.join(s.dir, s.name), { force: true }); fs.rmSync(sessionFile(s.dir), { force: true });
  try { fs.rmdirSync(s.dir); } catch { /* 里面还有用户的文件 */ }
}

Object.assign(routes, {
  // 设置里的「图片软件」：{ path, name, missing, found: [{ name, path }] }；存：{ path }，传空改回系统默认
  'GET /api/image-editor': () => editorView(),
  'POST /api/image-editor': async req => setEditor((await body(req)).path),
  // 用外部软件打开一张出图（拷出来的一份）→ { editor, file }
  'POST /api/recipes/:id/runs/:run/open-external': async (req, { id, run }) => {
    const { src } = findRun(id, run);
    if (!IMAGE_EXT.has(path.extname(src).toLowerCase())) throw new Error('仅支持图片');
    return openExternal(id, run);
  },
  'POST /api/edits/check': () => checkEdits(),
});
