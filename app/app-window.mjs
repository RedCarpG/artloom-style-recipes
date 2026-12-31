// 用 Edge / Chrome 开应用窗口、各在线工具网站窗口（从 server.mjs 拆出来的）。
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { siteWindows } from './site-windows.mjs';
import { APP_DIR } from './paths.mjs';

export const siteWins = siteWindows({ appDir: APP_DIR });

// 开应用窗口用的浏览器：Edge，没有找 Chrome（和 tools/start.ps1 的 Find-AppBrowser 一样查 App Paths），都没有返回 null
let appBrowserCache;
export function appBrowser() {
  if (appBrowserCache !== undefined) return Promise.resolve(appBrowserCache);
  if (process.platform !== 'win32') return Promise.resolve(appBrowserCache = null);
  const query = key => new Promise(res => execFile('reg.exe', ['query', key, '/ve'], { windowsHide: true }, (err, out) => {
    const m = !err && /REG_SZ\s+(.+)/.exec(out || '');
    const p = m && m[1].trim().replace(/^"|"$/g, '');
    res(p && fs.existsSync(p) ? p : null);
  }));
  return (async () => {
    for (const exe of ['msedge.exe', 'chrome.exe'])
      for (const hive of ['HKCU', 'HKLM']) {
        const p = await query(`${hive}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exe}`);
        if (p) return appBrowserCache = p;
      }
    return appBrowserCache = null;
  })();
}

// 用 Edge / Chrome 开一个窗口（id 记着是谁的）。没有可用的浏览器返回 false，页面自己想办法；不等窗口开好
export async function openWindow(id, url) {
  const exe = process.env.RECIPE_OPEN_DRYRUN ? 'dry' : await appBrowser(); // 测试用：不真开窗口，用假窗口
  if (!exe) return false;
  siteWins.open(id, exe, url).then(r => { if (r?.error) console.error('开窗口出错：', r.error); });
  return true;
}

