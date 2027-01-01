// 代码仓库是公开的：扫一遍要进 git 的文件，不能有个人信息、密钥、聊天记录、会话痕迹，图片只能是白名单里的。
// 1. 通用规则写在这里（谁跑都一样）：用户名路径、邮箱、token / 密钥、聊天记录片段、会话 id、会话分支名、图片白名单。
// 2. 私人名单不写在这里（写进公开仓库就等于公开了）：数据文件夹里有 dev/public-scan.json 就一起查，
//    { "forbid": ["要查的字样", ...] }，不分大小写、按字面查。也可以用环境变量 RECIPE_PUBLIC_SCAN 指到这个文件。
//    没有这个文件就只跑通用规则。
// 查哪些文件：git 跟踪的（git ls-files，含已暂存的新文件）；没有 git（下载的 ZIP）就扫整个文件夹，跳过不进 git 的那些。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT } from './helpers.mjs';
import { resolveDataDir } from '../app/datadir.mjs';

const SELF = path.relative(ROOT, new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')).replace(/\\/g, '/');
const SKIP_DIRS = new Set(['.git', 'node_modules', 'tmp', '.local', 'data']);
const SKIP_FILES = new Set(['app/settings.local.json', 'app/credentials.local.json', '.claude/settings.local.json', 'CLAUDE.local.md']);

function listFiles() {
  try {
    const out = execFileSync('git', ['-C', ROOT, 'ls-files', '-z', '--cached'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
    return out.split('\0').filter(Boolean).filter(f => fs.existsSync(path.join(ROOT, f)));
  } catch {
    const out = [];
    (function walk(d, rel) {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !/^\.claude\/skills\/dreamina|^\.agents\/skills\/dreamina|^\.claude\/worktrees/.test(r)) walk(path.join(d, e.name), r); }
        else if (!SKIP_FILES.has(r) && !/\.log$/.test(r)) out.push(r);
      }
    })(ROOT, '');
    return out;
  }
}

const FILES = listFiles().filter(f => f !== SELF);
const IMAGE = /\.(png|jpe?g|webp|gif|bmp|ico|svg|tiff?|avif|heic|psd|mp4|mov|webm)$/i;
const TEXT = f => !IMAGE.test(f) && !/\.(onnx|safetensors|bin|zip|exe|dll)$/i.test(f);

// 通用规则：[名字, 正则]。正则别写成会匹配自己源码的样子（本文件也不扫）
const RULES = [
  ['用户名路径', /[A-Za-z]:[\\/]+Users[\\/]+(?!<|%|\$|Public\b)[^\\/\s"'`<>]+|\/(?:home|Users)\/(?!<)[a-z][\w.-]+\//i],
  ['邮箱', /[\w.+-]+@(?!example\.(?:com|org))[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|cn|io|dev|me|edu)\b/i],
  ['token / 密钥', /\b(?:ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_\w{20,}|sk-(?:ant-)?[A-Za-z0-9_-]{20,}|xox[abprs]-[\w-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})|-----BEGIN [A-Z ]*PRIVATE KEY/],
  ['聊天记录片段', new RegExp(['<' + 'system-reminder>', '\\b' + 'Human:', '\\b' + 'Assistant:', 'claude\\.ai/code', 'cross-session-' + 'message'].join('|'))],
  ['会话 id', /\blocal_[0-9a-f]{8}-[0-9a-f]{4}-/],
  ['会话分支名', /(?<![.\w/-])claude\/[a-z0-9]+(?:-[a-z0-9]+)+\b/],
];

// 图片白名单：应用图标，和测试 fixture 里 1×1 的 PNG
const ICONS = new Set(['app/public/icon.ico', 'app/public/icon.png', 'app/public/icon.svg']);
// 各家服务的标志（brands/LICENSE.txt 写了来源和许可）：只许小的纯矢量 SVG，里面不能嵌图、不能引外面的东西
const isBrand = (f, full) => /^app\/(public\/)?brands\/[a-z0-9-]+\.svg$/.test(f) && (s => s.length < 10000 && !/<image|<script|data:|href="(?!#)/i.test(s))(fs.readFileSync(full, 'utf8'));
const pngSize = b => b.length > 24 && b.readUInt32BE(0) === 0x89504e47 ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null;

function privateList() {
  let file = process.env.RECIPE_PUBLIC_SCAN;
  if (!file) {
    try { file = path.join(resolveDataDir({ env: { ...process.env, RECIPE_DATA: '' } }), 'dev', 'public-scan.json'); } catch { return null; }
  }
  if (!fs.existsSync(file)) return null;
  const terms = (JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')).forbid || []).map(String).filter(t => t.trim().length >= 3);
  return { file, terms };
}

const scan = (rules) => {
  const hits = [];
  for (const f of FILES.filter(TEXT)) {
    const lines = fs.readFileSync(path.join(ROOT, f), 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => { for (const [name, test] of rules) if (test(line)) hits.push(`${name} · ${f}:${i + 1}: ${line.trim().slice(0, 120)}`); });
  }
  return hits;
};

test('公开仓库：要进 git 的文件里没有个人信息、密钥、聊天记录、会话痕迹', () => {
  assert.ok(FILES.length > 50, '找到要扫的文件');
  const hits = scan(RULES.map(([n, re]) => [n, l => re.test(l)]));
  assert.deepEqual(hits, [], '下面这些不该出现在公开仓库里（改成通用写法；本机、个人的约定写进数据文件夹的 dev/NOTES.md）：\n' + hits.join('\n'));
});

test('公开仓库：图片只有应用图标、各家标志和测试用的 1×1 PNG（截图、出图、参考图放别的仓库）', () => {
  const bad = [];
  for (const f of FILES.filter(f => IMAGE.test(f))) {
    if (ICONS.has(f) || isBrand(f, path.join(ROOT, f))) continue;
    const size = pngSize(fs.readFileSync(path.join(ROOT, f)));
    if (f.startsWith('tests/fixtures/') && size && size[0] === 1 && size[1] === 1) continue;
    bad.push(`${f}${size ? `（${size[0]}×${size[1]}）` : ''}`);
  }
  assert.deepEqual(bad, [], '这些图片不该进公开仓库：\n' + bad.join('\n'));
});

const priv = privateList();
test('公开仓库：数据文件夹 dev/public-scan.json 里列的私人字样一个都不出现', { skip: priv ? false : '没有私人名单（数据文件夹没有 dev/public-scan.json），只跑通用规则' }, () => {
  assert.ok(priv.terms.length, `${priv.file} 里的 forbid 是空的`);
  const lower = priv.terms.map(t => t.toLowerCase());
  const hits = scan([['私人字样', l => { const s = l.toLowerCase(); return lower.some(t => s.includes(t)); }]]);
  assert.deepEqual(hits, [], `下面这些出现了 ${priv.file} 里的私人字样：\n` + hits.join('\n'));
});

// ---- 公开网站（GitHub Pages）：tools/build-site.mjs 生成的东西不进 git，但发布出去就公开了，同样要扫 ----
// 现场生成一份（真图的网址传空：全用占位图，不连网），文字按上面同样的规则和私人名单扫；
// 图片只许应用图标和生成的占位图（带 tools/placeholder-png.mjs 的标记）。用户以后挑的真图走 site/demo-images.json 的网址，那些在这里不生成、也就不查
test('公开网站：生成的介绍页和演示版里没有个人信息、私人字样，图片只有图标和占位图', async () => {
  const { buildSite } = await import('../tools/build-site.mjs');
  const { isPlaceholderPng } = await import('../tools/placeholder-png.mjs');
  const os = await import('node:os');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'artloom-site-scan-'));
  try {
    await buildSite(out, { log: () => {}, images: {}, shots: {} });
    const files = [];
    (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push(p); } })(out);
    const rel = p => path.relative(out, p).replace(/\\/g, '/');
    const terms = (priv?.terms || []).map(t => t.toLowerCase());
    const hits = [], badImages = [];
    for (const f of files) {
      if (IMAGE.test(f)) {
        if (/^(app\/)?icon\.(ico|png|svg)$/.test(rel(f)) || isBrand(rel(f), f)) continue;
        if (!isPlaceholderPng(fs.readFileSync(f))) badImages.push(rel(f));
        continue;
      }
      fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach((line, i) => {
        for (const [name, re] of RULES) if (re.test(line)) hits.push(`${name} · ${rel(f)}:${i + 1}: ${line.trim().slice(0, 120)}`);
        const low = line.toLowerCase();
        for (const t of terms) if (low.includes(t)) hits.push(`私人字样 · ${rel(f)}:${i + 1}: …${line.slice(Math.max(0, low.indexOf(t) - 40), low.indexOf(t) + t.length + 40)}…`);
      });
    }
    assert.ok(files.length > 30, '网站生成出来了');
    assert.deepEqual(hits, [], '生成的网站里有不该公开的东西（多半是演示数据或接口回答带出了本机信息，改 site/demo-data 或 build-site.mjs 的 scrub）：\n' + hits.join('\n'));
    assert.deepEqual(badImages, [], '生成的网站里有不是占位图的图片：\n' + badImages.join('\n'));
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});
