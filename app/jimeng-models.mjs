// 即梦能出图的模型：问即梦 CLI（dreamina-canvas model ls --type image），整理成「生成…」对话框要的样子。
// 用带参考图（i2i）那一档的规格：比例、分辨率、一次几张、参考图最多几张。
//
// CLI 问一次要 5 秒左右，所以不让页面等：
// - 问到的存一份在 tmp/quick/jimeng-models.json，有就直接用（过了一小时也先用着），同时在后台重新问；
// - 一份都还没有时先给 FALLBACK（Seedream 5.5），后台问好了页面再取一次就有了（返回里 pending: true）；
// - 问失败了不丢掉旧的，原因记在 error 里、打到 app/server.log。
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

// CLI 查不到时用的：和 tools/draw.mjs 的默认模型一样
export const FALLBACK = [{ jimengModel: 'seedream_5.5', name: 'Seedream 5.5', ratios: ['1:1', '3:4', '16:9', '4:3', '9:16', '2:3', '3:2', '21:9'],
  resolutions: ['1.5K', '2K', '3K'], defaultResolution: '2K', countMin: 1, countMax: 8, maxRefs: 10 }];

const flagOf = (mode, f) => (mode?.flags || []).find(x => x.flag === f) || {};
// CLI 的 JSON（{ data: { items: [...] } }）→ [{ jimengModel, name, ratios, resolutions, defaultResolution, countMin, countMax, maxRefs }]
export function parseJimengModels(json) {
  const out = [];
  for (const m of json?.data?.items || []) {
    if (m.type !== 'image') continue;
    const mode = (m.modes || []).find(x => x.name === 'i2i') || (m.modes || [])[0];
    if (!mode) continue;
    const res = flagOf(mode, '--resolution'), cnt = flagOf(mode, '--count');
    out.push({
      jimengModel: m.model, name: m.displayName || m.model,
      ratios: flagOf(mode, '--ratio').values || FALLBACK[0].ratios,
      resolutions: res.values || ['2K'],
      // 默认 2K（设定图要看细节）；没有 2K 的用它自己的默认
      defaultResolution: (res.values || []).includes('2K') ? '2K' : res.defaultValue || (res.values || [])[0] || '2K',
      countMin: cnt.min || 1, countMax: cnt.max || cnt.min || 1,
      maxRefs: mode.references?.max ?? 0,
    });
  }
  // Seedream 5.5 排第一（ArtLoom 里验证最多的），别的照 CLI 的顺序
  return out.sort((a, b) => (b.jimengModel === 'seedream_5.5') - (a.jimengModel === 'seedream_5.5'));
}

// CLI 的输出里找那一行 JSON（前后可能有提示文字）
export function parseCliOutput(stdout) {
  const lines = String(stdout || '').trim().split(/\r?\n/).filter(l => l.trim().startsWith('{'));
  for (const l of lines.reverse()) { try { const j = JSON.parse(l); if (j?.data?.items) return j; } catch { /* 下一行 */ } }
  return null;
}

let mem = null;            // { at, list }
let refreshing = null;     // 正在问 CLI 的 Promise
let lastError = null;      // 上一次问失败的原因
const cacheFile = root => path.join(root, 'tmp', 'quick', 'jimeng-models.json');

function askCli(root) {
  const local = path.join(root, '.local', 'bin', 'dreamina-canvas.exe');
  const exe = fs.existsSync(local) ? local : 'dreamina-canvas';
  const env = { ...process.env, DREAMINA_CANVAS_STATE_DIR: process.env.DREAMINA_CANVAS_STATE_DIR || path.join(root, 'tmp', 'jimeng-state') };
  return new Promise(resolve => execFile(exe, ['model', 'ls', '--type', 'image', '--format', 'json', '--non-interactive'],
    { env, cwd: root, windowsHide: true, timeout: 60000, maxBuffer: 16 << 20 }, (err, stdout, stderr) => {
      const json = parseCliOutput(stdout), list = json && parseJimengModels(json);
      if (list?.length) return resolve({ list });
      const why = err ? (err.code === 'ENOENT' ? '未找到即梦 CLI（tools\\setup.ps1 装）' : err.killed ? 'CLI 60 秒未响应' : err.message)
        : '输出里没有模型列表';
      resolve({ error: `${why}${stderr ? '：' + String(stderr).trim().slice(0, 300) : ''}${!json && stdout ? '｜输出开头：' + String(stdout).trim().slice(0, 200) : ''}` });
    }));
}

// 后台问一次（同时只问一个）；问到了存盘
export function refreshJimengModels(root) {
  refreshing ||= askCli(root).then(r => {
    refreshing = null;
    if (r.list) {
      mem = { at: Date.now(), list: r.list }; lastError = null;
      try { fs.mkdirSync(path.dirname(cacheFile(root)), { recursive: true }); fs.writeFileSync(cacheFile(root), JSON.stringify(mem, null, 2)); } catch { /* 存不了下次再问 */ }
    } else { lastError = r.error; console.error('问即梦 CLI 有哪些模型失败了：' + r.error); }
    return mem?.list || null;
  });
  return refreshing;
}

// 马上返回：{ list, pending（后台正在第一次问）, error }。问失败过就不算 pending（没装 CLI 的电脑每次都会失败，页面不能一直等），后台照样再问
export function jimengModels(root) {
  if (!mem) { try { const d = JSON.parse(fs.readFileSync(cacheFile(root), 'utf8')); if (d?.list?.length) mem = d; } catch { /* 还没存过 */ } }
  if (!mem || Date.now() - mem.at > 3600e3) refreshJimengModels(root);
  return { list: mem?.list || FALLBACK, pending: !mem && !lastError && !!refreshing, error: lastError };
}
