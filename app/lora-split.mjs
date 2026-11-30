// 导出训练集、按造型拆配方（从 server.mjs 拆出来的）。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { loraCandidates, exportNames, lookOfVersion } from './lora.mjs';
import { DATA, PUBLIC, inside, readJson, within, writeJsonAtomic } from './paths.mjs';
import { favMoved, listKind, listStyles, resolveData, safeName } from './cards.mjs';
import { VIEWS, inferView } from './charfiles.mjs';
import { markTidyDirty, recipePath } from './recipes.mjs';

// ---- 导出训练集（LoRA）：挑图和标注在 lora.mjs，这里读库、读图 ----
export function loraFor(id, lookId, trigger) {
  const c = listKind('characters', 'character.json').find(x => x.id === id);
  if (!c || c._error) throw Object.assign(new Error('没有这个角色：' + id), { code: 404 });
  const label = view => VIEWS.find(v => v[0] === view)?.[1] || null;
  const res = loraCandidates({ character: c, recipes: listKind('recipes', 'recipe.json'), styles: listStyles(), lookId, trigger,
    viewOfFile: file => inferView(path.basename(file)), viewLabel: label });
  for (const it of res.items) { const p = resolveData(it.src); it.missing = !p || !fs.existsSync(p); if (it.missing) it.checked = false; }
  return res;
}
// 要导出的图：只认这个角色的候选图（页面传来的路径不能是别的文件），标注用页面上改过的
export function loraFiles(id, b) {
  const res = loraFor(id, b.look, b.trigger);
  const allowed = new Map(res.items.map(it => [it.src, it]));
  const items = (Array.isArray(b.items) ? b.items : []).filter(it => allowed.has(String(it.src)) && !allowed.get(String(it.src)).missing);
  if (!items.length) throw new Error('一张图都没选');
  const names = exportNames(items);
  const files = items.flatMap((it, i) => [
    { name: names[i].image, data: fs.readFileSync(resolveData(it.src)) },
    { name: names[i].text, data: Buffer.from(String(it.caption ?? allowed.get(it.src).caption).replace(/\r?\n/g, ' ').trim() + '\n', 'utf8') },
  ]);
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return { files, folder: safeName(`${res.trigger}-${res.look?.name || '全部'}-训练集-${date}`) };
}

// 页面上算经验依据的 lessons.js，后台拆配方时也要用（改依据里版本的指向）：用 vm 跑同一个文件
const Lessons = (() => { const ctx = {}; vm.runInNewContext(fs.readFileSync(path.join(PUBLIC, 'lessons.js'), 'utf8') + '\nthis.Lessons = Lessons;', ctx); return ctx.Lessons; })();

// ---- 按造型拆配方：一个配方只做一套衣服（换动作、换构图用分支；换衣服新建配方） ----
export function splitPlan(id) {
  const r = readJson(recipePath(id));
  const c = listKind('characters', 'character.json').find(x => x.id === r.character);
  const groups = new Map();
  for (const v of r.versions || []) {
    const l = c ? lookOfVersion(c, r, v) : null;
    const key = l?.id ?? '';
    if (!groups.has(key)) groups.set(key, { look: key, name: l?.name || '认不出是哪套', versions: [], runs: 0 });
    const g = groups.get(key);
    g.versions.push(v.id);
    g.runs += (r.runs || []).filter(x => x.version === v.id).length;
  }
  const list = [...groups.values()];
  // 认得出的造型有两套以上才需要拆
  return { recipeLook: r.look || '', groups: list, canSplit: list.filter(g => g.look).length >= 2 };
}
export function splitRecipe(id, lookId) {
  const p = recipePath(id), dir = path.dirname(p);
  const r = readJson(p);
  const c = listKind('characters', 'character.json').find(x => x.id === r.character);
  const look = c && (c.looks || []).find(l => l.id === lookId);
  if (!look) throw new Error('角色卡里没有这个造型：' + lookId);
  const moveV = (r.versions || []).filter(v => lookOfVersion(c, r, v)?.id === look.id).map(v => v.id);
  if (!moveV.length) throw new Error(`没有画「${look.name}」的版本`);
  if (moveV.length === (r.versions || []).length) throw new Error('所有版本都是这套衣服，不用拆');
  const moving = new Set(moveV);
  // 新配方的 id：原 id 后面加造型的英文名（没有就用文件夹名、造型 id），重名加 -2
  const slug = [look.id, String(look.folder || '').replace(/^\d+[-_ ]*/, '')].map(s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')).find(Boolean) || 'look';
  let newId = safeName(`${id}__${slug}`);
  for (let k = 2; fs.existsSync(path.join(DATA, 'recipes', newId)); k++) newId = safeName(`${id}__${slug}-${k}`);
  const ndir = within(path.join(DATA, 'recipes'), newId);
  fs.mkdirSync(ndir, { recursive: true });
  const runs = (r.runs || []).filter(x => moving.has(x.version));
  // 先挪每张出图（路径照旧，比如 outputs/v7/动作B/x.png），收藏跟着改；再把这几版文件夹里剩下的（_deleted 这些）整个挪过去
  for (const x of runs) {
    const from = inside(dir, x.file || '');
    if (!from || !fs.existsSync(from)) continue;
    const to = within(ndir, x.file);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(from, to);
    favMoved(from, to);
  }
  // 文件夹里剩下的（分支的空文件夹、_deleted 里删掉的图）合并过去：重名的加后缀，不盖掉；挪空了的删掉
  const mergeDir = (from, to) => {
    fs.mkdirSync(to, { recursive: true });
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      const a = path.join(from, e.name);
      if (e.isDirectory()) { mergeDir(a, path.join(to, e.name)); continue; }
      let b = path.join(to, e.name);
      for (let k = 2; fs.existsSync(b); k++) b = path.join(to, e.name.replace(/(\.[^.]+)?$/, `-${k}$1`));
      fs.renameSync(a, b);
      favMoved(a, b);
    }
    if (!fs.readdirSync(from).length) fs.rmdirSync(from);
  };
  for (const vid of moveV) {
    const from = inside(path.join(dir, 'outputs'), safeName(vid));
    if (from && fs.existsSync(from)) mergeDir(from, within(path.join(ndir, 'outputs'), safeName(vid)));
  }
  const versions = (r.versions || []).filter(v => moving.has(v.id)).map(v => {
    const nv = structuredClone(v);
    // 「在 v6 基础上改」：v6 留在原配方里了，写明出处
    if (nv.basedOn && !moving.has(nv.basedOn)) nv.basedOn = `${id}:${nv.basedOn}`;
    return nv;
  });
  const keep = { ...r };
  const nr = { id: newId, character: r.character, style: r.style, look: look.id, versions, runs: structuredClone(runs) };
  for (const k of ['target', 'purpose', 'status']) if (r[k] != null) nr[k] = r[k];
  // 经验两边都留：大多写的是模型、提示词写法，换衣服也成立；不对的用户自己删。
  // 依据里指向另一边的版本、出图，前面加上那个配方的 id，两边都还算得出来
  if (r.lessons?.length) nr.lessons = structuredClone(r.lessons);
  if (r.cover && runs.some(x => x.id === r.cover)) { nr.cover = r.cover; delete keep.cover; }
  keep.versions = (r.versions || []).filter(v => !moving.has(v.id));
  keep.runs = (r.runs || []).filter(x => !moving.has(x.version));
  // 原配方剩下的版本都是同一套衣服的话，配方的造型改成它
  const left = [...new Set(keep.versions.map(v => lookOfVersion(c, r, v)?.id).filter(Boolean))];
  if (left.length === 1) keep.look = left[0];
  if (nr.lessons) nr.lessons = Lessons.requalify(nr.lessons, nr, id);
  if (keep.lessons) keep.lessons = Lessons.requalify(keep.lessons, keep, newId);
  writeJsonAtomic(path.join(ndir, 'recipe.json'), nr);
  writeJsonAtomic(p, keep);
  markTidyDirty();
  return { id: newId, moved: moveV, runs: runs.length, keptLook: keep.look || '' };
}

