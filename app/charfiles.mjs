// 角色的参考图按造型分文件夹、自动命名、整理（tidyCards）（从 server.mjs 拆出来的）。
import fs from 'node:fs';
import path from 'node:path';
import { fixViewByNote } from './views.mjs';
import { DATA, inside, readJson, within, writeJsonAtomic } from './paths.mjs';
import { KINDS, favMoved, folderImages, safeName, subFolders, uniqueLookId } from './cards.mjs';
import { tidyRecipeOutputs } from './recipes.mjs';
import { body } from './http.mjs';

// ---- 角色的上传图按造型分子文件夹：refs/ 顶层是共用，refs/<造型的 folder>/ 是那个造型 ----
export const lookFolder = l => safeName(l.folder || l.name); // 造型文件夹只能是 refs/ 下面一层，名字里的 / \ .. 一律去掉
const subOf = rel => /^refs\/([^/]+)\/[^/]+$/.exec(rel)?.[1] ?? (/^refs\/[^/]+$/.test(rel) ? '' : null);

// 配方里对这张角色卡图片的引用：旧路径 → 新路径（路径相对卡片文件夹，比如 refs/x.png）
function rewriteRecipeRefs(kind, id, map) {
  const dir = path.join(DATA, 'recipes');
  if (!fs.existsSync(dir) || !Object.keys(map).length) return;
  const pre = `${kind}/${id}/`;
  for (const rd of fs.readdirSync(dir)) {
    const rp = path.join(dir, rd, 'recipe.json');
    if (!fs.existsSync(rp)) continue;
    try {
      const r = readJson(rp);
      let changed = false;
      for (const v of r.versions || []) for (const u of v.uploads || []) {
        const rel = u.file?.startsWith(pre) ? u.file.slice(pre.length) : null;
        if (rel && map[rel]) { u.file = pre + map[rel]; changed = true; }
      }
      if (changed) writeJsonAtomic(rp, r);
    } catch { /* 读不出来的配方留给页面报错 */ }
  }
}
// 卡片自己的 refs / analyzedRefs 跟着改，再改配方
export function applyRefMap(kind, id, c, map) {
  if (!Object.keys(map).length) return false;
  for (const r of c.refs || []) if (map[r.file]) r.file = map[r.file];
  if (c.analyzedRefs) c.analyzedRefs = c.analyzedRefs.map(f => map[f] || f);
  if (c.cover && map[c.cover]) c.cover = map[c.cover];
  for (const e of c.palette || []) if (e && map[e.from]) e.from = map[e.from]; // 色板记的取色图跟着改
  rewriteRecipeRefs(kind, id, map);
  return true;
}
// 把一张上传图挪到 refs/<sub>/（sub 为空就是共用），返回新路径
export function moveRefFile(cardDir, rel, sub) {
  const src = within(cardDir, rel);
  sub = sub ? safeName(sub) : '';
  const destDir = sub ? within(path.join(cardDir, 'refs'), sub) : path.join(cardDir, 'refs');
  fs.mkdirSync(destDir, { recursive: true });
  let name = path.basename(rel);
  if (fs.existsSync(path.join(destDir, name))) name = name.replace(/(\.[^.]+)$/, `-${Date.now().toString(36)}$1`);
  fs.renameSync(src, path.join(destDir, name));
  favMoved(src, path.join(destDir, name));
  return `refs/${sub ? sub + '/' : ''}${name}`;
}

// 理顺一张角色卡的上传图：文件所在的子文件夹决定它属于哪个造型
function tidyCharacterRefs(id, c) {
  const cardDir = path.join(DATA, 'characters', id);
  const root = path.join(cardDir, 'refs');
  let dirty = false;
  c.refs ||= [];
  for (const l of c.looks || []) if (l.folder !== lookFolder(l)) { l.folder = lookFolder(l); dirty = true; }
  fs.mkdirSync(root, { recursive: true });
  // refs/ 里有子文件夹但没有对应的造型：当成新造型（用户在资源管理器里新建的）
  for (const sub of subFolders(root)) {
    if ((c.looks || []).some(l => l.folder === sub)) continue;
    c.looks ||= [];
    c.looks.push({ id: uniqueLookId(c, sub.replace(/^\d+[-_ .、]*/, '') || sub), name: sub.replace(/^\d+[-_ .、]*/, '') || sub,
      kind: /素体|base|body/i.test(sub) ? 'base' : 'outfit', folder: sub, outfit: '', promptBlock: '', pitfalls: [] });
    dirty = true;
  }
  for (const l of c.looks || []) fs.mkdirSync(path.join(root, l.folder), { recursive: true });
  const lookBySub = Object.fromEntries((c.looks || []).map(l => [l.folder, l.id]));
  // 磁盘上的图：refs/ 顶层 + 每个造型子文件夹
  const onDisk = [...folderImages(root).map(n => `refs/${n}`)];
  for (const sub of subFolders(root)) for (const n of folderImages(path.join(root, sub))) onDisk.push(`refs/${sub}/${n}`);
  const byBase = {};
  for (const f of onDisk) byBase[path.basename(f)] ??= f;
  // 1. 文件被用户挪走了：按文件名找到新位置
  const found = {};
  for (const r of c.refs) if (!fs.existsSync(path.join(cardDir, r.file))) {
    const nf = byBase[path.basename(r.file)];
    if (nf && nf !== r.file && !c.refs.some(o => o.file === nf)) found[r.file] = nf;
  }
  if (applyRefMap('characters', id, c, found)) dirty = true;
  // 用户自己挪过的图：位置就是用户的意思，造型按新位置算（第 3 步），不能被第 2 步当成旧数据挪回去
  const userMoved = new Set(Object.values(found));
  for (const r of c.refs) if (userMoved.has(r.file) && subOf(r.file) === '') delete r.look;
  // 2. 旧数据：写了 look 但文件还在 refs/ 顶层 → 挪进造型文件夹
  const moved = {};
  for (const r of c.refs) {
    if (userMoved.has(r.file)) continue;
    const l = r.look && (c.looks || []).find(x => x.id === r.look);
    if (l && subOf(r.file) === '' && fs.existsSync(path.join(cardDir, r.file))) moved[r.file] = moveRefFile(cardDir, r.file, l.folder);
  }
  if (applyRefMap('characters', id, c, moved)) dirty = true;
  // 3. look 跟着所在文件夹走
  for (const r of c.refs) {
    const sub = subOf(r.file);
    const want = sub ? lookBySub[sub] : undefined;
    if ((r.look || undefined) !== want) { if (want) r.look = want; else delete r.look; dirty = true; }
  }
  // 4. 直接丢进来的图：补进 refs，算新图
  const known = new Set(c.refs.map(r => r.file));
  const loose = [...folderImages(root).map(n => `refs/${n}`), ...subFolders(root).flatMap(s => folderImages(path.join(root, s)).map(n => `refs/${s}/${n}`))].filter(f => !known.has(f));
  if (loose.length) {
    c.analyzedRefs ??= c.refs.map(r => r.file);
    for (const f of loose) { const sub = subOf(f); c.refs.push(sub && lookBySub[sub] ? { file: f, note: '', look: lookBySub[sub] } : { file: f, note: '' }); }
    dirty = true;
  }
  return dirty;
}

// 同名带编号的按编号排：x.png 算第 1 张，然后 x_02、x_03…（localeCompare 会把 x_02 排在 x.png 前面，改名后编号就乱了）
const numOf = f => Number(/_(\d+)\.[^.]+$/.exec(f)?.[1] || 1);
const stemOf = f => f.replace(/(_\d+)?\.[^.]+$/, '');
const byNumber = (a, b) => stemOf(a).localeCompare(stemOf(b)) || numOf(a) - numOf(b) || a.localeCompare(b);

// ---- 自动命名：文件夹 NN-<造型英文名>，图片 <角色英文名>_<造型英文名>_<图类>[_NN] ----
// 图类词表（整理文件名时用的图类）；页面上的下拉框也用它
export const VIEWS = [
  ['portrait-front', '头像正面'], ['portrait-45', '头像斜侧 45°'], ['portrait-side', '头像侧面'], ['head-turnaround', '头部转面 / 三视图'],
  ['halfbody', '半身'], ['fullbody-front', '全身正面'], ['fullbody-45', '全身斜侧'], ['fullbody-side', '全身侧面'], ['fullbody-back', '全身背面'],
  ['body-turnaround', '全身三视图'], ['live2d-front', 'Live2D 立绘'], ['sheet', '设定表'], ['character-sheet', '拼好的设定表'], ['expressions', '表情表'],
  ['closeup', '局部特写'], ['outfit-flats', '衣服平铺'], ['scene', '场景图'], ['other', '其他'],
];
export const VIEW_IDS = new Set(VIEWS.map(v => v[0]));
// 从现有文件名里认图类（用户自己的命名大多已经写了）
export function inferView(name) {
  const n = name.toLowerCase();
  const rules = [
    [/head-turnaround|portrait-3view|3view/, 'head-turnaround'], [/body-turnaround/, 'body-turnaround'],
    [/live2d/, 'live2d-front'], [/character-sheet/, 'character-sheet'],
    [/portrait-45|45degreeview/, 'portrait-45'], [/portrait-side|profile/, 'portrait-side'], [/portrait-front|portrait(?!-)|face/, 'portrait-front'],
    [/fullbody-back|back(?![a-z])/, 'fullbody-back'], [/fullbody-45|45degree/, 'fullbody-45'], [/fullbody-(left|right|side)/, 'fullbody-side'],
    [/fullbody-front|fullbody/, 'fullbody-front'], [/halfbody|half-body|bust/, 'halfbody'], [/expressions?/, 'expressions'],
    [/outfit-flats|flats/, 'outfit-flats'], [/sheet/, 'sheet'], [/closeup|close-up|detail/, 'closeup'], [/scene/, 'scene'],
  ];
  return rules.find(([re]) => re.test(n))?.[1] || null;
}
export const slugOf = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const LOOK_SLUGS = { 素体: 'base', 日常: 'daily', 日常装: 'daily', 便服: 'casual', 战斗: 'combat', 战斗装: 'combat', 战斗服: 'combat', 探索: 'explore',
  泳装: 'swimwear', 睡衣: 'pajamas', 校服: 'uniform', 礼服: 'formal', 冬装: 'winter', 夏装: 'summer', 默认造型: 'default' };
// 英文名：自己写的 → 常见造型名的翻译 → 名字本身是英文 → 造型 id 是英文 → base / look
export function lookSlug(l) { return slugOf(l.slug) || LOOK_SLUGS[l.name] || slugOf(l.name) || slugOf(l.id) || (l.kind === 'base' ? 'base' : 'look'); }
export function charSlug(c) { return slugOf(c.slug) || slugOf(c.id) || slugOf(c.name) || 'char'; }

// 算出「整理文件名」要做的事：每张上传图的 旧路径 → 新路径；文件夹的 旧名 → 新名；认不出图类的列为待定（只跟着文件夹挪，不改名）
export function renamePlan(id, c) {
  const looks = [...(c.looks || [])].sort((a, b) => (a.kind === 'base' ? 0 : 1) - (b.kind === 'base' ? 0 : 1));
  const start = looks.some(l => l.kind === 'base') ? 0 : 1;
  const used = new Set(), folders = {}, slugs = {};
  looks.forEach((l, i) => {
    let s = lookSlug(l), name = `${String(i + start).padStart(2, '0')}-${s}`;
    for (let k = 2; used.has(name); k++) name = `${String(i + start).padStart(2, '0')}-${s}-${k}`;
    used.add(name); folders[l.id] = name; slugs[l.id] = s;
  });
  const who = charSlug(c);
  const items = (c.refs || []).map(r => {
    // 没手动选图类的：按文件名认，文件名和说明方向对不上时按说明（文件名写 back、说明写「全身正面」）
    const view = VIEW_IDS.has(r.view) ? r.view : fixViewByNote(inferView(path.basename(r.file)), r.note);
    let ext = path.extname(r.file).toLowerCase(); if (ext === '.jpeg') ext = '.jpg';
    const dir = r.look && folders[r.look] ? `refs/${folders[r.look]}` : 'refs';
    return { r, view, ext, dir, stem: view ? `${who}_${r.look ? slugs[r.look] : 'shared'}_${view}` : null };
  });
  // 同一个文件夹里同名的按顺序加 _02、_03；本来就叫这个名字的排前面，少改动
  const groups = {};
  for (const it of items) if (it.stem) (groups[`${it.dir}/${it.stem}`] ||= []).push(it);
  for (const list of Object.values(groups)) {
    list.sort((a, b) => (path.basename(a.r.file, path.extname(a.r.file)) === a.stem ? 0 : 1) - (path.basename(b.r.file, path.extname(b.r.file)) === b.stem ? 0 : 1) || byNumber(a.r.file, b.r.file));
    list.forEach((it, i) => { it.to = `${it.dir}/${it.stem}${i ? '_' + String(i + 1).padStart(2, '0') : ''}${it.ext}`; });
  }
  for (const it of items) if (!it.stem) it.to = `${it.dir}/${path.basename(it.r.file)}`;
  return {
    folders: looks.filter(l => l.folder !== folders[l.id]).map(l => ({ look: l.id, name: l.name, from: l.folder || '', to: folders[l.id] })),
    files: items.filter(it => it.to !== it.r.file).map(it => ({ from: it.r.file, to: it.to, pending: !it.stem, note: it.r.note || '' })),
    pending: items.filter(it => !it.stem).map(it => ({ file: it.r.file, note: it.r.note || '' })),
    newFolders: folders,
  };
}

// 按计划改名：先全部挪到临时名再挪到新名（避免 A→B、B→C 互相覆盖），然后改卡片、配方里的路径
export function applyRenames(id, c) {
  const plan = renamePlan(id, c);
  const cardDir = path.join(DATA, 'characters', id);
  const refsDir = path.join(cardDir, 'refs');
  const hadSub = c.refFolder && fs.existsSync(c.refFolder) ? new Set(subFolders(c.refFolder)) : new Set();
  const moves = plan.files.filter(f => inside(cardDir, f.from) && inside(cardDir, f.to) && fs.existsSync(path.join(cardDir, f.from)));
  const tmp = moves.map((f, i) => {
    const t = path.join(refsDir, `.renaming-${Date.now().toString(36)}-${i}${path.extname(f.from)}`);
    fs.renameSync(within(cardDir, f.from), t);
    return t;
  });
  const map = {};
  moves.forEach((f, i) => {
    let to = f.to;
    fs.mkdirSync(path.join(cardDir, path.dirname(to)), { recursive: true });
    for (let k = 2; fs.existsSync(path.join(cardDir, to)); k++) to = f.to.replace(/(\.[^.]+)$/, `-${k}$1`);
    fs.renameSync(tmp[i], path.join(cardDir, to));
    favMoved(path.join(cardDir, f.from), path.join(cardDir, to));
    map[f.from] = to;
  });
  applyRefMap('characters', id, c, map);
  for (const l of c.looks || []) {
    const nf = plan.newFolders[l.id];
    if (!nf || nf === l.folder) continue;
    // 关联文件夹靠旧名对上的，记下来，不然改名后就对不上了
    if (l.linkFolder == null && hadSub.has(l.folder)) l.linkFolder = l.folder;
    const old = inside(refsDir, l.folder || '');
    if (l.folder && old && old !== refsDir && fs.existsSync(old) && !fs.readdirSync(old).length) fs.rmdirSync(old);
    l.folder = nf;
    fs.mkdirSync(path.join(refsDir, nf), { recursive: true });
  }
  // 旧文件夹挪空了就删掉（_deleted 不动）
  for (const sub of subFolders(refsDir)) {
    const p = path.join(refsDir, sub);
    if (!Object.values(plan.newFolders).includes(sub) && !fs.readdirSync(p).length) fs.rmdirSync(p);
  }
  return { renamed: Object.keys(map).length, folders: plan.folders.length };
}

// 用户在资源管理器里手动改过东西时，把数据理顺（只在有出入时写文件）：
// 1. 卡片文件夹被改名：id 跟着文件夹名走，配方里指向旧 id 和旧路径的地方一起改
// 2. 图片直接丢进了 refs/：补进 refs，算新图（等 Claude 分析）
// only：只整理这几个配方文件夹（卡片不看）；不给就全部整理
export function tidyCards(only = null) {
  const recipesDir = path.join(DATA, 'recipes');
  if (!only) for (const [kind, file] of Object.entries(KINDS)) {
    const base = path.join(DATA, kind);
    if (!fs.existsSync(base)) continue;
    const dirs = fs.readdirSync(base).filter(d => fs.existsSync(path.join(base, d, file)));
    const cards = dirs.map(d => { try { return { d, p: path.join(base, d, file), c: readJson(path.join(base, d, file)) }; } catch { return null; } }).filter(Boolean);
    for (const { d, p, c } of cards) {
      let dirty = false;
      if (c.id !== d) {
        const oldId = c.id;
        c.id = d; dirty = true;
        // 旧 id 没有别的卡片在用（不是复制出来的新卡片），才把配方改指过来
        const claimed = dirs.includes(oldId) || cards.some(o => o.d !== d && o.c.id === oldId);
        if (oldId && !claimed && fs.existsSync(recipesDir)) {
          const field = kind === 'characters' ? 'character' : 'style';
          for (const rd of fs.readdirSync(recipesDir)) {
            const rp = path.join(recipesDir, rd, 'recipe.json');
            if (!fs.existsSync(rp)) continue;
            try {
              const r = readJson(rp);
              let changed = false;
              if (r[field] === oldId) { r[field] = d; changed = true; }
              for (const v of r.versions || []) for (const u of v.uploads || [])
                if (u.file?.startsWith(`${kind}/${oldId}/`)) { u.file = `${kind}/${d}/` + u.file.slice(kind.length + oldId.length + 2); changed = true; }
              if (changed) writeJsonAtomic(rp, r);
            } catch { /* 读不出来的配方留给页面报错 */ }
          }
        }
      }
      // 旧角色卡没有造型：把 outfit 挪进一个「默认造型」
      if (kind === 'characters' && !c.looks) {
        c.looks = [{ id: 'default', name: '默认造型', kind: 'outfit', outfit: c.outfit || '', promptBlock: '', pitfalls: [] }];
        delete c.outfit;
        dirty = true;
      }
      if (kind === 'characters') {
        if (tidyCharacterRefs(d, c)) dirty = true;
      } else {
        const refsDir = path.join(base, d, 'refs');
        if (fs.existsSync(refsDir)) {
          const known = new Set((c.refs || []).map(r => r.file));
          const loose = folderImages(refsDir).map(n => 'refs/' + n).filter(f => !known.has(f));
          if (loose.length) {
            c.refs ||= [];
            c.analyzedRefs ??= c.refs.map(r => r.file);
            for (const f of loose) c.refs.push({ file: f, note: '' });
            dirty = true;
          }
        }
      }
      if (dirty) writeJsonAtomic(p, c);
    }
  }
  // 配方：理顺出图文件夹；没写造型的，用这个角色的第一个服装造型
  if (!fs.existsSync(recipesDir)) return;
  for (const rd of only || fs.readdirSync(recipesDir)) {
    const rp = path.join(recipesDir, rd, 'recipe.json');
    if (!fs.existsSync(rp)) continue;
    try {
      const r = readJson(rp);
      let dirty = false;
      try { if (tidyRecipeOutputs(path.dirname(rp), r)) dirty = true; } catch (e) { console.error(`理顺出图文件夹时出错（${rd}）：`, e.message); }
      const cp = path.join(DATA, 'characters', r.character || '', 'character.json');
      if (!r.look && fs.existsSync(cp)) {
        const looks = readJson(cp).looks || [];
        const first = looks.find(l => l.kind !== 'base') || looks[0];
        if (first) { r.look = first.id; dirty = true; }
      }
      if (dirty) writeJsonAtomic(rp, r);
    } catch { /* 读不出来的配方留给页面报错 */ }
  }
}

