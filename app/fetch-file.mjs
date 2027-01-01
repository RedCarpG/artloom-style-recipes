// 下载大文件：断了接着下（.part 留着，下次用 Range 从断的地方接），下完查大小和 SHA-256，对了才改成正式的名字。
// 本机出图的安装（local-setup.mjs）用：ComfyUI 安装包、Hugging Face 上的模型文件。Civitai 的下载有自己的一套（civitai.mjs）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const CANCELLED = '已取消';
const sizeOf = p => { try { return fs.statSync(p).size; } catch { return 0; } };
// 连不上这一类：页面据此给「改用镜像下载」
const offline = (host, why) => Object.assign(new Error(`无法连接 ${host}，请检查网络或代理（${why}）`), { offline: true });

export async function sha256File(p, { signal, onBytes } = {}) {
  const h = crypto.createHash('sha256');
  for await (const c of fs.createReadStream(p, { highWaterMark: 4 << 20, signal })) { h.update(c); onBytes?.(c.length); }
  return h.digest('hex');
}

// url → dest。bytes、sha256 知道就查（不对就删掉重来的那份，报错）。onProgress({ bytes, total, stage: 'download' | 'verify' })。
// 网络断了自动接着下：连着 tries 次一个字节都没多才放弃。返回 dest
export async function fetchFile(url, dest, { bytes = 0, sha256 = '', signal, onProgress = () => {}, fetchFn = fetch, tries = 5, waitMs = 2000 } = {}) {
  const part = dest + '.part', host = new URL(url).host;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (bytes && sizeOf(part) > bytes) fs.rmSync(part, { force: true });
  let total = bytes;
  for (let miss = 0; !(total && sizeOf(part) === total);) {
    if (signal?.aborted) throw new Error(CANCELLED);
    const from = sizeOf(part);
    let r, got = 0;
    try {
      r = await fetchFn(url, { signal, headers: from ? { Range: `bytes=${from}-` } : {} });
      if (r.status === 416) { await r.body?.cancel(); fs.rmSync(part, { force: true }); if (++miss >= tries) throw Object.assign(new Error(`${host} 返回的文件大小不一致`), { fatal: true }); continue; }
      if (!r.ok) {
        await r.body?.cancel();
        if (r.status === 429 || r.status >= 500) throw new Error(`服务器返回 ${r.status}`);
        throw Object.assign(new Error(`下载失败：${host} 返回 ${r.status}`), { fatal: true });
      }
      if (/text\/html/i.test(r.headers.get('content-type') || '')) { await r.body?.cancel(); throw Object.assign(new Error(`下载失败：${host} 返回的是网页，不是文件`), { fatal: true, offline: true }); }
      const resumed = from && r.status === 206, len = Number(r.headers.get('content-length')) || 0;
      if (!bytes && len) total = (resumed ? from : 0) + len;
      let n = resumed ? from : 0;
      const tap = new Transform({ transform(c, _e, cb) { n += c.length; got += c.length; onProgress({ stage: 'download', bytes: n, total }); cb(null, c); } });
      await pipeline(Readable.fromWeb(r.body), tap, fs.createWriteStream(part, { flags: resumed ? 'a' : 'w' }), { signal });
      if (!total) total = n; // 服务器没说多大：流完整结束就算下完
      if (n > total) { fs.rmSync(part, { force: true }); throw Object.assign(new Error(`${host} 返回的文件大小不一致`), { fatal: true }); }
    } catch (e) {
      if (signal?.aborted) throw new Error(CANCELLED);
      if (e.fatal) throw e;
      if (['ENOSPC', 'EACCES', 'EPERM', 'EROFS'].includes(e.code)) throw new Error(e.code === 'ENOSPC' ? '硬盘空间不足，请清理后重试，已下载的部分会保留' : `无法写入 ${path.dirname(dest)}，请检查文件夹权限`);
      miss = got ? 1 : miss + 1;
      if (miss >= tries) throw offline(host, e.cause?.code || e.message);
      await new Promise(res => setTimeout(res, waitMs * miss));
    }
  }
  if (sha256) {
    let n = 0;
    onProgress({ stage: 'verify', bytes: 0, total });
    let sha;
    try { sha = await sha256File(part, { signal, onBytes: k => { n += k; onProgress({ stage: 'verify', bytes: n, total }); } }); }
    catch (e) { throw signal?.aborted ? new Error(CANCELLED) : e; }
    if (sha !== sha256.toLowerCase()) { fs.rmSync(part, { force: true }); throw new Error(`${path.basename(dest)} 校验未通过，文件可能损坏，已删除，请重试`); }
  }
  fs.renameSync(part, dest);
  return dest;
}
