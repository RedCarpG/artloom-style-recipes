// Civitai：搜、下载任务、登记成模型文件（从 server.mjs 拆出来的）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { listModelFiles, fileIdFor, fileEntryFrom } from './schemes.mjs';
import { installFile as civitaiInstall, apiKeyFrom, archOf, FOLDER_TYPE } from './civitai.mjs';
import { DATA, inside, readSettings, writeJsonAtomic } from './paths.mjs';
import { comfyConfig, resetModelScan } from './comfy-jobs.mjs';
import { comfyModelsDir, comfyRoot } from './comfy.mjs';

// ---- Civitai：搜、下载、装进本机 ComfyUI（app/civitai.mjs）----
// 下载任务都在内存里（重启就没了，没下完的 .part 会删掉）；页面每秒问一次 /api/civitai/jobs
export const civitaiJobs = [];
export const civitaiKey = () => apiKeyFrom(readSettings());
export function civitaiDirs() {
  const home = comfyConfig().home;
  if (!home) throw new Error('不知道本机 ComfyUI 装在哪：先在「模型」页选好 ComfyUI 的文件夹');
  const modelsDir = comfyModelsDir(home);
  if (!fs.existsSync(modelsDir)) throw new Error(`没找到 ${modelsDir}，ComfyUI 位置选对了吗？`);
  return { modelsDir, workflowsDir: path.join(comfyRoot(home), 'user', 'default', 'workflows') };
}
export const civitaiJobView = j => ({ id: j.id, name: j.name, folder: j.folder, state: j.state, bytes: j.bytes, total: j.total, error: j.error, rel: j.rel, registered: j.registered, workflow: j.workflow, at: j.at });
// 装好以后在数据文件夹登记成「模型文件」（带触发词、下载页、许可），「模型」页就能直接用；登记不上不影响装好
function civitaiRegister(r, b) {
  const type = FOLDER_TYPE[r.folder];
  if (!type) return '';
  const files = listModelFiles(DATA);
  if (files.some(f => f.file && String(f.file).split(/[\\/]/).pop().toLowerCase() === r.name.toLowerCase())) return '';
  const m = r.model, v = r.version;
  const entry = fileEntryFrom({
    type, arch: archOf(v.baseModel), name: `${m.name || r.name}${v.name ? ' ' + v.name : ''}`.slice(0, 80), trigger: type === 'lora' ? (v.trainedWords || []) : '',
    source: `https://civitai.com/models/${v.modelId}?modelVersionId=${v.id}`, trainedOn: v.baseModel || '', note: '从 Civitai 下载',
    license: b.license || '',
  }, { rel: r.name, folder: r.folder, bytes: r.bytes, type });
  entry.sha256 = r.sha256;
  const id = fileIdFor(r.name, new Set(files.map(f => f.id)));
  const p = inside(path.join(DATA, 'model-files'), id + '.json');
  fs.mkdirSync(path.dirname(p), { recursive: true });
  writeJsonAtomic(p, entry);
  return id;
}
export function startCivitaiInstall(b) {
  const dirs = civitaiDirs();
  const job = { id: crypto.randomUUID().slice(0, 8), name: String(b.name || '').slice(0, 120) || '下载中', folder: String(b.folder || ''), state: 'running', bytes: 0, total: 0, at: Date.now(), ctl: new AbortController() };
  civitaiJobs.push(job);
  if (civitaiJobs.length > 30) civitaiJobs.splice(0, civitaiJobs.length - 30);
  (async () => {
    try {
      const r = await civitaiInstall(b, { ...dirs, key: civitaiKey(), job, signal: job.ctl.signal });
      job.name = r.name; job.folder = r.folder; job.workflow = r.workflow; job.rel = r.name;
      try { job.registered = civitaiRegister(r, b); } catch { job.registered = ''; }
      resetModelScan(); // 下次看「模型文件」重新扫
      job.state = 'done';
    } catch (e) { job.state = e.message === '取消了' ? 'cancelled' : 'error'; job.error = e.message; }
  })();
  return civitaiJobView(job);
}

