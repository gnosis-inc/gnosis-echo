import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const require = createRequire(import.meta.url);
mkdirSync('dist', { recursive: true });
// つなぐ PC の echo のサーバー（#1439）。手元で試すときは ECHO_MOBILE_SERVERS=http://127.0.0.1:8787 のように変える
const servers = (process.env.ECHO_MOBILE_SERVERS || 'https://api.gnosis-echo.com').split(',').map(s => new URL(s.trim()).origin);
const files = ['index.html','style.css','app.mjs','otp.mjs','vault.mjs','box.mjs','manifest.webmanifest'];
for (const file of files) copyFileSync(file, 'dist/' + file);
writeFileSync('dist/config.mjs', `export const SERVERS = ${JSON.stringify(servers)};\n`);
writeFileSync('dist/index.html', readFileSync('index.html', 'utf8').replace('__CONNECT__', servers.join(' ')));
copyFileSync(require.resolve('jsqr'), 'dist/qr.js');
copyFileSync(require.resolve('jsqr/LICENSE'), 'dist/LICENSE-jsqr.txt');
writeFileSync('dist/sw.js', `
const cache = 'echo-auth-${randomUUID()}';
self.oninstall = e => e.waitUntil(caches.open(cache).then(c => c.addAll(${JSON.stringify(['./', ...files, 'config.mjs', 'qr.js','icon.png'])})));
self.onactivate = e => e.waitUntil((async () => {
  for (const id of await caches.keys()) if (id.startsWith('echo-auth-') && id !== cache) await caches.delete(id);
  await clients.claim();
})());
// 画面のファイルだけを手元から返す。PC の echo の箱（サーバー）への読み書きは素通しする（#1439）
self.onfetch = e => {
  if (new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(cache).then(async c => await c.match(e.request) || Response.error()));
};
`);
copyFileSync('../desktop/build/icons/512x512.png', 'dist/icon.png');
