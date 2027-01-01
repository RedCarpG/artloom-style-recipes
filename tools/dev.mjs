// 开发用：在 17568 端口起一个 ArtLoom，数据是 tests/fixtures/data 的临时拷贝（tmp/devdata），不碰真实数据，也不碰 17567 上用户自己开着的 ArtLoom。
// 改了 app/ 里的后台代码会自动重启（node --watch）；改 app/public 刷新页面就行。
//   npm run dev              起来（数据用上次留着的）
//   npm run dev -- --reset   先把 tmp/devdata 重置成 fixture 的样子
//   PORT=17570 npm run dev   换端口
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PORT, DEV_PORT } from '../app/listen-error.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const data = path.join(root, 'tmp', 'devdata'), settings = path.join(root, 'tmp', 'dev-settings.json');
if (process.argv.includes('--reset')) fs.rmSync(data, { recursive: true, force: true });
if (!fs.existsSync(data)) { fs.mkdirSync(path.dirname(data), { recursive: true }); fs.cpSync(path.join(root, 'tests', 'fixtures', 'data'), data, { recursive: true }); console.log('开发数据已建好：', data); }
if (!fs.existsSync(settings)) fs.writeFileSync(settings, '{}');
const port = process.env.PORT || String(DEV_PORT);
if (port === String(DEFAULT_PORT)) { console.error(`${DEFAULT_PORT} 是用户自己用的 ArtLoom，开发请用别的端口`); process.exit(1); }
const child = spawn(process.execPath, ['--watch-path=app', path.join(root, 'app', 'server.mjs')], {
  stdio: 'inherit', cwd: root,
  env: { ...process.env, PORT: port, RECIPE_DATA: data, RECIPE_SETTINGS: settings, RECIPE_COMFY_DETECT: '0', RECIPE_WARM: '0', RECIPE_LISTENERS: path.join(data, '.listeners') }, // 开发版做完不通知真的软件
});
child.on('exit', code => process.exit(code ?? 0));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => child.kill(s));
