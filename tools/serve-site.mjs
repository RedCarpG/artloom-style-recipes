// 本机看 build-site.mjs 生成的网站：像 GitHub Pages 一样放在子路径下（默认 /artloom-style-recipes/），只读静态文件。
//   node tools/serve-site.mjs [--dir tmp/site] [--base /artloom-style-recipes/] [--port 4570]
// 子路径能打开，说明页面里没有写死从根开始的地址。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

export function serveSite(dir, { base = '/artloom-style-recipes/', port = 0 } = {}) {
  const root = path.resolve(dir);
  const server = http.createServer((req, res) => {
    let p;
    try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400).end(); return; }
    if (p === base.slice(0, -1)) { res.writeHead(301, { Location: base }).end(); return; }
    if (!p.startsWith(base)) { res.writeHead(404).end('not found'); return; }
    let f = path.resolve(root, p.slice(base.length));
    if (f !== root && !f.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
    if (fs.existsSync(f) && fs.statSync(f).isDirectory()) {
      if (!p.endsWith('/')) { res.writeHead(301, { Location: p + '/' }).end(); return; }
      f = path.join(f, 'index.html');
    }
    if (!fs.existsSync(f)) { res.writeHead(404).end('not found'); return; }
    res.writeHead(200, { 'Cache-Control': 'no-cache', 'Content-Type': TYPES[path.extname(f).toLowerCase()] || 'application/octet-stream' });
    if (req.method === 'HEAD') res.end(); else fs.createReadStream(f).pipe(res);
  });
  return new Promise(resolve => server.listen(port, '127.0.0.1', () => resolve(server)));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
  const base = arg('--base', '/artloom-style-recipes/');
  const s = await serveSite(arg('--dir', 'tmp/site'), { base, port: Number(arg('--port', process.env.PORT || 4570)) });
  console.log(`http://localhost:${s.address().port}${base}`);
}
