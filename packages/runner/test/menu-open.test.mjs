// 開く途中のメニュー（#1096）: タスクの節で AI がメニューを開いた直後の画面にも、項目が押せる ref つきで入り、
// アプリが AI に渡す上限（14,000 字）に縮めても残る。押して先へ進める。
// 先に `npm run build` で core と runner の dist を作っておく
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { fitAria } from '@gnosis-echo/core';
import { driveTask } from '../dist/drivers/task.js';
import { execWebStep } from '../dist/drivers/web.js';

let browser;
let page;
before(async () => {
  browser = await chromium.launch();
  page = await browser.newPage();
});
after(async () => {
  await browser?.close();
});

// 裏に長い一覧（読み取りが上限を超える）、左下のボタンで 0.4 秒かけて開くメニューを body の最後に足し、裏を aria-hidden にする
const PAGE = `<!doctype html><html><head><style>
  #menu { position: fixed; left: 0; bottom: 60px; width: 220px; background: #fff; border: 1px solid #ccc;
    opacity: 0; transform: scale(0.9); transition: opacity 400ms, transform 400ms; }
  #menu.open { opacity: 1; transform: none; }
</style></head><body>
<div id="app">
  <h1>ホーム</h1>
  <ul>${Array.from({ length: 400 }, (_, i) => `<li><span>裏の画面の行 ${i} ・ 長めの説明の文を足して読み取りを大きくする</span></li>`).join('')}</ul>
  <button id="me" style="position:fixed;left:0;bottom:0">アカウント</button>
</div>
<script>
  me.onclick = () => {
    const m = document.createElement('div');
    m.id = 'menu'; m.setAttribute('role', 'menu'); m.setAttribute('aria-label', 'アカウント');
    m.innerHTML = '<div role="menuitem" tabindex="-1">管理の画面を開く</div><div role="menuitem" tabindex="-1">ログアウト</div>';
    m.firstChild.onclick = () => { document.body.innerHTML = '<h1>管理の画面</h1>' + '<p>メンバーの一覧と権限を変える画面です。</p>'.repeat(10); };
    document.body.append(m);
    app.setAttribute('aria-hidden', 'true');
    requestAnimationFrame(() => requestAnimationFrame(() => m.classList.add('open')));
    m.focus();
  };
</script></body></html>`;

const refOf = (aria, role, name) => /\[ref=([^\]]+)\]/.exec(aria.split('\n').find((l) => l.includes(`${role} "${name}"`)) ?? '')?.[1];
const SUMMARY = { stuck: [], ai: { calls: 1, input: 10, output: 1 }, key: 'k', verdict: { ok: true, reason: '出ている' } };

test('開く途中のメニューを押した直後に見ても、項目が ref つきで入り、AI に渡す上限に縮めても残る', async () => {
  await page.setContent(PAGE);
  const seen = [];
  const out = await driveTask({
    unit: {
      key: 't1',
      title: 'タスク',
      kind: 'task',
      account: 'member',
      after: [],
      steps: [],
      cleanup: [],
      makes: {},
      source: { test: 'x', node: 't1' },
      task: { goal: '管理の画面に入る', persona: 'はじめての人', limits: { minutes: 10, actions: 10, tokens: 1e6 } },
    },
    session: 's1',
    page: async () => page,
    ask: async (turn) => {
      if (turn.kind === 'end') return { summary: SUMMARY };
      // アプリ（task-agent）が AI に渡すのと同じ上限で縮めたもの
      const screen = fitAria(turn.view.aria, 14_000).text;
      seen.push({ full: turn.view.aria.length, fullText: turn.view.aria, screen });
      if (seen.length === 1) return { move: { kind: 'act', why: '開く', step: { action: 'click', ref: refOf(turn.view.aria, 'button', 'アカウント'), describe: 'アカウントを押す' } } };
      const item = refOf(screen, 'menuitem', '管理の画面を開く');
      if (seen.length === 2) return item ? { move: { kind: 'act', why: '入る', step: { action: 'click', ref: item, describe: '管理の画面を開く' } } } : { move: { kind: 'give-up', reason: '項目が無い' } };
      return { move: { kind: 'finish', claim: '入れた' } };
    },
    // 手は本物の実行と同じ道で起こす（ref は driveTask が残る形に直して渡す）
    runStep: async (flat) => {
      await execWebStep(page, flat.step, 2000, 0, () => {}, async () => {});
      return undefined;
    },
    isWall: async () => false,
    cancelled: () => false,
    screenName: () => '/',
    past: () => [],
    stepTimeoutMs: 2000,
    zoom: async () => '',
  });
  assert.ok(seen[1].full > 14_000, `読み取りが上限を超える画面で確かめる（${seen[1].full} 字）`);
  // 先頭から切る（直す前の）渡し方では、末尾に開いたメニューが落ちていた
  assert.ok(!seen[1].fullText.slice(0, 14_000).includes('menuitem'));
  assert.match(seen[1].screen, /menuitem "管理の画面を開く" \[ref=/);
  assert.equal(out.observed.result, 'done');
  assert.equal(await page.locator('h1').textContent(), '管理の画面');
});
