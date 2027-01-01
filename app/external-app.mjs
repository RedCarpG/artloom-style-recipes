// 设置里选的外部软件（图片软件 external-edit.mjs、3D 查看软件 open-model.mjs 共用）：找装了哪些、存选了哪个、启动。
// 程序只能在本机设置里选，打开的请求带不进来；文件路径是单独的启动参数，不拼命令行。没选就交给系统的默认程序。
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { startDetached } from './open-file.mjs';
import { APP_DIR, readSettings, updateSettings } from './paths.mjs';

// known：[[名字（或按路径起名的函数）, 相对安装位置的路径]]，* 是版本号那一段，几个版本取最新的。只列真的装着的
export function findApps(known, roots) {
  const out = [];
  for (const root of roots) for (const [name, pat] of known) {
    let at = [root];
    for (const seg of pat.split('/')) {
      if (!seg.includes('*')) { at = at.map(d => path.join(d, seg)); continue; }
      const re = new RegExp('^' + seg.split('*').map(s => s.replace(/[.\\+?^${}()|[\]]/g, '\\$&')).join('.*') + '$', 'i');
      at = at.flatMap(d => { try { return fs.readdirSync(d).filter(n => re.test(n)).map(n => path.join(d, n)); } catch { return []; } });
    }
    const hit = at.filter(p => fs.existsSync(p)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).pop(), label = hit && (typeof name === 'function' ? name(hit) : name);
    if (hit && !out.some(e => e.name === label || e.path === hit)) out.push({ name: label, path: hit });
  }
  return out;
}
// 安装文件夹，加各个盘的根目录（免安装版、装在别的盘的）和 Steam 库。测试用 RECIPE_APP_ROOTS 指到临时文件夹
function programRoots() {
  if (process.env.RECIPE_APP_ROOTS != null) return process.env.RECIPE_APP_ROOTS.split(path.delimiter).filter(Boolean);
  if (process.platform !== 'win32') return [];
  const { ProgramFiles: a, 'ProgramFiles(x86)': b, LOCALAPPDATA: c } = process.env;
  const drives = [...'CDEFGHIJKLMNOPQRSTUVWXYZ'].map(d => d + ':\\').filter(d => fs.existsSync(d));
  return [a, b, c && path.join(c, 'Programs'), ...drives].filter(Boolean);
}
// 系统里有没有能打开这种文件的默认程序。只在明确没有时返回 false；查不了（不是 Windows、脚本出错）就照常交给系统
function hasDefault(ext) {
  if (process.env.RECIPE_DEFAULT_APP) return Promise.resolve(process.env.RECIPE_DEFAULT_APP !== 'none'); // 测试用
  if (process.platform !== 'win32') return Promise.resolve(true);
  return new Promise(ok => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(APP_DIR, 'default-app.ps1'), '-Ext', ext], { windowsHide: true, timeout: 15000 }, (e, out) => ok(!!e || out.trim() !== 'none')));
}

// key：存在本机设置的哪一项；what：界面上的叫法；argsFor(程序, 文件)：不能直接把文件当参数的软件另给参数
export function externalApp({ key, what, known, argsFor = (_, file) => [file] }) {
  let scan = null; // 找一遍要看好几个盘，一分钟内不重复找
  const findAll = () => (scan && Date.now() - scan.at < 60e3 ? scan : scan = { at: Date.now(), list: findApps(known, programRoots()) }).list;
  const view = () => {
    const own = readSettings()[key] || '', found = findAll();
    return { path: own, name: own ? found.find(e => e.path === own)?.name || path.basename(own).replace(/\.(exe|app)$/i, '') : '', missing: !!own && !fs.existsSync(own), found };
  };
  return {
    view,
    set(p) {
      const s = String(p || '').trim().replace(/^"(.*)"$/, '$1');
      if (s) {
        if (!path.isAbsolute(s) || !fs.existsSync(s)) throw new Error('找不到此程序，请填写完整路径');
        // 直接当程序启动：只收程序本身，脚本、文档不收
        if (process.platform === 'win32' ? !/\.exe$/i.test(s) : fs.statSync(s).isDirectory() && !/\.app$/.test(s)) throw new Error(`请选择${what}的程序文件` + (process.platform === 'win32' ? '（.exe）' : ''));
      }
      updateSettings(x => { if (s) x[key] = s; else delete x[key]; });
      return view();
    },
    // 要先选一个才打得开：返回原因，页面据此弹出选择；能打开返回空
    async why(file) {
      const app = view(), ext = path.extname(file).toLowerCase();
      return app.missing ? '原来选择的程序已不存在' : !app.path && !await hasDefault(ext) ? `系统没有可用的 ${ext.slice(1).toUpperCase()} 默认程序` : '';
    },
    // 返回用了哪个软件（显示用）
    async launch(file) {
      const app = view();
      if (app.missing) throw new Error(`设置中的${what}已不存在，请在「设置」中重新选择：${app.path}`);
      // 没选就交给系统：Windows 是这种文件默认用的那个程序
      const [cmd, args] = app.path ? (process.platform === 'darwin' && /\.app$/.test(app.path) ? ['open', ['-a', app.path, file]] : [app.path, argsFor(app.path, file)])
        : process.platform === 'win32' ? ['explorer.exe', [file]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [file]];
      await startDetached(cmd, args, what);
      return app.name || '系统默认软件';
    },
  };
}
