// 快速查语法：app/、tools/、tests/ 里的 .mjs 和 app/public 里的 .js 都过一遍 node --check（约 1 秒），改完先跑它再跑 npm test。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = [];
for (const [dir, re] of [['app', /\.mjs$/], ['tools', /\.mjs$/], ['tests', /\.mjs$/], ['app/public', /\.js$/], ['app/lan', /\.js$/]]) {
  for (const f of fs.readdirSync(path.join(root, dir))) if (re.test(f)) files.push(path.join(dir, f));
}
let bad = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, ['--check', path.join(root, f)], { encoding: 'utf8' });
  if (r.status) { bad++; console.error(`✗ ${f}\n${r.stderr.split('\n').slice(0, 6).join('\n')}`); }
}
console.log(bad ? `${bad} 个文件有语法错误` : `${files.length} 个文件语法都对`);
process.exit(bad ? 1 : 0);
