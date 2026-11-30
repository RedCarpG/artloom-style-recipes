// 从 ArtLoom 开的在线工具窗口（即梦、Midjourney……）：记住每个工具最近开的那个窗口，菜单里就能「刷新」它，不用再开一个。
// 怎么认窗口：标题会跟着网页变，不可靠，所以 app/open-site.ps1 开好窗口后输出它的句柄（hwnd）和进程号（pid），这里按工具 id 记着；
// app/site-window.ps1 查句柄还在不在、还是不是那个进程的（句柄会被别的窗口重用），在就带到前台、按 F5。
// 只记在内存里：ArtLoom 重启后就当没开（再点「打开」会另开一个）。只有 Windows 有窗口句柄，别的系统这里永远是空的。
// RECIPE_OPEN_DRYRUN：不跑 PowerShell，用假窗口（测试用）。值是文件路径时，文件里的 { "alive": [句柄…] } 就是「还开着的窗口」，
// 测试改这个文件来假装用户关了窗口；值是 1 就只记在内存里。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

// 跑一个 PowerShell 脚本，取它最后一行 JSON
function runPs(script, args) {
  return new Promise(resolve => {
    const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...args], { windowsHide: true });
    let out = '';
    p.stdout.on('data', c => out += c); p.stderr.on('data', c => out += c);
    p.on('error', e => resolve({ error: e.message }));
    p.on('close', code => {
      const line = out.trim().split(/\r?\n/).reverse().find(l => l.trim().startsWith('{'));
      try { resolve(JSON.parse(line)); } catch { resolve({ error: (code ? `退出码 ${code}：` : '') + out.trim().slice(0, 300) }); }
    });
  });
}

// 假窗口：开 = 发一个新句柄；还开着 = 句柄在 alive 里
function fakeWindows(dry) {
  const file = dry && dry !== '1' ? path.resolve(dry) : null;
  let mem = [], next = 1000;
  const read = () => { if (!file) return mem; try { return JSON.parse(fs.readFileSync(file, 'utf8')).alive || []; } catch { return []; } };
  const write = list => { if (file) fs.writeFileSync(file, JSON.stringify({ alive: list })); else mem = list; };
  return {
    open: async () => { const hwnd = next++; write([...read(), hwnd]); return { placed: true, how: 'dry', hwnd, pid: 1 }; },
    check: async list => ({ alive: list.filter(w => read().includes(w.hwnd)).map(w => w.hwnd) }),
    refresh: async w => read().includes(w.hwnd) ? { alive: true, focused: true, refreshed: true } : { alive: false },
  };
}

export function siteWindows({ appDir, dryRun = process.env.RECIPE_OPEN_DRYRUN } = {}) {
  const wins = new Map(); // 工具 id → { hwnd, pid } 或 { pending: Promise }
  const fake = dryRun ? fakeWindows(dryRun) : null;
  const ps = name => path.join(appDir, name);
  const arg = list => list.map(w => `${w.hwnd}:${w.pid}`).join(',');
  const real = {
    open: (browser, url) => runPs(ps('open-site.ps1'), ['-Browser', browser, '-Url', url]),
    check: list => runPs(ps('site-window.ps1'), ['-Action', 'check', '-Windows', arg(list)]),
    refresh: w => runPs(ps('site-window.ps1'), ['-Action', 'refresh', '-Windows', arg([w])]),
  };
  const impl = fake || real;

  // 等开窗口的脚本跑完（要等新窗口出来、摆好，几秒）才知道句柄；这期间也算「开着」
  async function settled(id) {
    const w = wins.get(id);
    if (!w?.pending) return w || null;
    await w.pending;
    return wins.get(id) || null;
  }

  return {
    // 开一个新窗口（「打开」「再开一个」）。不等它开好：返回的 Promise 是 open-site.ps1 的结果（日志用）
    open(id, browser, url) {
      const pending = impl.open(browser, url).then(r => {
        if (wins.get(id)?.pending === pending) {
          if (Number(r?.hwnd) > 0) wins.set(id, { hwnd: Number(r.hwnd), pid: Number(r.pid) || 0 });
          else wins.delete(id); // 没等到新窗口：不记，之前开的那个也不知道还在不在了
        }
        return r;
      });
      wins.set(id, { pending });
      return pending;
    },
    // 哪些工具的窗口还开着：[工具 id]。关了的顺手忘掉
    async openIds() {
      const ids = [...wins.keys()];
      const list = [];
      for (const id of ids) { const w = await settled(id); if (w) list.push({ id, ...w }); }
      if (!list.length) return [];
      const r = await impl.check(list);
      if (!Array.isArray(r?.alive)) return []; // 查不了（PowerShell 出错）：当都没开，页面显示「打开」
      const alive = new Set(r.alive.map(Number));
      for (const w of list) if (!alive.has(w.hwnd) && wins.get(w.id)?.hwnd === w.hwnd) wins.delete(w.id);
      return list.filter(w => alive.has(w.hwnd)).map(w => w.id);
    },
    // 把这个工具开着的窗口带到前台并刷新。{ alive: false } = 窗口关了（或者没记着），已经忘掉
    async refresh(id) {
      const w = await settled(id);
      if (!w) return { alive: false };
      const r = await impl.refresh(w);
      if (!r?.alive && wins.get(id)?.hwnd === w.hwnd) wins.delete(id);
      return r || { alive: false };
    },
  };
}
