// 生成任务给别的软件看的样子：谁都能读（GET /api/jobs；ArtLoom 没开时用 tools/draw.mjs --jobs --json 看其他工具发起的），
// 用来在别处显示进度、做完了提醒。只加字段不算改；字段改名、改意思、删掉才把 JOBS_SCHEMA 加一，用法写在 docs/jobs-api.md。
//   title  在做什么（配方名 · 版本、项目名 · 配方名），不含提示词
//   link   点「打开」去哪（网址 # 后面的部分）：做好了直接到那一版、那一件，还在做就到看进度的地方
//   seen   用户已经在页面上看到结果，或已经弹过系统通知：别的软件不用再提醒
import fs from 'node:fs';
import path from 'node:path';

export const JOBS_SCHEMA = 1;
const MEDIA = { video: '视频', '3d': '3D 模型', rig: '绑定骨骼' };
const WORK = { region: '局部重绘', convert: '转换', batch: '批量转换', sheet: '设定图', outfit: '新造型', fix: '修图', try: '试跑工作流' };

// 读一份 JSON；没改过就用上次的（页面出图时两秒问一次）
const cache = new Map();
function read(data, ...p) {
  const file = path.join(data, ...p);
  if (path.relative(data, file).startsWith('..')) return null;
  try {
    const at = fs.statSync(file).mtimeMs, old = cache.get(file);
    if (old?.at === at) return old.json;
    const json = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    cache.set(file, { at, json });
    return json;
  } catch { return null; }
}
const charName = (data, id) => read(data, 'characters', String(id), 'character.json')?.name || String(id);
function recipeTitle(data, id) {
  const r = read(data, 'recipes', String(id), 'recipe.json');
  if (!r) return String(id);
  return r.name || (r.character && r.style ? `${charName(data, r.character)} × ${read(data, 'styles', String(r.style), 'style.json')?.name || r.style}` : String(id));
}
function titleOf(data, x) {
  const who = x.recipe ? recipeTitle(data, x.recipe) : x.character ? charName(data, x.character) : '';
  const what = MEDIA[x.media] || x.op || (x.kind === 'try' && x.label ? `试跑 ${x.label}` : x.label) || WORK[x.kind] || (x.convert ? '转换' : '');
  return [x.kind === 'tool' ? x.from : '', who, x.version, x.variant, what].filter(Boolean).filter((v, i, l) => l.indexOf(v) === i).join(' · ') || '图片';
}
function linkOf(x, files) {
  const enc = encodeURIComponent, tool = x.kind === 'tool';
  if (x.state !== 'done') return x.href || '#/create';
  const inRecipe = x.recipe && x.version && !x.dialog && (tool ? x.convert : ['recipe', 'chat', 'convert', 'batch'].includes(x.kind));
  if (inRecipe || (x.recipe && x.version && !files.length)) return `#/recipe/${enc(x.recipe)}/${enc(x.version)}`;
  const f = files.at(-1);
  return f?.startsWith('drafts/') ? `#/drafts/${enc(f)}` : x.doneHref || '#/drafts';
}
export function jobFeed(data, jobs, seen = new Set()) {
  return { schema: JOBS_SCHEMA, jobs: jobs.map(x => {
    let files = x.files || [];
    // 本机出的记在配方里，任务上只有出图编号
    if (!files.length && x.runs?.length && x.recipe) { const l = read(data, 'recipes', String(x.recipe), 'recipe.json')?.runs || []; files = x.runs.map(id => l.find(r => r.id === id)?.file).filter(Boolean).map(f => `recipes/${x.recipe}/${f}`); }
    return { ...x, files, title: titleOf(data, x), link: linkOf(x, files), seen: seen.has(x.id) };
  }) };
}
