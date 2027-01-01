import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { buildSync } from 'esbuild';
process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const require = createRequire(import.meta.url);
mkdirSync('dist', { recursive: true });
// つなぐ PC の echo のサーバー（#1439）。手元で試すときは ECHO_MOBILE_SERVERS=http://127.0.0.1:8787 のように変える
const servers = (process.env.ECHO_MOBILE_SERVERS || 'https://api.gnosis-echo.com').split(',').map(s => new URL(s.trim()).origin);
const files = ['index.html','style.css','app.mjs','otp.mjs','vault.mjs','box.mjs','account.mjs','store.mjs','scan.mjs','work.mjs','approve.mjs','chatgpt.mjs','check.mjs','manifest.webmanifest'];
for (const file of files) copyFileSync(file, 'dist/' + file);
// PC の echo と同じ部品（開かせないサイトの一覧など）を使うものは、1 つに束ねる
buildSync({ absWorkingDir: process.cwd(), entryPoints: ['./page.mjs'], outdir: 'dist', outExtension: { '.js': '.mjs' }, bundle: true, format: 'esm', platform: 'browser', target: ['safari16', 'chrome100'], charset: 'utf8' });
// AI の呼び出し・道具の往復・ChatGPT のログイン。core からは文の英語化だけを使う（packages/ai の portable.ts と同じ）
buildSync({ absWorkingDir: process.cwd(), entryPoints: ['../../packages/ai/src/portable.ts'], outfile: 'dist/ai.mjs', alias: { '@gnosis-echo/core': fileURLToPath(new URL('../../packages/core/src/i18n.ts', import.meta.url)) }, bundle: true, format: 'esm', platform: 'browser', target: ['safari16', 'chrome100'], charset: 'utf8' });
writeFileSync('dist/config.mjs', `export const SERVERS = ${JSON.stringify(servers)};\n`);
writeFileSync('dist/index.html', readFileSync('index.html', 'utf8').replace('__CONNECT__', [...servers, 'https://clerk.gnosis-echo.com', 'https://auth.openai.com', 'https://api.openai.com'].join(' ')));
copyFileSync(require.resolve('jsqr'), 'dist/qr.js');
copyFileSync(require.resolve('jsqr/LICENSE'), 'dist/LICENSE-jsqr.txt');
writeFileSync('dist/sw.js', `
const cache = 'echo-auth-${randomUUID()}';
self.oninstall = e => e.waitUntil(caches.open(cache).then(c => c.addAll(${JSON.stringify(['./', ...files, 'config.mjs', 'page.mjs', 'ai.mjs', 'qr.js','icon.png'])})));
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
// アプリの中で動かす確かめ（test/native.mjs が使う）。リリースの build には入れない
const selftest = process.env.ECHO_MOBILE_SELFTEST;
if (selftest) {
  copyFileSync('test/selftest.mjs', 'dist/selftest.mjs');
  copyFileSync('test/page-steps.mjs', 'dist/page-steps.mjs');
  copyFileSync('test/ai-steps.mjs', 'dist/ai-steps.mjs');
  writeFileSync('dist/selftest-config.mjs', `export const REPORT = ${JSON.stringify(selftest)};\nexport const SITE = ${JSON.stringify(process.env.ECHO_MOBILE_SELFTEST_SITE || '')};\nexport const AI = ${JSON.stringify(!!process.env.ECHO_MOBILE_SELFTEST_AI)};\n`);
  writeFileSync('dist/index.html', readFileSync('dist/index.html', 'utf8')
    .replace(/connect-src ([^;]*)/, (_, list) => `connect-src ${list} ${new URL(selftest).origin}`)
    .replace('</html>', '<script type="module" src="selftest.mjs"></script>\n</html>'));
}
