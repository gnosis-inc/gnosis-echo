// 利用状況の送信の説明（設定のプライバシーと初回起動）: 送信先の会社名が日英でリンクになり、押すと会社のサイトを開く口を呼ぶ。
// 画面の言語を変えるとアプリが起動し直すので、echo のテスト（echo-test/desktop）では英語まで続けて見られない。両方の言語をここで見る。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 部品の木から条件に合う要素を集める（関数の部品は呼んで開く。TelemetryDisclosure はフックを使わない） */
function find(node, hit, out = []) {
  if (Array.isArray(node)) for (const n of node) find(n, hit, out);
  else if (node?.props) {
    if (hit(node)) out.push(node);
    find(node.props.children, hit, out);
  }
  return out;
}

test('送信先の会社名が日英でリンクになり、設定と初回起動の両方に出る', async (t) => {
  // react を node_modules から読めるよう、束ねた物は desktop の下に置く
  const dir = mkdtempSync(path.join(root, 'out-test', 'disclosure-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const outfile = path.join(dir, 'ui.mjs');
  await build({
    stdin: {
      contents: `export { TelemetryDisclosure } from './TelemetryDisclosure';
        export { Onboarding } from './Onboarding';
        export { setLang } from './lib/i18n';
        export { createElement } from 'react';
        export { renderToStaticMarkup } from 'react-dom/server';`,
      resolveDir: path.join(root, 'src/renderer/src'),
      loader: 'ts',
    },
    outfile, bundle: true, format: 'esm', platform: 'node', jsx: 'automatic', logLevel: 'warning',
    loader: { '.css': 'empty', '.png': 'dataurl', '.svg': 'dataurl', '.md': 'text' },
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  const ui = await import(pathToFileURL(outfile).href);
  const opened = [];
  globalThis.window = { echo: { openLegal: async (which) => void opened.push(which) } };
  t.after(() => { delete globalThis.window; });

  for (const [lang, name, sentence] of [
    ['ja', '合同会社gnosis', '送信先は合同会社gnosisが管理する Google Cloud です。'],
    ['en', 'gnosis LLC', 'Data goes to Google Cloud, managed by gnosis LLC.'],
  ]) {
    ui.setLang(lang);
    const text = (html) => html.replace(/<[^>]+>/g, '');
    assert.ok(text(ui.renderToStaticMarkup(ui.createElement(ui.TelemetryDisclosure))).includes(sentence), lang);
    const [link, ...rest] = find(ui.TelemetryDisclosure(), (n) => n.type === 'button' && n.props.children === name);
    assert.ok(link && !rest.length, `${lang}: 会社名のリンクは 1 つ`);
    link.props.onClick();
    // 初回起動の同意の画面と、利用状況だけを聞く画面
    for (const step of ['terms', 'telemetry']) {
      const view = { step, pending: step === 'terms' ? ['terms', 'telemetry'] : ['telemetry'], termsVersion: '1', privacyVersion: '1', privacyUpdated: false };
      const html = ui.renderToStaticMarkup(ui.createElement(ui.Onboarding, { initial: view, onDone() {} }));
      assert.ok(text(html).includes(sentence), `${lang}/${step}`);
    }
  }
  assert.deepEqual(opened, ['company', 'company']);
});
