// 「问 AI」的 PreToolUse 钩子（Read / Glob / Grep 都过这里）：
// - 只让读规定的地方：--root 给的文件夹（数据文件夹、卡片 refFolder 指向的参考图文件夹、ArtLoom skill、默认模型档案）和缩略图文件夹。
//   别的路径拒绝，回一句 AI 看得懂的原因。路径先规范化（大小写、..、正反斜杠、::full、~、符号链接和盘符别名都解开）再比。
// - AI 要看图时，换成长边 1024 的缩略图，省 token。原图动辄 2000 像素、十几 MB，一张大约 2800 token；缩略图大约 800。
//   路径末尾写 ::full 就看原图（系统提示词里告诉了 AI）。缩略图做不出来就照常看原图。
// - 盲评打分时（--blind）不让读配方的 recipe.json：里面有用户自己打的分和评价
// 用法：node chat-hook.mjs <缩略图文件夹> [--blind] [--root <文件夹>]...，从 stdin 读钩子 JSON
// 钩子自己出错时退出码 2（Claude Code 把它当拒绝），不能因为出错就放行
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FULL = '::full';
const WIN = process.platform === 'win32';

// 磁盘上真实的绝对路径：符号链接、目录联接、subst 盘符、8.3 短名都解开；文件还不存在就解开最深的那层已有的文件夹再接上后面
export function realish(p) {
  let cur = path.resolve(p), rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync.native(cur), ...rest); } catch { /* 还不存在 */ }
    const up = path.dirname(cur);
    if (up === cur) return path.join(cur, ...rest);
    rest.unshift(path.basename(cur)); cur = up;
  }
}
const norm = p => { let s = realish(p).replace(/[\\/]+$/, ''); if (WIN) s = s.toLowerCase(); return s; };

export function inside(p, roots) {
  const t = norm(p);
  return roots.some(r => { const n = norm(r); return t === n || t.startsWith(n + path.sep); });
}

// 工具要碰的路径（还没和 cwd 拼）：Read 的 file_path，Glob / Grep 的 path（空的就是 cwd，算允许）
// Glob 的 pattern、Grep 的 glob 只认相对写法：绝对路径、带 ..、盘符、~、大括号里写路径的，直接当越界（换文件夹请用 path 参数）
const BAD_PATTERN = /(^|[\\/{,])\.\.([\\/},]|$)|^[\\/~]|[a-z]:|[{,][\\/~]/i;
export function targets(tool, input = {}) {
  const str = v => typeof v === 'string' && v.trim() !== '';
  const out = [];
  if (tool === 'Read') out.push(str(input.file_path) ? input.file_path.replace(/::full$/, '') : '');
  if ((tool === 'Glob' || tool === 'Grep') && str(input.path)) out.push(input.path);
  const pat = tool === 'Glob' ? input.pattern : tool === 'Grep' ? input.glob : null;
  if (str(pat) && BAD_PATTERN.test(pat)) out.push({ pattern: pat });
  return out;
}

// Windows 上只认「盘符:\…」或相对路径；\\server\…、\\?\…、开头单个 \ 或 /、「X:相对」这些写法各家解释不一样，一律不让
const ODD_WIN = /^[\\/]|^[a-z]:(?![\\/])/i;
const expandHome = p => p === '~' || /^~[\\/]/.test(p) ? path.join(os.homedir(), p.slice(1)) : p;

// 返回 null（这个钩子不管）、{ deny: 原因 }、或 { swap: 新的 file_path }
export async function decide(ev, { roots = [], thumbsDir, blind = false } = {}) {
  const tool = ev?.tool_name, input = ev?.tool_input || {};
  if (!['Read', 'Glob', 'Grep'].includes(tool)) return null;
  const cwd = ev.cwd || process.cwd();
  const allowed = [...roots, ...(thumbsDir ? [thumbsDir] : [])];
  for (const t of targets(tool, input)) {
    if (t === '') return { deny: '没给要读的文件路径。' };
    if (typeof t === 'object') return { deny: `${tool === 'Glob' ? 'Glob 的 pattern' : 'Grep 的 glob'}（${t.pattern}）只能写相对的通配符，不能带 ..、盘符或绝对路径；要换文件夹就用 path 参数（只能是数据文件夹、卡片的参考图文件夹、ArtLoom skill 和默认模型档案）。` };
    const p = expandHome(t);
    const abs = WIN && ODD_WIN.test(p) ? null : path.resolve(cwd, p);
    if (!abs || !allowed.length || !inside(abs, allowed))
      return { deny: `不能读 ${abs || t}：「问 AI」只能读 ArtLoom 的数据文件夹（当前目录）、卡片里 refFolder 指向的参考图文件夹、ArtLoom skill 和默认模型档案，别的地方都不让读。要的东西不在这些地方，就请用户把它放进数据文件夹或卡片关联的文件夹。` };
  }
  if (tool !== 'Read') return null;

  const fp = input.file_path;
  if (blind && path.basename(fp.replace(/::full$/, '')).toLowerCase() === 'recipe.json')
    return { deny: '这次是盲评：不能打开 recipe.json（里面有用户自己的评分和评价）。要对照的提示词和画面要求已经写在用户的话里了。' };
  if (fp.endsWith(FULL)) return { swap: fp.slice(0, -FULL.length) };
  const { IMAGE_EXT, makeThumb } = await import('./thumbs.mjs');
  if (!thumbsDir || !IMAGE_EXT.has(path.extname(fp).toLowerCase())) return null;
  const src = path.resolve(cwd, expandHome(fp));
  if (inside(src, [thumbsDir])) return null;
  const thumb = await makeThumb(src, thumbsDir);
  return thumb ? { swap: thumb } : null; // 做不出来：照常看原图
}

export function parseArgs(argv) {
  const o = { thumbsDir: argv[0], blind: false, roots: [] };
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '--blind') o.blind = true;
    else if (argv[i] === '--root' && argv[i + 1]) o.roots.push(argv[++i]);
  }
  return o;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  let input = '';
  process.stdin.on('data', c => { input += c; });
  process.stdin.on('end', async () => {
    try {
      const ev = JSON.parse(input);
      const r = await decide(ev, opts);
      const out = o => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...o } }));
      if (r?.deny) out({ permissionDecision: 'deny', permissionDecisionReason: r.deny });
      else if (r?.swap) out({ permissionDecision: 'allow', updatedInput: { ...ev.tool_input, file_path: r.swap } });
    } catch (e) {
      process.stderr.write('读取检查出错，这次不让读：' + (e?.message || e));
      process.exitCode = 2;
    }
  });
}
