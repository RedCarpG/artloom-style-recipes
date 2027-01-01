// 其他工具的任务：别的项目、AI 直接跑出图命令（tools/draw.mjs）时不经过 ArtLoom 后台，
// 所以出图命令把自己做到哪一步写成一个小文件，页面（GET /api/jobs）照着显示。ArtLoom 没开时开始的，打开后也看得到。
//
//   drafts/_running/<时间>-<进程号>.json   一单一个文件，只有那个出图命令写；跟草稿一样不进 git，结束后留 24 小时
//   { id, pid, from, startedAt, beatAt（每 15 秒更新一次）, state: running | quoting | quote | done | failed, kind, model, prompt, count, …, progress, files, error, endedAt }
//
// 命令中途被关掉就没人来写结果了：读的时候看进程还在不在，不在（或很久没更新：关机重启后同一个进程号可能是别的程序）就算中断。
// ArtLoom 自己发起的（环境变量 RECIPE_APP_JOB）不写：后台本来就知道。
// 写不进去一律不管：这里只是给人看的，不能耽误出图。
import fs from 'node:fs';
import path from 'node:path';
import { draftsDir, ensureDrafts, groupOf, readSources, sourceFolder, toRel } from './drafts.mjs';
import { replaceFile } from './replace-file.mjs';

export const KEEP_MS = 24 * 3600e3; // 结束了的留多久
const QUOTE_MS = 2 * 3600e3; // 报了价没人确认的列多久
const BEAT_MS = 15e3, STALE_MS = 10 * 60e3; // 调即梦 CLI、上传时整个进程会停住等，几分钟不更新是正常的
const dirOf = data => path.join(draftsDir(data), '_running');
const readAll = data => {
  let names = [];
  try { names = fs.readdirSync(dirOf(data)).filter(n => /^[\w-]+\.json$/.test(n)); } catch { return []; }
  return names.flatMap(n => { try { return [{ ...JSON.parse(fs.readFileSync(path.join(dirOf(data), n), 'utf8')), id: n.slice(0, -5) }]; } catch { return []; } });
};
const remove = (data, id) => { try { fs.rmSync(path.join(dirOf(data), id + '.json'), { force: true }); } catch { /* 下次再清 */ } };
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const open = x => x.state === 'running' || x.state === 'quoting';
const lost = (x, now) => open(x) && (!alive(x.pid) || now - x.beatAt > STALE_MS);
const lastAt = x => x.endedAt || x.beatAt || x.startedAt || 0;

// ---- 出图命令用 ----
// 返回 { set(改几项), progress(进度), end(state, 几项), drop() }
export function startToolJob(data, info, { beat = BEAT_MS } = {}) {
  const now = Date.now(), id = `${now.toString(36)}-${process.pid}`, file = path.join(dirOf(data), id + '.json');
  const job = { pid: process.pid, state: 'running', ...info, startedAt: now, beatAt: now };
  let over = false, wrote = 0, later = null;
  const write = (wait = 100) => {
    clearTimeout(later); later = null; wrote = Date.now(); job.beatAt = wrote;
    try { fs.writeFileSync(file + '.tmp', JSON.stringify(job)); replaceFile(file + '.tmp', file, { wait }); } catch { try { fs.rmSync(file + '.tmp', { force: true }); } catch { /* 不管 */ } }
  };
  try {
    ensureDrafts(data);
    fs.mkdirSync(dirOf(data), { recursive: true });
    // 太久的清掉；同一单以前的（报价、上次没取到成品）由这一次接着，正在处理的别动
    for (const x of readAll(data)) if (now - lastAt(x) > KEEP_MS || (job.resume && x.resume === job.resume && (!open(x) || lost(x, now)))) remove(data, x.id);
  } catch { /* 不管 */ }
  write();
  const timer = setInterval(write, beat);
  timer.unref();
  const stop = () => { over = true; clearInterval(timer); clearTimeout(later); };
  return {
    id: 'tool:' + id, // 和 listToolJobs 里的一样
    set(o) { if (!over) { Object.assign(job, o); write(); } },
    // 采样时一秒来好几次：一秒最多写一次
    progress(p) {
      if (over) return;
      job.progress = p;
      const left = 1000 - (Date.now() - wrote);
      if (left <= 0) write(); else if (!later) { later = setTimeout(write, left); later.unref(); }
    },
    end(state, o = {}) { if (over) return; stop(); Object.assign(job, o, { state, progress: null, endedAt: Date.now() }); write(1000); },
    drop() { if (over) return; stop(); remove(data, id); },
  };
}

// ---- ArtLoom 后台用 ----
const LOST = '出图命令已中断，没有完成';
function view(data, x, now, sources) {
  const gone = lost(x, now), folder = sourceFolder(x.from), group = groupOf(sources, folder);
  const files = (x.files || []).map(f => toRel(data, f)).filter(f => !f.startsWith('..') && !path.isAbsolute(f));
  const out = { id: 'tool:' + x.id, kind: 'tool', from: sources[group]?.name || group };
  for (const k of ['media', 'model', 'jimengModel', 'prompt', 'recipe', 'version', 'convert', 'quote', 'startedAt']) if (x[k] != null && x[k] !== '') out[k] = x[k];
  Object.assign(out, { character: x.characters?.[0], count: x.count || 1, done: files.length, files, state: gone ? 'failed' : x.state, step: x.progress?.label || '',
    progress: !gone && open(x) && x.progress ? { ...x.progress, elapsed: Math.round((now - x.progress.startedAt) / 1000) } : null, error: null, endedAt: gone ? x.beatAt : x.endedAt || null });
  // 已经提交给在线服务的：成品还能取回（由发起的工具用 --resume 取，不再计费）
  if (out.state === 'failed') {
    out.fetchable = !!(gone ? x.submitted : x.unfinished);
    out.error = !gone ? x.error || '生成失败' : x.submitted || !x.online ? LOST : LOST + '。不确定是否已计费，请先到该服务的网站查看';
  }
  return out;
}
export function listToolJobs(data, now = Date.now()) {
  const sources = readSources(data).sources, kept = new Map();
  for (const x of readAll(data)) {
    const gone = lost(x, now), old = now - lastAt(x);
    if (x.state === 'quoting' && gone) continue; // 报价没报完：没花钱，也没东西可看
    if (!(open(x) && !gone) && old > (x.state === 'quote' ? QUOTE_MS : KEEP_MS)) continue;
    // 同一单跑了两次（第二次会说「正在处理」）：留还在做的，都结束了留最后结束的
    const key = x.resume || x.id, y = kept.get(key), rank = z => open(z) && !lost(z, now) ? Infinity : lastAt(z);
    if (!y || rank(x) > rank(y)) kept.set(key, x);
  }
  return [...kept.values()].map(x => view(data, x, now, sources));
}
// 从列表移除（结束了的才行）；同一单的一起移
export function dismissToolJob(data, id) {
  const all = readAll(data), x = all.find(y => 'tool:' + y.id === id), now = Date.now();
  if (!x) return { ok: true };
  const same = all.filter(y => y.id === x.id || (x.resume && y.resume === x.resume));
  if (same.some(y => open(y) && !lost(y, now))) throw new Error('任务正在进行，不能移除');
  for (const y of same) remove(data, y.id);
  return { ok: true };
}
