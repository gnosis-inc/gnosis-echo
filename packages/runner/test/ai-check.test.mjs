// expectAi（AI が中身を見て確かめる手、#961）の確認。判断は親に頼むので、ここでは偽の判断で、
// 文字が出そろうのを待つ・頼めないときと判断できないときは失敗・過去は通った回だけ、を見る。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { Project } from '@gnosis-echo/core';
import { execWebStep } from '../dist/drivers/web.js';
import { observedKey, pastObserved, verdictError } from '../dist/drivers/ai-check.js';

// 「分析」を押すと、文が少しずつ流れて出てくるページ（生成の結果の画面）。clock があれば時計がずっと動く
const page = (clock = false) => `<!doctype html><html><body>
<button id="go">分析</button><div id="out" role="article"></div>${clock ? '<span id="c"></span>' : ''}
<script>
  const words = ['売上は', '先月より', '12% 増えました。'];
  go.onclick = () => words.forEach((w, i) => setTimeout(() => { out.textContent += w; }, 400 * (i + 1)));
  ${clock ? 'setInterval(() => { c.textContent = String(Date.now()); }, 300);' : ''}
</script></body></html>`;

async function withPage(html, fn) {
  const browser = await chromium.launch({ headless: true });
  try {
    const p = await browser.newPage();
    await p.setContent(html);
    await fn(p);
  } finally {
    await browser.close();
  }
}

const step = { action: 'expectAi', describe: '分析の結果が出ている', role: 'article', points: ['分析の文面が出ている', '数字が入っている'] };
const run = (p, s, extra, timeoutMs = 15_000) => execWebStep(p, s, timeoutMs, 0, () => {}, async () => {}, undefined, undefined, undefined, extra);

test('文字が出そろってから、見ること・過去の文字と一緒に判断を頼み、読んだ文字と判断を残す', async () => {
  await withPage(page(), async (p) => {
    await p.click('#go');
    const asked = [];
    const seen = [];
    await run(p, step, {
      judgeCheck: async (q) => (asked.push(q), { points: q.points.map((point) => ({ point, ok: true, reason: '出ている' })), by: 'm' }),
      past: [{ runId: 'r1', text: '売上は先月より 3% 減りました。' }],
      onObserved: (o) => seen.push(o),
    });
    assert.equal(asked.length, 1);
    assert.equal(asked[0].text, '売上は先月より12% 増えました。');
    assert.deepEqual(asked[0].points, step.points);
    assert.deepEqual(asked[0].past, ['売上は先月より 3% 減りました。']);
    const last = seen.at(-1);
    assert.deepEqual(last.compared, ['r1']);
    assert.equal(last.by, 'm');
    assert.equal(last.points.length, 2);
  });
});

test('見ることを満たさない・いつもと違う・判断できない、はどれも理由つきで失敗', async () => {
  await withPage(page(), async (p) => {
    await p.click('#go');
    await assert.rejects(
      run(p, step, { judgeCheck: async () => ({ points: [{ point: '数字が入っている', ok: false, reason: '数字が無い' }] }) }),
      /数字が入っている: 数字が無い/,
    );
    await assert.rejects(
      run(p, step, { judgeCheck: async (q) => ({ points: q.points.map((point) => ({ point, ok: true, reason: 'ok' })), unusual: '急に英語になった' }) }),
      /いつもと違う: 急に英語になった/,
    );
    await assert.rejects(run(p, step, { judgeCheck: async () => ({ points: [], error: '未接続' }) }), /AI で確かめられませんでした: 未接続/);
    // 頼む口が無い（CLI だけの実行）
    await assert.rejects(run(p, step, {}), /expectAi/);
  });
  assert.equal(verdictError({ points: [] }) !== null, true, '判断の無い答えを通さない');
});

test('compare: false なら過去を渡さない。文字が変わり続ける画面は判断を頼まずに失敗', async () => {
  await withPage(page(true), async (p) => {
    await p.click('#go');
    let past;
    await run(p, { ...step, compare: false }, {
      judgeCheck: async (q) => ((past = q.past), { points: q.points.map((point) => ({ point, ok: true, reason: 'ok' })) }),
      past: [{ runId: 'r1', text: 'x' }],
    });
    assert.deepEqual(past, []);
    let asked = false;
    await assert.rejects(
      run(p, { ...step, role: undefined }, { judgeCheck: async () => ((asked = true), { points: [] }) }, 5000),
      /変わり続けました/,
    );
    assert.equal(asked, false);
  });
});

test('一度読めた対象が消えたら、古い文字で判断せずに失敗', async () => {
  await withPage(`<!doctype html><html><body><div role="article">結果の文</div><input value="123456"></body></html>`, async (p) => {
    await p.evaluate(() => setTimeout(() => document.querySelector('[role=article]').remove(), 1200));
    let asked = false;
    await assert.rejects(run(p, step, { judgeCheck: async () => ((asked = true), { points: [] }) }, 5000), /読めませんでした/);
    assert.equal(asked, false);
  });
});

test('対象が隠れたら（DOM に残っていても）、その文字で判断せずに失敗', async () => {
  await withPage(`<!doctype html><html><body><div role="article">結果の文</div></body></html>`, async (p) => {
    await p.evaluate(() => setTimeout(() => { document.querySelector('[role=article]').style.display = 'none'; }, 1200));
    let asked = false;
    await assert.rejects(run(p, step, { judgeCheck: async () => ((asked = true), { points: [] }) }, 5000), /読めませんでした/);
    assert.equal(asked, false);
  });
});

test('過去は通った回の文字だけ、新しい順。見ること・対象・アカウントが変わると別の手になる', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-ai-check-'));
  try {
    const project = new Project(root, { runsDir: path.join(root, 'runs') });
    const key = observedKey('c1', 'n-1', step, 'admin');
    const write = (runId, status, text, k = key) => {
      const dir = project.caseResultDir(runId, 't1');
      fs.mkdirSync(dir, { recursive: true });
      const rec = { index: 0, action: 'expectAi', describe: step.describe, status, tStartMs: 0, tEndMs: 1, observed: { key: k, text } };
      fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({ caseId: 't1', title: 't', status, startedAt: '', finishedAt: '', steps: [rec] }));
    };
    write('2026-11-01', 'passed', '古い');
    write('2026-11-02', 'failed', '壊れた出力');
    write('2026-11-03', 'passed', '新しい');
    write('2026-11-04', 'passed', '別の手', observedKey('c1', 'n-1', { ...step, points: ['別のこと'] }, 'admin'));
    write('2026-11-04', 'passed', '別の欄', observedKey('c1', 'n-1', { ...step, role: undefined, selector: '#cost' }, 'admin'));
    write('2026-11-04', 'passed', '別のアカウント', observedKey('c1', 'n-1', step, 'member'));
    write('2026-11-05', 'passed', '今の実行');
    assert.deepEqual(pastObserved(project, '2026-11-05', 't1', key), [
      { runId: '2026-11-03', text: '新しい' },
      { runId: '2026-11-01', text: '古い' },
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
