// ComfyUI 插件（custom_nodes）：缺节点时一键装、已装的更新和卸载。
//
// 只装可信名单里的插件：名单不从网上搜，只来自模型文件档案（model-files/*.json）、出图方案（models/*.json）、
// 工作流映射（workflows/*.map.json）里写明的 plugins: [{ name, repo, nodes: [节点类型…], dir? }]。
// 默认的在 app/defaults，数据文件夹同名的文件优先（layeredFiles），所以数据文件夹能改、能加。
// 节点类型 → 插件的对应关系也只看这些 nodes。
//
// 装：git clone 进 ComfyUI 的 custom_nodes/<dir>，有 requirements.txt 就用 ComfyUI 自带的 Python
// （便携版的 python_embeded\python.exe，不是系统 Python、也不是 comfy-cli 的）`-m pip install -r`。
// 更新：git pull --ff-only + 重装依赖。卸载：删掉 custom_nodes/<dir>。装完、更新完、卸完都要重启 ComfyUI 才生效。
// 页面上每次都先弹确认框（装插件就是在本机跑别人的代码）；后台一次只做一件，ComfyUI 正在出图时不做。
// 任务在内存里（重启 ArtLoom 就没了），页面每秒问 /api/comfy/plugins/jobs。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { layeredFiles } from './datadir.mjs';

const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const DIR_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

// 仓库地址只认 https://（和 file://，本机仓库，测试用）；不能以 - 开头（免得被 git 当成选项）
export function normRepo(repo) {
  const r = String(repo || '').trim();
  if (!/^(https:\/\/[^\s"'<>]+|file:\/\/\/?[^\s"'<>]+)$/i.test(r)) return '';
  return r.replace(/\/+$/, '');
}
// custom_nodes 下的文件夹名：写了 dir 用 dir，没写用仓库地址最后一段（去掉 .git）
export function pluginDirName(p) {
  const d = p.dir ? String(p.dir) : String(p.repo || '').replace(/\/+$/, '').split('/').pop().replace(/\.git$/i, '');
  return DIR_RE.test(d) && d !== '..' ? d : '';
}

// 一份档案里写的 plugins → 整理好的；写错的进 bad
export function cleanPlugins(list, from) {
  const ok = [], bad = [];
  for (const p of Array.isArray(list) ? list : []) {
    const repo = normRepo(p?.repo), dir = repo ? pluginDirName({ ...p, repo }) : '';
    const name = String(p?.name || dir || '').trim().slice(0, 80);
    if (!repo || !dir) { bad.push({ from, name: name || String(p?.repo || '?'), why: !repo ? '仓库地址要写 https://…' : '认不出文件夹名（写 dir）' }); continue; }
    ok.push({ name, repo, dir, nodes: (Array.isArray(p.nodes) ? p.nodes : []).filter(n => typeof n === 'string' && n.trim()).map(n => n.trim()), from: [from] });
  }
  return { ok, bad };
}

// 可信名单：[{ name, repo, dir, nodes, from: ['model-files/noob-ipadapter', …] }]，同一个仓库的合并。
// 同一个文件夹名对上两个不同的仓库：先来的算，后来的进 bad
export function trustedPlugins(data) {
  const sources = [];
  for (const kind of ['model-files', 'models']) for (const f of layeredFiles(data, kind)) sources.push({ kind, f });
  for (const f of layeredFiles(data, 'workflows', n => n.endsWith('.map.json'))) sources.push({ kind: 'workflows', f });
  const byDir = new Map(), bad = [];
  for (const { kind, f } of sources) {
    let j;
    try { j = readJson(f.file); } catch { continue; }
    if (!j?.plugins) continue;
    const from = `${kind}/${f.name.replace(/(\.map)?\.json$/, '')}`;
    const r = cleanPlugins(j.plugins, from);
    bad.push(...r.bad);
    for (const p of r.ok) {
      const k = p.dir.toLowerCase(), had = byDir.get(k);
      if (!had) { byDir.set(k, p); continue; }
      if (had.repo.replace(/\.git$/i, '').toLowerCase() !== p.repo.replace(/\.git$/i, '').toLowerCase()) { bad.push({ from, name: p.name, why: `文件夹 ${p.dir} 已经是 ${had.repo} 的了` }); continue; }
      had.nodes = [...new Set([...had.nodes, ...p.nodes])];
      if (!had.from.includes(from)) had.from.push(from);
    }
  }
  return { plugins: [...byDir.values()].sort((a, b) => a.name.localeCompare(b.name)), bad };
}

// 缺的节点 → { plugins: [{ dir, name, repo, nodes: 缺的里归它的 }], unknown: [没有可信来源的节点] }
export function pluginsForNodes(missing, plugins) {
  const out = new Map(), unknown = [];
  for (const n of missing || []) {
    const p = plugins.find(x => x.nodes.includes(n));
    if (!p) { unknown.push(n); continue; }
    if (!out.has(p.dir)) out.set(p.dir, { dir: p.dir, name: p.name, repo: p.repo, nodes: [] });
    out.get(p.dir).nodes.push(n);
  }
  return { plugins: [...out.values()], unknown };
}

// ---- 本机环境：ComfyUI 在哪、custom_nodes、自带的 Python、git ----
export const comfyPython = home => path.join(home, 'python_embeded', 'python.exe');
export const customNodesDir = home => path.join(home, 'ComfyUI', 'custom_nodes');
const gitCmd = () => process.env.RECIPE_GIT || 'git';
const gitOk = new Map(); // 找到过就记住（装了 git 不用重启也能认，没找到的每次再问）
export async function gitVersion() {
  const cmd = gitCmd();
  if (gitOk.has(cmd)) return gitOk.get(cmd);
  try {
    const r = await run(cmd, ['--version'], { timeoutMs: 10000 });
    gitOk.set(cmd, r.out.trim().replace(/^git version\s*/i, '') || '?');
  } catch { return ''; }
  return gitOk.get(cmd);
}
// { home, customNodes, python, git, reason }：reason 不空 = 装、更新做不了（页面上按钮变灰，悬停写这个）
export async function pluginEnv(home) {
  const git = await gitVersion();
  const env = { home: home || '', customNodes: home ? customNodesDir(home) : '', python: !!home && fs.existsSync(comfyPython(home)), git, reason: '' };
  if (!home) env.reason = '没找到 ComfyUI：先在「模型」页选好 ComfyUI 的文件夹';
  else if (!fs.existsSync(path.join(home, 'ComfyUI'))) env.reason = `${home} 下面没有 ComfyUI 文件夹，ComfyUI 位置选对了吗？`;
  else if (!env.python) env.reason = 'ComfyUI 文件夹里没有自带的 Python（python_embeded\\python.exe，便携版才有），插件的依赖装不了，请手动装';
  else if (!git) env.reason = '没找到 git：先装 Git（git-scm.com），再重启 ArtLoom';
  return env;
}
// 每个可信插件在本机装没装：installed（文件夹在）、git（是 git 克隆的，能更新）
export function pluginStates(plugins, home) {
  return plugins.map(p => {
    const dir = home ? path.join(customNodesDir(home), p.dir) : '';
    const installed = !!dir && fs.existsSync(dir);
    return { ...p, installed, git: installed && fs.existsSync(path.join(dir, '.git')), requirements: installed && fs.existsSync(path.join(dir, 'requirements.txt')) };
  });
}

// ---- 跑命令：stdout、stderr 合起来留最后几十行，进度用最后一行 ----
export function run(cmd, args, { cwd, timeoutMs = 10 * 60e3, onLine } = {}) {
  return new Promise((resolve, reject) => {
    let out = '', child;
    try {
      child = spawn(cmd, args, { cwd, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', PIP_DISABLE_PIP_VERSION_CHECK: '1', PYTHONIOENCODING: 'utf-8' } });
    } catch (e) { return reject(new Error(`${path.basename(cmd)} 没跑起来：${e.message}`)); }
    const t = setTimeout(() => { child.kill(); }, timeoutMs);
    const add = c => {
      out = (out + c.toString('utf8')).slice(-20000);
      const last = out.split(/[\r\n]+/).map(s => s.trim()).filter(Boolean).pop();
      if (last) onLine?.(last.slice(0, 200));
    };
    child.stdout.on('data', add); child.stderr.on('data', add);
    child.on('error', e => { clearTimeout(t); reject(new Error(`${path.basename(cmd)} 没跑起来：${e.message}`)); });
    child.on('close', code => {
      clearTimeout(t);
      if (code === 0) return resolve({ out });
      const tail = out.split(/[\r\n]+/).map(s => s.trim()).filter(Boolean).slice(-6).join('\n');
      reject(Object.assign(new Error(`${path.basename(cmd)} 出错（退出码 ${code}）${tail ? '：\n' + tail : ''}`), { out }));
    });
  });
}

// 装、更新、卸载（不查可信、不查忙不忙，调用的地方查）。step(文字) 报进度。runner 换掉 = 测试里不真跑 pip
export async function doPluginTask(action, p, home, { step = () => {}, runner = run, onLine } = {}) {
  const base = customNodesDir(home), dir = path.join(base, p.dir);
  if (path.dirname(dir) !== base) throw new Error('插件文件夹名不对：' + p.dir);
  const pip = async () => {
    if (!fs.existsSync(path.join(dir, 'requirements.txt'))) return false;
    step('用 ComfyUI 自带的 Python 装依赖');
    try { await runner(comfyPython(home), ['-m', 'pip', 'install', '-r', 'requirements.txt'], { cwd: dir, timeoutMs: 30 * 60e3, onLine }); }
    catch (e) { throw new Error(`代码${action === 'update' ? '更新' : '下载'}好了，装依赖没成功（可以点「更新」再试）：${e.message}`); }
    return true;
  };
  if (action === 'install') {
    if (fs.existsSync(dir)) throw new Error(`已经有 custom_nodes\\${p.dir} 这个文件夹了`);
    fs.mkdirSync(base, { recursive: true });
    step('下载代码（git clone）');
    try { await runner(gitCmd(), ['clone', '--depth', '1', '--progress', '--', p.repo, dir], { cwd: base, timeoutMs: 10 * 60e3, onLine }); }
    catch (e) { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); throw new Error('下载没成功：' + e.message); }
    return { pip: await pip() };
  }
  if (action === 'update') {
    if (!fs.existsSync(path.join(dir, '.git'))) throw new Error(`custom_nodes\\${p.dir} 不是用 git 装的，没法更新；先卸载再装`);
    step('下载新代码（git pull）');
    try { await runner(gitCmd(), ['-C', dir, 'pull', '--ff-only'], { cwd: dir, timeoutMs: 10 * 60e3, onLine }); }
    catch (e) { throw new Error('更新没成功（本机改过插件的文件就拉不下来）：' + e.message); }
    return { pip: await pip() };
  }
  if (action === 'uninstall') {
    if (!fs.existsSync(dir)) throw new Error(`custom_nodes\\${p.dir} 已经没有了`);
    step('删掉插件文件夹');
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    return {};
  }
  throw new Error('不认识的操作：' + action);
}

// ---- 后台任务 ----
export const pluginJobs = [];
export const pluginBusy = () => pluginJobs.find(j => j.state === 'running') || null;
export const pluginJobView = j => ({ id: j.id, action: j.action, dir: j.dir, name: j.name, state: j.state, step: j.step, line: j.line, error: j.error, pip: j.pip, at: j.at, doneAt: j.doneAt });
export const ACTION_NAMES = { install: '安装', update: '更新', uninstall: '卸载' };
// action：install | update | uninstall；dir：可信名单里的插件；ctx：{ data, home, comfyBusy(): 正在出图的说明或空 }
export async function startPluginJob(action, dir, { data, home, comfyBusy }) {
  if (!ACTION_NAMES[action]) throw new Error('不认识的操作：' + action);
  const p = trustedPlugins(data).plugins.find(x => x.dir.toLowerCase() === String(dir || '').toLowerCase());
  if (!p) throw new Error('这个插件不在可信名单里（只装模型档案、工作流里写明的插件）：' + dir);
  if (action !== 'uninstall') {
    const env = await pluginEnv(home);
    if (env.reason) throw new Error(env.reason);
  } else if (!home) throw new Error('没找到 ComfyUI：先在「模型」页选好 ComfyUI 的文件夹');
  const have = fs.existsSync(path.join(customNodesDir(home), p.dir));
  if (action === 'install' && have) throw new Error(`已经有 custom_nodes\\${p.dir} 了，要新代码点「更新」`);
  if (action !== 'install' && !have) throw new Error(`custom_nodes 里没有 ${p.dir}，还没装`);
  const busy = await comfyBusy?.();
  if (busy) throw new Error(busy);
  const run = pluginBusy(); // 放在最后一个 await 后面：两个请求前后脚来也只有一个能开始
  if (run) throw new Error(`正在${ACTION_NAMES[run.action]} ${run.name}，等它做完`);
  const job = { id: crypto.randomUUID().slice(0, 8), action, dir: p.dir, name: p.name, state: 'running', step: '准备', line: '', at: Date.now() };
  pluginJobs.push(job);
  if (pluginJobs.length > 20) pluginJobs.splice(0, pluginJobs.length - 20);
  (async () => {
    try {
      const r = await doPluginTask(action, p, home, { step: s => { job.step = s; job.line = ''; }, onLine: l => { job.line = l; } });
      job.pip = !!r.pip;
      job.state = 'done';
    } catch (e) { job.state = 'error'; job.error = e.message; }
    finally { job.step = ''; job.doneAt = Date.now(); }
  })();
  return pluginJobView(job);
}
