// 代码版本：后台启动时记一次，页面定时来问「现在的代码比正在跑的新没有」。
// 后台代码（app/ 下除 public/ 以外的 .mjs、.ps1）变了要重启后台；只改了页面（app/public/）刷新页面就行。
// 版本 = git HEAD（没有 git 就是 null）+ 两组文件各自最后的修改时间。没提交的改动也算（看修改时间）。
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

const BACKEND_EXT = new Set(['.mjs', '.ps1']);

function newest(dir, filter, skip) {
  let max = 0;
  (function walk(d) {
    let list;
    try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (p !== skip) walk(p); continue; }
      if (!filter(e.name)) continue;
      try { max = Math.max(max, fs.statSync(p).mtimeMs); } catch { /* 刚好被删 */ }
    }
  })(dir);
  return Math.round(max);
}

const git = (root, args) => new Promise(res => execFile('git', args, { cwd: root, windowsHide: true, timeout: 3000 }, (err, out) => res(err ? null : String(out).trim())));

// 现在磁盘上的代码：{ head, backend, public }
export async function codeVersion(appDir) {
  const pub = path.join(appDir, 'public');
  return {
    head: await git(path.dirname(appDir), ['rev-parse', 'HEAD']),
    backend: newest(appDir, n => BACKEND_EXT.has(path.extname(n).toLowerCase()), pub),
    public: newest(pub, () => true),
  };
}

// 两个提交之间改了哪些后台文件（app/ 里 public/ 以外的）；问不到返回 null
const diffCache = new Map();
export async function backendFilesChanged(root, from, to) {
  const key = from + '..' + to;
  if (!diffCache.has(key)) {
    const out = await git(root, ['diff', '--name-only', from, to, '--', 'app']);
    diffCache.set(key, out == null ? null : out.split('\n').filter(Boolean));
  }
  const files = diffCache.get(key);
  return files && files.filter(f => isBackendFile(f));
}
export const isBackendFile = f => /^app\//.test(f) && !/^app\/public\//.test(f) && BACKEND_EXT.has(path.extname(f).toLowerCase());

// 比较：要不要重启后台（restart）、页面代码是不是比 pageVersion（页面打开时拿到的 public）新（reload）
// changedFiles：两次 HEAD 之间改了的后台文件（backendFilesChanged），HEAD 没变就不用给
export function compareVersions(boot, now, { pageVersion, changedFiles } = {}) {
  const restart = now.backend > boot.backend || (!!boot.head && !!now.head && boot.head !== now.head && (changedFiles == null || changedFiles.length > 0));
  const reload = pageVersion != null && now.public > Number(pageVersion);
  return { restart, reload: !restart && reload };
}
