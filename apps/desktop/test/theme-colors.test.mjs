// 画面の色は明るいとき・暗いときの両方を書く。片方だけの直書きが足されると、ダークモードで読めない所ができる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { applyTheme } from '../out-test/theme.js';

/** 明暗どちらでも同じ色でよい所 */
const SAME_IN_BOTH = [
  /\.pet-/, // ペットの絵
  /\.attach-thumb|\.sb-shot|\.lscreen|\.rp-screen|\.pip-screen|\.bf-passkey-qr/, // 写真・ページの画像・QR の台紙
  /\.sb-lb|\.sb-mk|\.mp-mark|\.is-text-input|\.is-dot/, // 写真の上に重ねる印と、写真を大きく見る黒い幕
  /chatgpt-continue/, // 提供元が決めている黒いボタン
  /\.drop-veil|attach-drop|\.trace-call/, // 地の上にうっすら乗せる青
];
const COLOR = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|(?<=[\s:(,])(?:white|black)(?=[\s;,)]|$)/g;

/** light-dark(…) を、かっこの対応を数えて取り除く */
function withoutPairs(value) {
  let s = value;
  for (let i = s.indexOf('light-dark('); i >= 0; i = s.indexOf('light-dark(')) {
    let depth = 0;
    let end = i + 'light-dark'.length;
    do {
      if (s[end] === '(') depth++;
      if (s[end] === ')') depth--;
      end++;
    } while (depth > 0 && end < s.length);
    s = s.slice(0, i) + s.slice(end);
  }
  return s;
}

function singleColors(css) {
  const found = [];
  for (const [, selector, body] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    if (SAME_IN_BOTH.some((re) => re.test(selector))) continue;
    for (const decl of body.split(';')) {
      const at = decl.indexOf(':');
      const prop = decl.slice(0, at).trim();
      // 影は暗いときも黒でよい。color-mix の #000 は、もとの色を少し沈めるだけ
      if (at < 0 || prop === 'box-shadow' || prop === 'filter') continue;
      const colors = withoutPairs(decl.slice(at + 1)).replace(/%, #000\)/g, '%)').match(COLOR);
      if (colors) found.push(`${selector.trim()} { ${prop}: ${colors.join(' ')} }`);
    }
  }
  return found;
}

test('片方だけの色を見つける', () => {
  assert.deepEqual(singleColors('.a { color: #fff; } .b { color: light-dark(#fff, rgba(0, 0, 0, 0.5)); background: var(--bg); }'), ['.a { color: #fff }']);
  assert.equal(singleColors('.a { border: 1px solid light-dark(#fff, #000) ; background: linear-gradient(light-dark(#fff, #000), white); }').length, 1);
});

test('画面の色は light-dark() で明暗の両方を書く', () => {
  const dir = new URL('../src/renderer/src/', import.meta.url);
  const found = readdirSync(dir)
    .filter((f) => f.endsWith('.css'))
    .flatMap((f) => singleColors(readFileSync(new URL(f, dir), 'utf8')).map((x) => `${f}: ${x}`));
  assert.deepEqual(found, [], 'light-dark(明るいとき, 暗いとき) にするか、styles.css の色の名前を使う');
});

test('固定したときだけ data-theme を付け、OS に合わせるに戻すと外す', () => {
  const root = { dataset: {} };
  applyTheme('dark', root);
  assert.equal(root.dataset.theme, 'dark');
  applyTheme('system', root);
  assert.ok(!('theme' in root.dataset));
  applyTheme(undefined, root);
  assert.ok(!('theme' in root.dataset));
});
