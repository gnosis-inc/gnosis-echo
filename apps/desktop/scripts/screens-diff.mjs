// screens.mjs で撮った PR の前と後を見比べる（止めはしない）。
//
//   node apps/desktop/scripts/screens-diff.mjs <前のフォルダ> <後のフォルダ> <出力フォルダ>
//
// 画素を比べ、変わった画面ごとに「前・後・差分（変わった画素を赤く）」を出力フォルダに置き、
// summary.md に一覧を書く。画像の読み書きは Chromium の canvas で行う（依存を増やさない）。
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, copyFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const { chromium } = createRequire(path.resolve(here, '../../../packages/runner/package.json'))('playwright');

/** 前と後の画像（data URL）を比べ、変わった画素の割合と差分の画像を返す（ページの中で動く） */
async function compare({ before, after }) {
  const load = (src) =>
    new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  const [a, b] = await Promise.all([load(before), load(after)]);
  const w = Math.max(a.width, b.width);
  const h = Math.max(a.height, b.height);
  const pixels = (img) => {
    const c = new OffscreenCanvas(w, h);
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    return ctx.getImageData(0, 0, w, h).data;
  };
  const pa = pixels(a);
  const pb = pixels(b);
  const out = new OffscreenCanvas(w, h);
  const ctx = out.getContext('2d');
  ctx.globalAlpha = 0.25;
  ctx.drawImage(b, 0, 0);
  ctx.globalAlpha = 1;
  const diff = ctx.getImageData(0, 0, w, h);
  let changed = 0;
  for (let i = 0; i < pa.length; i += 4) {
    // 小さな揺れ（文字のにじみ）は数えない
    if (Math.abs(pa[i] - pb[i]) + Math.abs(pa[i + 1] - pb[i + 1]) + Math.abs(pa[i + 2] - pb[i + 2]) > 24) {
      changed++;
      diff.data.set([230, 30, 30, 255], i);
    }
  }
  ctx.putImageData(diff, 0, 0);
  const blob = await out.convertToBlob({ type: 'image/png' });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { ratio: changed / (w * h), diff: btoa(bin) };
}

const pngs = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.png')) : []);
const dataUrl = (file) => `data:image/png;base64,${readFileSync(file).toString('base64')}`;

async function main() {
  const [beforeDir, afterDir, outDir] = process.argv.slice(2).map((p) => path.resolve(p));
  if (!outDir) {
    console.error('使い方: node apps/desktop/scripts/screens-diff.mjs <前> <後> <出力>');
    process.exit(2);
  }
  mkdirSync(outDir, { recursive: true });
  const before = new Set(pngs(beforeDir));
  const after = new Set(pngs(afterDir));
  const rows = [];
  const browser = await chromium.launch();
  const page = await browser.newPage();
  try {
    for (const f of [...new Set([...before, ...after])].sort()) {
      const name = f.replace(/\.png$/, '');
      if (!before.has(f)) {
        copyFileSync(path.join(afterDir, f), path.join(outDir, `${name}.after.png`));
        rows.push({ name, state: '新しい / new' });
      } else if (!after.has(f)) {
        copyFileSync(path.join(beforeDir, f), path.join(outDir, `${name}.before.png`));
        rows.push({ name, state: '無くなった / removed' });
      } else {
        const r = await page.evaluate(compare, { before: dataUrl(path.join(beforeDir, f)), after: dataUrl(path.join(afterDir, f)) });
        if (r.ratio === 0) {
          rows.push({ name, state: '同じ / same' });
          continue;
        }
        copyFileSync(path.join(beforeDir, f), path.join(outDir, `${name}.before.png`));
        copyFileSync(path.join(afterDir, f), path.join(outDir, `${name}.after.png`));
        writeFileSync(path.join(outDir, `${name}.diff.png`), Buffer.from(r.diff, 'base64'));
        rows.push({ name, state: `変わった / changed（${(r.ratio * 100).toFixed(2)}%）` });
      }
    }
  } finally {
    await browser.close();
  }
  const changed = rows.filter((r) => !r.state.startsWith('同じ'));
  const summary = [
    '## 画面の前後 / Screens',
    '',
    changed.length ? `${changed.length} 画面が変わりました。画像は Artifacts の screens にあります / ${changed.length} screen(s) changed; images are in the "screens" artifact.` : '変わった画面はありません / No screen changed.',
    '',
    '| 画面 / Screen | 結果 / Result |',
    '| --- | --- |',
    ...rows.map((r) => `| ${r.name} | ${r.state} |`),
    '',
  ].join('\n');
  writeFileSync(path.join(outDir, 'summary.md'), summary);
  console.log(summary);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
