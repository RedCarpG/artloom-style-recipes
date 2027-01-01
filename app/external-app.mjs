// 设置里选的外部软件（图片软件 external-edit.mjs、3D 查看软件 open-model.mjs 共用）：找装了哪些、存选了哪个、启动。
// 程序只能在本机设置里选，打开的请求带不进来；文件路径是单独的启动参数，不拼命令行。没选就交给系统的默认程序。
import fs from 'node:fs';
import path from 'node:path';
import { startDetached } from './open-file.mjs';
import { readSettings, updateSettings } from './paths.mjs';

// known：[[名字, 相对安装位置的路径]]，* 是版本号那一段。只列真的装着的
export function findApps(known, roots) {
  const out = [];
  for (const root of roots) for (const [name, pat] of known) {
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

// key：存在本机设置的哪一项；what：界面上的叫法；argsFor(程序, 文件)：不能直接把文件当参数的软件另给参数
export function externalApp({ key, what, known, argsFor = (_, file) => [file] }) {
  const view = () => {
    const own = readSettings()[key] || '', found = findApps(known, programRoots());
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
