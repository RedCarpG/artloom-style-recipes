// git push 前跑的快速检查（.githooks/pre-push 调它；npm run hooks 装）：语法检查 + 公开仓库扫描，几秒钟。
// 公开仓库的分支一推上去就公开了，私人字样要在推之前拦住；CI 拿不到私人名单（数据文件夹的 dev/public-scan.json），查不了。
// 完整的 npm test 交给 PR 上的 CI。实在要跳过：git push --no-verify。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, resolveDataDir } from '../app/datadir.mjs';

const run = args => spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit' }).status === 0;

let scan = process.env.RECIPE_PUBLIC_SCAN;
if (!scan) { try { scan = path.join(resolveDataDir({ env: { ...process.env, RECIPE_DATA: '' } }), 'dev', 'public-scan.json'); } catch { scan = null; } }
if (!scan || !fs.existsSync(scan)) {
  console.warn('⚠ 没找到私人名单 dev/public-scan.json（数据文件夹里，或用环境变量 RECIPE_PUBLIC_SCAN 指定），只查通用规则。');
}

const ok = run([path.join('tools', 'check.mjs')]) && run(['--test', '--test-reporter=dot', path.join('tests', 'public-clean.test.mjs')]);
if (!ok) console.error('\n✗ push 前检查没过，没推。改好再推（实在要跳过：git push --no-verify）。');
process.exit(ok ? 0 : 1);
