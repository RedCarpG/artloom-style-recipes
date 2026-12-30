// 用写好的临时文件换掉正式的文件（改名覆盖）。
// Windows 上正式的文件正被别的程序读着（杀毒软件、编辑器、AI、同步盘）时会报 EPERM / EACCES / EBUSY，通常几毫秒就放开：
// 等一下再试，最多约 1 秒，还不行就照样报错
import fs from 'node:fs';

const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);
export function replaceFile(tmp, file, { wait = 1000 } = {}) {
  const until = Date.now() + wait;
  for (;;) {
    try { return fs.renameSync(tmp, file); }
    catch (e) { if (!BUSY.has(e.code) || Date.now() >= until) throw e; }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
  }
}
