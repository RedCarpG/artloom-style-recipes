// 看守进程：ArtLoom 后台、出图命令启动 ComfyUI 时一起起（comfy-idle.mjs 的 startWatch），闲够设定的时间就释放显存、关掉 ComfyUI。
//   node tools/comfy-watch.mjs <ComfyUI 地址> <ComfyUI 进程号> <本机设置文件>
// 只看这一个 ComfyUI：它退出了（自动关的、用户关的、死机的）看守就退出。设置每次重新读，改了马上算数。
// 测试用 RECIPE_COMFY_WATCH_MS 把每分钟看一次调快。
import { idleCheck, newIdleState } from '../app/comfy-idle.mjs';
import { readSettingsFile } from '../app/settings-file.mjs';

const [url, pidArg, settingsFile] = process.argv.slice(2);
const pid = Number(pidArg), every = Number(process.env.RECIPE_COMFY_WATCH_MS) || 60e3;
if (!url || !(pid > 0) || !settingsFile) { console.error('用法：node tools/comfy-watch.mjs <地址> <进程号> <设置文件>'); process.exit(1); }
const alive = () => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const state = newIdleState();
// 开好过、后来连续 10 次连不上：多半是进程号已经给了别的程序，不再看
let seen = false, down = 0;
while (alive() && down < 10) {
  const r = await idleCheck({ url, settings: readSettingsFile(settingsFile), state });
  if (r.stopped) break;
  if (state.upSince) { seen = true; down = 0; } else if (seen) down++;
  await new Promise(res => setTimeout(res, every));
}
