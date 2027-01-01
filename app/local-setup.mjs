// 「本机出图」安装（「模型」页最上面的面板，public/local-setup.js）：没装 ComfyUI 就装便携版，再把选的模型缺的文件下齐。
// GET /api/local-setup 给现状（显卡、ComfyUI、能一键装的模型、硬盘、正在做的那一单），POST start / cancel。
// 一次一单，任务在内存里；中断了（取消、关 ArtLoom、断网）下好的部分留着 .part，再点接着下。
// 模型只装档案里写了 download（Hugging Face 的 repo、path）和 sha256 的：页面只传方案编号，地址和哈希都从档案读，用镜像下也照样比哈希。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA, readSettings, updateSettings } from './paths.mjs';
import { listModels } from './cards.mjs';
import { listModelFiles } from './schemes.mjs';
import { comfyConfig, resetModelScan } from './comfy-jobs.mjs';
import { comfyModelsDir } from './comfy.mjs';
import { modelCheck } from './draw-choices.mjs';
import { loadCatalog, rateModel } from './model-fit.mjs';
import { CANCELLED, fetchFile } from './fetch-file.mjs';
import { INSTALLED_BYTES, NEED_BYTES, installPortable, listDrives, portableAsset } from './comfy-portable.mjs';

const HF = 'https://huggingface.co', MIRROR = 'https://hf-mirror.com';
const SPARE = 2 * 2 ** 30; // 下完至少还剩这么多
const hfBase = mirror => (process.env.RECIPE_HF_URL || (mirror ? MIRROR : process.env.HF_ENDPOINT || HF)).replace(/\/+$/, '');
const gb = b => `${(b / 2 ** 30).toFixed(b >= 10 * 2 ** 30 ? 0 : 1)} GB`;
const canInstall = () => process.platform === 'win32' || !!process.env.RECIPE_COMFY_PORTABLE_URL;
const canFetch = f => !!(f?.download?.repo && f.download.path && f.sha256 && f.bytes && f.folder);

// 一个方案：要哪些文件、缺哪些、缺的能不能一键下。optional 的（只有带参考图才要的）不算
function planOf(m, files = listModelFiles(DATA)) {
  const need = modelCheck(m, { comfy: true, anyway: true }).files.filter(f => !f.optional);
  const list = need.map(f => ({ ...f, file: f.file, mf: files.find(x => x.file === f.file) }));
  const missing = list.filter(f => !f.found);
  return { missing: missing.map(f => f.mf).filter(Boolean), ok: list.length > 0 && missing.every(f => canFetch(f.mf)), bytes: missing.reduce((a, f) => a + (f.mf?.bytes || 0), 0) };
}

let job = null;
export const setupBusy = () => job?.state === 'running';
const jobView = () => job && { id: job.id, state: job.state, step: job.step, error: job.error, offline: job.offline, model: job.model, root: job.root, at: job.at,
  stage: job.stage, file: job.file, bytes: job.bytes, total: job.total, speed: job.speed, stageAt: job.stageAt };

export async function setupState(hw) {
  const home = comfyConfig().home, cat = loadCatalog(DATA).models, files = listModelFiles(DATA);
  const models = listModels().filter(m => m.comfy?.workflow && !m._error).map(m => {
    const p = planOf(m, files);
    if (!p.ok) return null;
    const c = cat.find(x => x.schemes?.includes(m.id)), fit = c && rateModel(c, hw);
    return { id: m.id, name: m.name, line: m.goodFor || c?.note || '', bytes: p.bytes, ready: !!home && !p.missing.length, license: c?.licenseShort || '', fit: fit ? { status: fit.status, reasons: fit.quants[Math.max(0, fit.rec)]?.fit.reasons || [] } : null };
  }).filter(Boolean);
  // 推荐：能跑的里挑清单写了 starter 的，没有就第一个
  const runs = models.filter(m => m.fit?.status !== 'no'), rec = runs.find(m => cat.some(c => c.starter && c.schemes?.includes(m.id))) || runs[0];
  const gpuOk = !!portableAsset(hw?.gpu);
  return { home, platform: process.env.RECIPE_COMFY_PORTABLE_URL ? 'win32' : process.platform, gpu: { name: hw?.gpu || '', vram: hw?.vram || null, ok: gpuOk, known: !!(hw?.gpu || hw?.vram || hw?.shared) }, canInstall: canInstall() && gpuOk, comfyBytes: INSTALLED_BYTES, needBytes: NEED_BYTES,
    drives: home || !canInstall() ? [] : process.env.RECIPE_COMFY_INSTALL_ROOT ? [{ root: process.env.RECIPE_COMFY_INSTALL_ROOT, free: 2 ** 40 }] : await listDrives(),
    models, recommended: rec?.id || '', mirror: readSettings().hfMirror === true, job: jobView() };
}

// 开始：{ model, root?（ComfyUI 装到哪个盘）, mirror? }。先把装不了的都查出来，再开始下
export async function startSetup(b, hw) {
  if (setupBusy()) throw new Error('正在安装，请等待完成');
  const m = listModels().find(x => x.id === b.model);
  if (!m) throw new Error('没有这个模型：' + b.model);
  const plan = planOf(m);
  if (!plan.ok) throw new Error('此模型不支持一键下载，请从下载页手动下载');
  let home = comfyConfig().home, root = '';
  const free = dir => { const s = fs.statfsSync(dir); return Number(s.bavail) * Number(s.bsize); };
  if (!home) {
    if (!canInstall()) throw new Error('一键安装仅支持 Windows');
    const st = await setupState(hw);
    if (!st.canInstall) throw new Error('一键安装仅支持 NVIDIA 显卡');
    root = (st.drives.find(d => d.root === b.root) || (b.root ? null : st.drives[0]))?.root || '';
    if (!root) throw new Error('找不到可用的硬盘：' + (b.root || ''));
  }
  const need = (home ? 0 : NEED_BYTES) + plan.bytes, where = home ? comfyModelsDir(home) : root;
  if (home && !fs.existsSync(where)) throw new Error(`未找到 ${where}，请检查 ComfyUI 位置`);
  // 已经下了一半的不重复算
  const have = home ? plan.missing.reduce((a, f) => { try { return a + fs.statSync(path.join(where, f.folder, f.file + '.part')).size; } catch { return a; } }, 0) : 0;
  const left = free(where);
  if (left < need - have + SPARE) throw new Error(`硬盘空间不足：需要约 ${gb(need - have + SPARE)}，剩余 ${gb(left)}`);
  if (setupBusy()) throw new Error('正在安装，请等待完成');
  if (typeof b.mirror === 'boolean') updateSettings(s => { if (b.mirror) s.hfMirror = true; else delete s.hfMirror; });
  const mirror = typeof b.mirror === 'boolean' ? b.mirror : readSettings().hfMirror === true;
  const j = job = { id: crypto.randomUUID().slice(0, 8), state: 'running', model: m.id, root, at: Date.now(), step: home ? 'model' : 'comfy', stage: 'download', file: '', bytes: 0, total: 0, speed: 0, stageAt: Date.now(), ctl: new AbortController() };
  // 进度：速度按最近几秒算
  let mark = null;
  const track = base => p => {
    if (p.stage !== j.stage) { j.stageAt = Date.now(); mark = null; j.speed = 0; }
    j.stage = p.stage; j.bytes = base + (p.bytes || 0); if (!base && !j.fixed) j.total = p.total || 0;
    const now = Date.now();
    if (!mark) mark = { at: now, bytes: j.bytes };
    else if (now - mark.at > 3000) { j.speed = Math.max(0, (j.bytes - mark.bytes) / (now - mark.at) * 1000); mark = { at: now, bytes: j.bytes }; }
  };
  (async () => {
    try {
      const signal = j.ctl.signal;
      if (!home) {
        j.file = 'ComfyUI';
        home = await installPortable({ root, gpu: hw?.gpu, signal, onProgress: track(0) });
        updateSettings(s => { s.comfyHome = home; });
      }
      j.step = 'model'; j.fixed = true; j.total = plan.bytes;
      let done = 0;
      for (const f of plan.missing) {
        j.file = f.short || f.name || f.file;
        const dest = path.join(comfyModelsDir(home), f.folder, f.file);
        const url = `${hfBase(mirror)}/${f.download.repo}/resolve/main/${f.download.path.split('/').map(encodeURIComponent).join('/')}`;
        if (!fs.existsSync(dest)) await fetchFile(url, dest, { bytes: f.bytes, sha256: f.sha256, signal, onProgress: track(done) });
        done += f.bytes; j.bytes = done;
      }
      // 停用过的：装好了就启用，不然出图时选不到
      updateSettings(s => { if (Array.isArray(s.models) && !s.models.includes(m.id)) s.models = [...s.models, m.id]; });
      j.state = 'done';
    } catch (e) {
      j.state = e.message === CANCELLED ? 'cancelled' : 'error'; j.error = e.message;
      j.offline = !!e.offline && j.step === 'model' && !mirror; // 换镜像有没有用
    } finally { resetModelScan(); }
  })();
  return jobView();
}
export function cancelSetup() {
  if (setupBusy()) job.ctl.abort();
  return jobView();
}
// 做完、失败的那条看过了：收掉
export function dismissSetup() { if (!setupBusy()) job = null; return { job: jobView() }; }
