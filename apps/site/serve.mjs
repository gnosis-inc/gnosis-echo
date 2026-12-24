// dist/ を手元で確かめるための小さなサーバー（_redirects・_headers は再現しない）。
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pickDownloadSection } from './worker/index.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), 'dist');
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.xml': 'application/xml', '.txt': 'text/plain', '.png': 'image/png', '.webp': 'image/webp' };
const port = Number(process.env.PORT ?? 4321);

createServer(async (req, res) => {
  let p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(root)) return res.writeHead(403).end();
  try {
    if ((await stat(p)).isDirectory()) p = path.join(p, 'index.html');
    let body = await readFile(p);
    // トップのダウンロード欄は本番では Worker が R2 を見て片方を残す。手元は SITE_DOWNLOADS=1 でダウンロード欄、無ければ準備中
    if (p.endsWith('.html')) body = pickDownloadSection(body.toString('utf8'), process.env.SITE_DOWNLOADS === '1');
    res.writeHead(200, { 'Content-Type': types[path.extname(p)] ?? 'application/octet-stream' }).end(body);
  } catch {
    // 本番（not_found_handling: 404-page）と同じく、近い方の 404.html を返す
    const notFound = path.join(root, req.url.startsWith('/en/') ? 'en' : '', '404.html');
    res.writeHead(404, { 'Content-Type': types['.html'] }).end(await readFile(notFound));
  }
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/`));
