// 外部サービスの接続の行と、接続が切れたときの案内（#1735）。
// 接続エラーは本物のアカウントが要るので、echo のテスト（echo-test/desktop）では起こせない。両方の言語をここで見る。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

async function load(t) {
  // react を node_modules から読めるよう、束ねた物は desktop の下に置く
  const dir = mkdtempSync(path.join(root, 'out-test', 'services-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const outfile = path.join(dir, 'ui.mjs');
  await build({
    stdin: {
      contents: `export { ServiceConnections } from './ServiceConnections';
        export { setLang, tc } from './lib/i18n';
        export { SETTINGS_TABS } from './lib/settings-search';
        import { PARTS } from './i18n/en/index';
        import { MAIN_PARTS } from '../../main/i18n/en/index';
        import { CORE_PARTS } from '../../../../../packages/core/src/i18n/en/index';
        import { AI_PARTS } from '../../../../../packages/ai/src/i18n/en/index';
        import { CLI_PARTS } from '../../../../../packages/cli/src/i18n/en/index';
        import { RUNNER_PARTS } from '../../../../../packages/runner/src/i18n/en/index';
        export const DICTIONARIES = [PARTS, MAIN_PARTS, CORE_PARTS, AI_PARTS, CLI_PARTS, RUNNER_PARTS].flatMap((p) => Object.values(p));
        export { createElement } from 'react';
        export { renderToStaticMarkup } from 'react-dom/server';`,
      resolveDir: path.join(root, 'src/renderer/src'),
      loader: 'ts',
    },
    outfile, bundle: true, format: 'esm', platform: 'node', jsx: 'automatic', logLevel: 'warning',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  return import(pathToFileURL(outfile).href);
}

test('gh・glab のログインは、使うと選ぶボタンと、やめるボタンが出る', async (t) => {
  const ui = await load(t);
  const list = [
    { service: 'github', connected: false, via: null, cliLogin: 'gh', hint: '' },
    { service: 'gitlab', connected: true, via: 'glab-cli', hint: '' },
  ];
  for (const [lang, use, stop] of [['ja', 'gh のログインを使う', '使うのをやめる'], ['en', 'Use gh login', 'Stop using']]) {
    ui.setLang(lang);
    const html = ui.renderToStaticMarkup(ui.createElement(ui.ServiceConnections, { only: ['github', 'gitlab'], list, onChange() {}, flash: (_id, base) => ({ className: base }) }));
    assert.ok(html.includes(`>${use}</button>`) && html.includes(`>${stop}</button>`), `${lang}: ${html}`);
  }
});

test('頼んだサービスだけが出て、つないでいるかが札で分かる', async (t) => {
  const ui = await load(t);
  const list = [
    { service: 'github', connected: true, via: 'gh-cli', hint: '' },
    { service: 'gitlab', connected: false, via: null, hint: '' },
    { service: 'notion', connected: false, via: null, hint: '' },
    { service: 'gdrive', connected: false, via: null, hint: '' },
  ];
  for (const [lang, off] of [['ja', '未接続'], ['en', 'Not Connected']]) {
    ui.setLang(lang);
    const html = (only) => ui.renderToStaticMarkup(ui.createElement(ui.ServiceConnections, { only, list, onChange() {}, flash: (id, base) => ({ className: base, 'data-setting': id }) }));
    const shown = (s) => [...s.matchAll(/data-setting="connections\.(\w+)"/g)].map((m) => m[1]);

    const repos = html(['github', 'gitlab']);
    assert.deepEqual(shown(repos), ['github', 'gitlab']);
    assert.ok(repos.includes('>gh CLI</span>'), `${lang}: ${repos}`);
    assert.equal(repos.split(`>${off}</span>`).length - 1, 1, `${lang}: ${repos}`);

    const sources = html(['notion', 'gdrive']);
    assert.deepEqual(shown(sources), ['notion', 'gdrive']);
    assert.equal(sources.split(`>${off}</span>`).length - 1, 2, `${lang}: ${sources}`);
  }
});

test('エラーや案内は、分ける前の「設定 → 接続」でなく、日英とも今の設定の項目を指す', async (t) => {
  const ui = await load(t);
  ui.setLang('en');
  const labels = ui.SETTINGS_TABS.filter((x) => ['connections', 'repos', 'sources'].includes(x.key)).map((x) => [x.label, ui.tc('settings', x.label)]);
  assert.equal(labels.length, 3);
  const seen = new Set();
  for (const [ja, en] of ui.DICTIONARIES.flatMap((d) => Object.entries(d))) {
    assert.ok(!/設定 → 接続|Settings → Connections/.test(`${ja}${en}`), `古い案内が残っている: ${ja}`);
    for (const [label, english] of labels) if (ja.includes(`設定 → ${label}`)) {
      assert.ok(en.includes(`Settings → ${english}`), `英語が ${english} を指していない: ${en}`);
      seen.add(label);
    }
  }
  assert.deepEqual([...seen].sort(), labels.map(([l]) => l).sort());
});
