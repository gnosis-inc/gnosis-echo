// 遷移図を実際の renderer と同じ部品で開き、幅・選択・視点の操作を確かめる。
// node apps/desktop/scripts/map-panel-flow.mjs [出力先] [--before <ref>]
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer, request } from 'node:http';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';
const require = createRequire(new URL('../../../packages/runner/package.json', import.meta.url));
const { chromium } = require('playwright');
const repo = path.resolve(import.meta.dirname, '../../..');
const renderer = path.join(repo, 'apps/desktop/src/renderer/src');
const dir = mkdtempSync(path.join(tmpdir(), 'echo-map-'));
const out = path.resolve(process.argv[2] ?? path.join(tmpdir(), 'echo-map-screens'));
const beforeAt = process.argv.indexOf('--before');
const before = beforeAt >= 0;
const beforeRef = process.argv[beforeAt + 1] ?? 'origin/main';
mkdirSync(out, { recursive: true });
const screens = Array.from({ length: 10 }, (_, i) => ({ id: `s${i}`, title: `Screen ${i}`, path: `/screen/${i}`, start: i === 0, hands: [] }));
for (let i = 1; i < 10; i++) screens[i < 3 ? 0 : 1].hands.push({ id: `h${i}`, title: `Open ${i}`, kind: 'move', steps: [], to: `s${i}` });
screens[1].hands.push({ id: 'op1', title: 'Save changes', kind: 'op', steps: [] });
const view = { model: { screens }, depths: Object.fromEntries(screens.map((s, i) => [s.id, i === 0 ? 0 : i < 3 ? 1 : 2])), problems: [], shots: {} };
try {
  await build({ stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
    import {MapPanel} from './MapPanel'; import './styles.css';
    window.echo={mapGet:async()=>(${JSON.stringify(view)})};
    createRoot(document.getElementById('root')).render(<MapPanel accounts={[]} initialAccount="a" progress={null} busy={false}
      latestOf={()=>undefined} onRun={()=>{}} onResult={()=>{}} onDismissError={()=>{}} onDismissNotice={()=>{}} onError={console.error}
      routes={{selected:[],focus:{title:'Test route',route:{screens:['s0','s1','s3'],hands:['h1','h3'],failedHands:['h3'],failedScreens:['s3']}}}}/>);`, resolveDir: renderer, loader: 'tsx' },
    outfile: path.join(dir, 'page.js'), bundle: true, jsx: 'automatic',
    plugins: before ? [{ name: 'before', setup(b) { b.onLoad({ filter: /MapPanel\.tsx$|map-panel\.css$|lib\/map-layout\.ts$/ }, (args) => ({
      contents: execFileSync('git', ['show', `${beforeRef}:${path.relative(repo, args.path)}`], { cwd: repo, encoding: 'utf8' }),
      loader: args.path.endsWith('.tsx') ? 'tsx' : args.path.endsWith('.css') ? 'css' : 'ts', resolveDir: path.dirname(args.path),
    })); } }] : [] });
  writeFileSync(path.join(dir, 'index.html'), '<link rel="stylesheet" href="/page.css"><style>#root{height:100vh;display:flex}</style><div id="root"></div><script src="/page.js"></script>');
  const server = createServer((req, res) => {
    try {
      // URL を解いてから、作業用の dir の外を指すものは断る（../ や %2e%2e で外のファイルを読ませない）。
      const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      const file = path.resolve(dir, '.' + (p === '/' ? '/index.html' : p));
      const rel = path.relative(dir, file);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return res.writeHead(403).end();
      res.setHeader('Content-Type', file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'text/html');
      res.end(readFileSync(file));
    } catch { if (!res.headersSent) res.writeHead(404); res.end(); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  // dir の外は配らない。dir の隣に置いた印のファイルを、生の ../・%2e%2e・%2f で取りに行っても渡さない。
  const outside = `${path.basename(dir)}.outside`;
  writeFileSync(path.join(dir, '..', outside), 'outside');
  try {
    for (const bad of [`/../${outside}`, `/%2e%2e/${outside}`, `/..%2f${outside}`]) {
      const status = await new Promise((r, j) => request({ host: '127.0.0.1', port: server.address().port, path: bad }, (res) => { res.resume(); r(res.statusCode); }).on('error', j).end());
      assert.notEqual(status, 200, `外のファイルを配らない: ${bad}`);
    }
  } finally { rmSync(path.join(dir, '..', outside), { force: true }); }
  const browser = await chromium.launch();
  try {
    for (const lang of ['ja', 'en']) for (const [width, height] of [[1280, 800], [1024, 800], [760, 800], [420, 800], [300, 800], [760, 360], [300, 360]]) {
      const page = await browser.newPage({ viewport: { width, height }, colorScheme: process.env.THEME === 'dark' ? 'dark' : 'light' });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.addInitScript((lang) => { window.echo = { lang }; }, lang);
      await page.goto(`http://127.0.0.1:${server.address().port}`);
      await page.locator('.mp-node').first().waitFor();
      if (!before) assert.equal(await page.locator('.mp-side').count(), width > 1024 ? 1 : 0);
      await page.locator('.mp-node').first().click();
      await page.locator('.mp-detail').waitFor();
      await page.waitForTimeout(150);
      await page.screenshot({ path: path.join(out, `map-detail-${width}-${height}.${lang}.png`) });
      if (!before) {
        const g = await page.locator('.mp-graph').boundingBox();
        const d = await page.locator('.mp-detail').boundingBox();
        assert.ok(g.x + g.width <= d.x + 1 || g.y + g.height <= d.y + 1, '詳細が図に重ならない');
        assert.ok(await page.locator('.mp-edge.fail').count() > 0, '落ちた道の表示を保つ');
        const mini = page.locator('.mp-minimap');
        const old = await page.locator('.mp-canvas').getAttribute('style');
        await mini.click({ position: { x: 15, y: 15 } });
        assert.notEqual(await page.locator('.mp-canvas').getAttribute('style'), old);
        assert.equal(await page.locator('.mp-detail').count(), 1, '全体図の操作で選択を外さない');
        const m = await mini.boundingBox();
        await page.mouse.move(m.x + 10, m.y + 10);
        await page.mouse.down();
        const frozen = await mini.getAttribute('viewBox');
        await page.mouse.move(m.x + m.width - 10, m.y + m.height - 10, { steps: 4 });
        assert.equal(await mini.getAttribute('viewBox'), frozen, 'ドラッグ中は全体図の基準を固定');
        await page.mouse.up();
        await mini.press('ArrowRight');
        await mini.press('Home');
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('.mp-detail').count(), 0);
        await page.locator('.mp-listbtn').click();
        const open = await page.locator('.mp-side').count();
        await page.reload();
        await page.locator('.mp-node').first().waitFor();
        assert.equal(await page.locator('.mp-side').count(), open, '手動開閉を保存');
        if (!open) await page.locator('.mp-listbtn').click();
        const first = page.locator('.mp-side-list button').first();
        await first.click();
        await mini.press('ArrowRight');
        await mini.press('ArrowRight');
        await first.click();
        await page.waitForTimeout(80);
        const node = await page.locator('.mp-node').first().boundingBox();
        const graph = await page.locator('.mp-graph').boundingBox();
        assert.ok(node.x >= graph.x - 1 && node.x + node.width <= graph.x + graph.width + 1, '同じ画面の再選択で対象へ戻る');
        await page.locator('.mp-side-list button').nth(1).click({ modifiers: ['Meta'] });
        assert.equal(await page.locator('.mp-node.sel').count(), 2, '複数選択を保つ');
        await mini.press('ArrowLeft');
        assert.equal(await page.locator('.mp-node.sel').count(), 2);
        await mini.press('Home');
        await page.waitForTimeout(80);
        await page.locator('.mp-tabs button').nth(1).click();
        await page.locator('.mp-side-list button').first().click();
        assert.equal(await mini.locator('rect.selected').count(), 1, '操作の選択位置も全体図に示す');
        assert.equal(await page.locator('.mp-list:not(.mp-moves) .mp-title-edit').inputValue(), 'Save changes');
      }
      await page.screenshot({ path: path.join(out, `map-${width}-${height}.${lang}.png`) });
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally { await browser.close(); server.close(); }
} finally { rmSync(dir, { recursive: true, force: true }); }
console.log(`遷移図: 日本語・英語、1280/1024/760/420/300px → ${out}`);
