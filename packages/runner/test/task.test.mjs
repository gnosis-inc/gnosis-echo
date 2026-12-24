// タスクの節の進め方（drivers/task.ts の driveTask）を、本物の chromium のページと偽の親で確かめる。
// 上限・ログイン画面・中止の境目（#1038 のレビュー）を、時計とログイン画面の見立てを差し替えて見る。
// 先に `npm run build` で core と runner の dist を作っておく
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import http from 'node:http';
import { driveTask, compare, taskNav, screenLabel } from '../dist/drivers/task.js';
import { createMailRedactor } from '@gnosis-echo/core';
import { TabTracker } from '../dist/drivers/tabs.js';
import { isLoginWall, loginWallOf } from '../dist/drivers/web.js';
import { DownloadBox } from '../dist/drivers/downloads.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let browser;
let page;
before(async () => {
  browser = await chromium.launch();
  page = await browser.newPage();
});
after(async () => {
  await browser?.close();
});

const refOf = (aria, role, name) => /\[ref=([^\]]+)\]/.exec(aria.split('\n').find((l) => l.includes(`${role} "${name}"`)) ?? '')?.[1];
const SUMMARY = { stuck: [], ai: { calls: 1, input: 10, output: 1 }, key: 'k', verdict: { ok: true, reason: '出ている' } };

function unit(limits = {}) {
  return {
    key: 't1',
    title: 'タスク',
    kind: 'task',
    account: 'member',
    after: [],
    steps: [],
    cleanup: [],
    makes: {},
    source: { test: 'x', node: 't1' },
    task: { goal: '押す', persona: 'はじめての人', limits: { minutes: 10, actions: 50, tokens: 1e6, ...limits } },
  };
}

/** 読み取りが長い画面（落ち着くのを待つ settlePage がすぐ終わる。撮り直しを何度もするテストを速くする） */
const LONG = `<p>${'申請の説明です。'.repeat(40)}</p>`;

/** asks: 親の答え（turn → reply）。clock: 時計。wall: n 回目の見立てでログイン画面か。cancel: 中止か */
async function drive({ ask, limits, wall = () => false, clock, cancelled = () => false, html = '<h1>申請</h1><button>押す</button>', kept, relogin, stepError = () => undefined }) {
  await page.setContent(html);
  const steps = [];
  const turns = [];
  let walls = 0;
  const out = await driveTask({
    unit: unit(limits),
    session: 's1',
    page: async () => page,
    ask: async (turn) => {
      turns.push(turn);
      return ask(turn, turns.length - 1);
    },
    runStep: async (flat, extra) => {
      steps.push({ ...flat.step, ...extra });
      return stepError(flat.step);
    },
    isWall: async () => wall(walls++),
    ...(relogin ? { relogin } : {}),
    cancelled,
    screenName: () => '/',
    past: () => [],
    stepTimeoutMs: 2000,
    zoom: async () => '',
    ...(kept ? { keepSecret: (v) => kept.push(v) } : {}),
    ...(clock ? { now: clock } : {}),
  });
  return { out, steps, turns };
}

const clickPress = (turn) => ({ move: { kind: 'act', why: '押す', step: { action: 'click', ref: refOf(turn.view.aria, 'button', '押す'), describe: '押す' } } });

test('手数の上限に着いても、最後の画面を見せて「終えた」とは言える。手はもう起こさない', async () => {
  const done = await drive({ limits: { actions: 1 }, ask: (turn, i) => (turn.kind === 'end' ? { summary: SUMMARY } : i === 0 ? clickPress(turn) : { move: { kind: 'finish', claim: '押せた' } }) });
  assert.equal(done.out.observed.result, 'done');
  assert.equal(done.out.observed.actions, 1);
  const more = await drive({ limits: { actions: 1 }, ask: (turn) => (turn.kind === 'end' ? { summary: SUMMARY } : clickPress(turn)) });
  assert.equal(more.out.observed.reason, 'limit-actions');
  assert.equal(more.steps.length, 1);
});

test('答えを待つ間に時間が尽きたら、その手は起こさない', async () => {
  let ms = 0;
  const r = await drive({
    limits: { minutes: 1 },
    clock: () => ms,
    ask: (turn) => {
      if (turn.kind === 'end') return { summary: SUMMARY };
      ms = 61_000;
      return clickPress(turn);
    },
  });
  assert.equal(r.out.observed.reason, 'limit-time');
  assert.equal(r.steps.length, 0);
});

test('答えを待つ間にログイン画面になったら手を起こさず、終わりの往復もしない', async () => {
  const r = await drive({ wall: (n) => n >= 1, ask: (turn) => (turn.kind === 'end' ? assert.fail('ログイン画面は送らない') : clickPress(turn)) });
  assert.equal(r.out.observed.reason, 'login-wall');
  assert.equal(r.out.observed.result, 'not-judged');
  assert.equal(r.steps.length, 0);
  assert.equal(r.turns.length, 1);
});

test('ログインが切れたら 1 回だけ入り直し、AI が最後に見た画面へ戻して続ける（入り直す間は画面を送らない）', async () => {
  let tries = 0;
  // 見立ての 0 回目は画面を見せる前、2 回目（押した後の画面）でログイン画面
  const r = await drive({
    wall: (n) => n === 2,
    relogin: async () => (tries++, true),
    ask: (turn, i) => (turn.kind === 'end' ? { summary: SUMMARY } : i === 0 ? clickPress(turn) : { move: { kind: 'finish', claim: '押せた' } }),
  });
  assert.equal(tries, 1);
  assert.equal(r.out.observed.result, 'done');
  const back = r.steps.find((s) => s.action === 'goto');
  assert.equal(back?.describe, 'ログインし直したので、元の画面に戻す');
  // 2 回目の往復で、入り直したことを伝える（押した手の結果は残す）
  assert.match(r.turns[1].last.describe, /押す。.*ログインし直して/);
  assert.equal(r.turns.length, 3);
});

test('入り直した後にまたログイン画面なら、2 回目は入り直さず login-wall で止める', async () => {
  let tries = 0;
  const r = await drive({ wall: (n) => n >= 1, relogin: async () => (tries++, true), ask: (turn) => (turn.kind === 'end' ? assert.fail('ログイン画面は送らない') : clickPress(turn)) });
  assert.equal(tries, 1);
  assert.equal(r.out.observed.reason, 'login-wall');
  assert.equal(r.out.observed.result, 'not-judged');
});

test('入り直した後に元の画面へ戻せなければ、ブラウザの理由で止める', async () => {
  const r = await drive({
    // 押す直前の見立てでログイン画面、終わりの見立てでは違う（戻す手だけが落ちた）
    wall: (n) => n === 1,
    relogin: async () => true,
    stepError: (step) => (step.action === 'goto' ? '開けませんでした\n詳しく' : undefined),
    ask: (turn) => (turn.kind === 'end' ? { summary: SUMMARY } : clickPress(turn)),
  });
  assert.equal(r.out.observed.reason, 'browser');
  assert.equal(r.out.observed.note, '開けませんでした');
});

test('入り直せなければ、戻す手を起こさず login-wall で止める', async () => {
  const r = await drive({ wall: (n) => n >= 1, relogin: async () => false, ask: (turn) => (turn.kind === 'end' ? assert.fail('ログイン画面は送らない') : clickPress(turn)) });
  assert.equal(r.out.observed.reason, 'login-wall');
  assert.equal(r.steps.length, 0);
});

test('終えたと言った後にログイン画面なら、最後の画面を送らず login-wall', async () => {
  const r = await drive({ wall: (n) => n >= 1, ask: (turn) => (turn.kind === 'end' ? assert.fail('ログイン画面は送らない') : { move: { kind: 'finish', claim: '押せた' } }) });
  assert.equal(r.out.observed.reason, 'login-wall');
  assert.equal(r.turns.length, 1);
});

test('終わりの答えを待つ間に中止されたら、普通の結果を残さない（中断）', async () => {
  let stop = false;
  const r = await drive({
    cancelled: () => stop,
    ask: (turn) => {
      if (turn.kind === 'end') {
        stop = true;
        return { summary: SUMMARY };
      }
      return { move: { kind: 'finish', claim: '押せた' } };
    },
  });
  assert.equal(r.out.interrupted, true);
  assert.equal(r.out.observed, undefined);
});

test('前の回との比べ: 判断できなかった回は入れず、手数か時間が 1.5 倍以上かつ 5 手以上多ければ前より詰まった', () => {
  const past = (actions, result = 'done', stuck = []) => ({ runId: `r${actions}`, at: 'x', task: { result, actions, looks: 0, ms: actions * 1000, ai: { calls: 0, input: 0, output: 0 }, path: [], stuck } });
  const now = { result: 'done', actions: 16, looks: 0, ms: 16_000, ai: { calls: 0, input: 0, output: 0 }, path: [], stuck: [{ hand: 3, screen: '/new', kind: 'not-found', note: 'x' }] };
  const c = compare(now, [past(10), past(9), past(99, 'not-judged'), past(11, 'not-done', [{ hand: 0, screen: '/old', kind: 'error', note: 'y' }])]);
  assert.deepEqual(c.past, { done: 2, total: 3 });
  assert.equal(c.slower, true);
  assert.deepEqual(c.newStuck, ['/new']);
  assert.deepEqual(c.range, [9, 10]);
  assert.equal(compare({ ...now, actions: 13 }, [past(10), past(9)]).slower, false);
});

test('終えたの言葉が空でも、できたには審判の肯定が要る。審判の答えが無ければ判断できなかった', async () => {
  const finishEmpty = (verdict) => (turn) => (turn.kind === 'end' ? { summary: { ...SUMMARY, verdict } } : { move: { kind: 'finish', claim: '' } });
  const rejected = await drive({ ask: finishEmpty({ ok: false, reason: '出ていない' }) });
  assert.equal(rejected.out.observed.reason, 'verifier-rejected');
  const none = await drive({ ask: finishEmpty(undefined) });
  assert.equal(none.out.observed.result, 'not-judged');
  assert.ok(none.turns.at(-1).claim);
});

test('親の答えの形が違えば、手を起こさず理由つきで判断できなかった', async () => {
  for (const bad of [{ move: { kind: 'act' } }, { move: { kind: 'zoom', box: { x: 1 } } }, { move: { kind: 'jump' } }, {}]) {
    const r = await drive({ ask: (turn) => (turn.kind === 'end' ? { summary: SUMMARY } : bad) });
    assert.equal(r.out.observed.result, 'not-judged', JSON.stringify(bad));
    assert.equal(r.steps.length, 0);
  }
  // end の答えの形が違えば、感想・審判は無しとして扱う（終えたと言っても できた にしない）
  const r = await drive({ ask: (turn) => (turn.kind === 'end' ? { summary: { verdict: { ok: true, reason: 'x' } } } : { move: { kind: 'finish', claim: '押せた' } }) });
  assert.equal(r.out.observed.result, 'not-judged');
});

test('別のサイトへ出たら（同じタブ・新しいタブ・待つ間の移動）、その画面を AI に見せず手も起こさず、元の画面へ戻す', async () => {
  const serve = async (html) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html());
    });
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
    return { server, url: `http://127.0.0.1:${server.address().port}/` };
  };
  const outside = await serve(() => '<h1>外のサイト</h1><button>外のボタン</button><button>押す</button>');
  const home = await serve(() => `<h1>対象</h1><input aria-label="途中"><button>押す</button><a href="${outside.url}">外へ</a><a href="${outside.url}" target="_blank">別タブで外へ</a>`);
  try {
    for (const how of ['外へ', '別タブで外へ', 'wait', 'wait-tab']) {
      const context = await browser.newContext();
      const first = await context.newPage();
      const tabs = await TabTracker.attach(context, first, 5000);
      await first.goto(home.url);
      await first.getByRole('textbox', { name: '途中' }).fill('書きかけ');
      const turns = [];
      const steps = [];
      const out = await driveTask({
        unit: unit(),
        session: 's2',
        page: () => tabs.current(),
        baseUrl: home.url,
        ask: async (turn) => {
          turns.push(turn);
          if (turn.kind === 'end') return { summary: SUMMARY };
          if (turns.length > 1) return { move: { kind: 'give-up', reason: '外には出られない' } };
          if (how === 'wait') {
            // 答えを待つ間に、ページが自分で外へ移った
            await first.goto(outside.url);
            return { move: { kind: 'act', why: '押す', step: { action: 'click', role: 'button', name: '外のボタン', describe: '外のボタンを押す' } } };
          }
          if (how === 'wait-tab') {
            // 答えを待つ間に、外のサイトの新しいタブが開いた（同じ名前のボタンがある）
            const other = await context.newPage();
            await other.goto(outside.url);
            return { move: { kind: 'act', why: '押す', step: { action: 'click', role: 'button', name: '押す', describe: '押す' } } };
          }
          return { move: { kind: 'act', why: '外へ行く', step: { action: 'click', ref: refOf(turn.view.aria, 'link', how), describe: how } } };
        },
        runStep: async (flat, extra) => {
          const p = await tabs.current();
          steps.push({ ...flat.step, ...extra });
          if (flat.step.action === 'goto') await p.goto(flat.step.path);
          else {
            await p.getByRole(flat.step.role, { name: flat.step.name, exact: true }).click();
            // 行き先が読み込まれるまで（新しいタブは tabs.current が待つ）
            await new Promise((ok) => setTimeout(ok, 800));
          }
          return undefined;
        },
        isWall: async () => false,
        cancelled: () => false,
        screenName: (url) => url,
        past: () => [],
        stepTimeoutMs: 3000,
        zoom: async () => '',
      });
      assert.equal(out.observed.reason, 'gave-up', how);
      for (const turn of turns) if (turn.view) assert.ok(turn.view.url.startsWith(home.url) && !turn.view.aria.includes('外のサイト'), `${how}: ${turn.view.url}`);
      assert.match(turns[1].last.error, /別のサイト/, how);
      assert.deepEqual(steps.filter((s) => s.by === 'ai').map((s) => s.describe), how.startsWith('wait') ? [] : [how]);
      // 同じタブで出たときだけ読み込み直す。別タブなら閉じるだけで、入力の途中が残る
      const sameTab = how === '外へ' || how === 'wait';
      assert.equal(steps.some((s) => s.action === 'goto'), sameTab, how);
      if (!sameTab) assert.equal(await first.getByRole('textbox', { name: '途中' }).inputValue(), '書きかけ', how);
      assert.equal((await tabs.current()).url(), home.url, how);
      assert.deepEqual(out.observed.path, [home.url], how);
      await context.close();
    }
  } finally {
    home.server.closeAllConnections();
    outside.server.closeAllConnections();
    home.server.close();
    outside.server.close();
  }
});

test('アプリが対象（anySite）なら、http の画面で始まっても別のサイト・file: の画面へ移って続けられる', async () => {
  const serve = async (title) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<h1>${title}</h1><button>押す</button>`);
    });
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
    return { server, url: `http://127.0.0.1:${server.address().port}/` };
  };
  const a = await serve('始まり');
  const b = await serve('別のサイト');
  const context = await browser.newContext();
  try {
    const p = await context.newPage();
    await p.goto(a.url);
    const file = new URL('../package.json', import.meta.url).href;
    const urls = [];
    const steps = [];
    const out = await driveTask({
      unit: unit(),
      session: 's3',
      page: async () => p,
      anySite: true,
      ask: async (turn) => {
        if (turn.kind === 'end') return { summary: SUMMARY };
        urls.push(turn.view.url);
        const next = [b.url, file][urls.length - 1];
        if (!next) return { move: { kind: 'finish', claim: '移れた' } };
        await p.goto(next);
        return { move: { kind: 'wait', seconds: 0, why: '移った' } };
      },
      runStep: async (flat) => {
        steps.push(flat.step);
        return undefined;
      },
      isWall: async () => false,
      cancelled: () => false,
      screenName: (url) => url,
      past: () => [],
      stepTimeoutMs: 2000,
      zoom: async () => '',
    });
    assert.deepEqual(urls, [a.url, b.url, file]);
    assert.equal(out.observed.result, 'done');
    assert.deepEqual(steps, []); // 元の画面へ戻す手が起きていない
  } finally {
    await context.close();
    a.server.closeAllConnections();
    b.server.closeAllConnections();
    a.server.close();
    b.server.close();
  }
});

test('戻る・進む・再読み込みは要素を指さない AI の手として起こし、同じ所を回る判定にも入る', async () => {
  const r = await drive({ ask: (turn) => (turn.kind === 'end' ? { summary: SUMMARY } : { move: { kind: 'act', why: '前の画面を見たい', step: { action: 'back', ref: 'e1' } } }) });
  assert.equal(r.steps.length, 3);
  assert.deepEqual(r.steps[0], { action: 'back', describe: '戻る', by: 'ai', why: '前の画面を見たい', screen: '/' }, '画面の名前も残す（#1271）');
  assert.equal(r.out.observed.reason, 'stuck');
});

test('taskNav: 履歴を戻る・進む・読み込み直す。同じ URL の中の履歴も戻り、先が無くても失敗にしない', async () => {
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><title>${req.url}</title><p>${Date.now()}</p>`);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const p = await browser.newPage();
  try {
    await p.goto(`${base}/a`);
    await p.goto(`${base}/b`);
    await taskNav(p, { action: 'back', describe: '戻る' }, 5000);
    assert.equal(new URL(p.url()).pathname, '/a');
    await taskNav(p, { action: 'forward', describe: '進む' }, 5000);
    assert.equal(new URL(p.url()).pathname, '/b');
    const before = await p.textContent('p');
    await taskNav(p, { action: 'reload', describe: '再読み込みする' }, 5000);
    assert.notEqual(await p.textContent('p'), before);
    // 進む先が無くても失敗にしない（同じ URL のまま画面だけ戻るサイトがあるので、先の有無を URL で決めない）
    await taskNav(p, { action: 'forward', describe: '進む' }, 5000);
    assert.equal(new URL(p.url()).pathname, '/b');
    // 同じ URL の中の履歴（history.pushState）も戻る
    await p.evaluate(() => history.pushState({ n: 1 }, ''));
    await taskNav(p, { action: 'back', describe: '戻る' }, 5000);
    assert.equal(await p.evaluate(() => history.state), null);
  } finally {
    await p.close();
    await new Promise((r) => server.close(r));
  }
});

// #1120: ページの遷移の途中（古いページの iframe が外れる）に見立てると「読めない」になる。それをログインの壁で止めない
async function serveSite() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    if (req.url === '/frame') return res.end('<p>埋め込み</p>');
    if (req.url === '/login') return res.end('<h1>サインイン</h1><input type="password" aria-label="パスワード"><button>押す</button>');
    if (req.url === '/en/') return res.end(`<h1>Help</h1><a href="/">日本語</a>${LONG}`);
    res.end(`<h1>ヘルプ</h1><a href="/en/">English</a><iframe src="/frame"></iframe>${LONG}`);
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { server, url: `http://127.0.0.1:${server.address().port}/` };
}

/** 遷移の途中を作る: フレームの一覧を取った後に iframe が外れた（Playwright の page はそのまま、frames() だけ古い一覧を返す） */
async function midNavigation(p) {
  const stale = p.frames();
  await p.evaluate(() => document.querySelector('iframe')?.remove());
  return new Proxy(p, { get: (t, k) => (k === 'frames' ? () => stale : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
}

test('ログイン画面の見立て: 外れたフレームは読めない（unknown）。送る前の守りは「ログイン画面」のまま、パスワード欄・閉じたタブも今までどおり', async () => {
  const site = await serveSite();
  const context = await browser.newContext();
  try {
    const p = await context.newPage();
    await p.goto(site.url);
    assert.equal(await loginWallOf(p, site.url), 'clear');
    const mid = await midNavigation(p);
    assert.equal(await loginWallOf(mid, site.url), 'unknown');
    // 送る前の守り（requireReadable）では、読めない画面はログイン画面として送らない。保存・依頼の見立ては「違う」
    assert.equal(await isLoginWall(mid, site.url, undefined, true), true);
    assert.equal(await isLoginWall(mid, site.url), false);
    await p.goto(`${site.url}login`);
    assert.equal(await loginWallOf(p, site.url), 'wall');
    assert.equal(await isLoginWall(p, site.url), true);
    await p.close();
    assert.equal(await loginWallOf(p, site.url), 'unknown');
    assert.equal(await isLoginWall(p, site.url, undefined, true), true);
  } finally {
    await context.close();
    site.server.closeAllConnections();
    site.server.close();
  }
});

test('リンクで別ページへ移る途中に見立てが読めなくても、login-wall で止まらず続く。読めない間の画面は AI に送らない', async () => {
  const site = await serveSite();
  try {
    const run = async (isWallOf) => {
      const context = await browser.newContext();
      const p = await context.newPage();
      await p.goto(site.url);
      const turns = [];
      const steps = [];
      // 「English」を押した直後の 1 回目の見立てだけ、遷移の途中（古いフレームが外れた）に当たる
      let clicked = false;
      const out = await driveTask({
        unit: unit(),
        session: 's-nav',
        page: async () => p,
        baseUrl: site.url,
        ask: async (turn) => {
          turns.push(turn);
          if (turn.kind === 'end') return { summary: SUMMARY };
          if (turn.view.url.endsWith('/en/')) return { move: { kind: 'finish', claim: '英語のヘルプが出た' } };
          return { move: { kind: 'act', why: '英語で読む', step: { action: 'click', ref: refOf(turn.view.aria, 'link', 'English'), describe: 'English を押す' } } };
        },
        runStep: async (flat, extra) => {
          steps.push({ ...flat.step, ...extra });
          await p.getByRole(flat.step.role, { name: flat.step.name, exact: true }).click();
          await p.waitForURL(/\/en\/$/);
          clicked = true;
          return undefined;
        },
        isWall: async (page) => {
          if (clicked && page.url().endsWith('/en/') && !page.__mid) {
            page.__mid = true;
            await page.goBack();
            const mid = await midNavigation(page);
            const w = await isWallOf(mid);
            await page.goForward();
            return w;
          }
          return isWallOf(page);
        },
        cancelled: () => false,
        screenName: (url) => new URL(url).pathname,
        past: () => [],
        stepTimeoutMs: 3000,
        zoom: async () => '',
      });
      await context.close();
      return { out, turns, steps };
    };
    // 前の見立て（読めない = ログイン画面）では、ログイン画面でないページで login-wall になっていた（再現）
    const before = await run((page) => isLoginWall(page, site.url, undefined, true));
    assert.equal(before.out.observed.reason, 'login-wall');
    // 今の見立て（graph と同じ形）: 読めないのは送らないだけで、落ち着いてから見立て直して続く
    const now = await run((page) => loginWallOf(page, site.url).then((w) => (w === 'unknown' ? w : w === 'wall')));
    assert.equal(now.out.observed.result, 'done', JSON.stringify(now.out.observed));
    assert.equal(now.out.observed.reason, undefined);
    assert.equal(now.steps.length, 1);
    assert.deepEqual(now.out.observed.path, ['/', '/en/']);
    // AI に見せたのは押す前と移った後の 2 枚だけ（読めなかった見立ての間の画面は送っていない）
    assert.deepEqual(now.turns.filter((t) => t.kind !== 'end').map((t) => new URL(t.view.url).pathname), ['/', '/en/']);
  } finally {
    site.server.closeAllConnections();
    site.server.close();
  }
});

test('本物のログイン画面（パスワード欄）では、今までどおり手を起こさず、画面を送らずに login-wall で止まる', async () => {
  const site = await serveSite();
  const context = await browser.newContext();
  try {
    const p = await context.newPage();
    await p.goto(site.url);
    const turns = [];
    const steps = [];
    const out = await driveTask({
      unit: unit(),
      session: 's-login',
      page: async () => p,
      baseUrl: site.url,
      ask: async (turn) => {
        turns.push(turn);
        if (turn.kind === 'end') assert.fail('ログイン画面は送らない');
        // 答えを待つ間にログイン画面へ戻された（ログイン切れ）
        await p.goto(`${site.url}login`);
        return { move: { kind: 'act', why: '押す', step: { action: 'click', role: 'button', name: '押す', describe: '押す' } } };
      },
      runStep: async (flat) => {
        steps.push(flat.step);
        return undefined;
      },
      isWall: (page) => loginWallOf(page, site.url).then((w) => (w === 'unknown' ? w : w === 'wall')),
      cancelled: () => false,
      screenName: (url) => url,
      past: () => [],
      stepTimeoutMs: 3000,
      zoom: async () => '',
    });
    assert.equal(out.observed.reason, 'login-wall');
    assert.equal(out.observed.result, 'not-judged');
    assert.equal(steps.length, 0);
    assert.equal(turns.length, 1);
    // 最初からログイン画面なら、AI に一度も見せない
    const turns2 = [];
    const out2 = await driveTask({
      unit: unit(),
      session: 's-login2',
      page: async () => p,
      baseUrl: site.url,
      ask: async (turn) => {
        turns2.push(turn);
        return { summary: SUMMARY };
      },
      runStep: async () => undefined,
      isWall: (page) => loginWallOf(page, site.url).then((w) => (w === 'unknown' ? w : w === 'wall')),
      cancelled: () => false,
      screenName: (url) => url,
      past: () => [],
      stepTimeoutMs: 3000,
      zoom: async () => '',
    });
    assert.equal(out2.observed.reason, 'login-wall');
    assert.equal(turns2.length, 0);
  } finally {
    await context.close();
    site.server.closeAllConnections();
    site.server.close();
  }
});

test('読めないまま続くなら、画面を送らずに browser（ログインの壁とは言わない）で止まる', async () => {
  const r = await drive({ html: `<h1>申請</h1><button>押す</button>${LONG}`, wall: () => 'unknown', ask: (turn) => (turn.kind === 'end' ? { summary: SUMMARY } : assert.fail('読めない画面は送らない')) });
  assert.equal(r.out.observed.reason, 'browser');
  assert.equal(r.out.observed.result, 'not-judged');
  assert.equal(r.steps.length, 0);
  for (const turn of r.turns) assert.equal(turn.view, undefined);
});

test('手を起こす直前に読めなくなったら、その手は起こさず撮り直して聞き直す', async () => {
  // 0: 最初の見立て（違う）→ 1: 手の直前（読めない）→ 2・3: 撮り直しても読めない → 以降は違う
  const r = await drive({
    html: `<h1>申請</h1><button>押す</button>${LONG}`,
    wall: (n) => (n >= 1 && n <= 3 ? 'unknown' : false),
    ask: (turn, i) => (turn.kind === 'end' ? { summary: SUMMARY } : i === 0 ? clickPress(turn) : { move: { kind: 'finish', claim: '押せた' } }),
  });
  assert.equal(r.out.observed.result, 'done');
  assert.equal(r.steps.length, 0);
  assert.equal(r.turns.filter((t) => t.kind !== 'end').length, 2);
});

test('読めない後にログイン画面になったら、今までどおり login-wall（再ログインへ回る）で、画面を送らない', async () => {
  // 0: 最初（違う）→ 1: 手の直前（読めない）→ 2: 撮り直すとログイン画面
  const r = await drive({ wall: (n) => (n === 1 ? 'unknown' : n >= 2), ask: (turn) => (turn.kind === 'end' ? assert.fail('ログイン画面は送らない') : clickPress(turn)) });
  assert.equal(r.out.observed.reason, 'login-wall');
  assert.equal(r.steps.length, 0);
  assert.equal(r.turns.length, 1);
});

test('終えたと言った後の画面を聞き直しても読めなければ、できた にせず browser', async () => {
  const r = await drive({ html: `<h1>申請</h1><button>押す</button>${LONG}`, wall: (n) => (n >= 1 ? 'unknown' : false), ask: (turn) => (turn.kind === 'end' ? { summary: SUMMARY } : { move: { kind: 'finish', claim: '押せた' } }) });
  assert.equal(r.out.observed.reason, 'browser');
  assert.equal(r.out.observed.result, 'not-judged');
  const end = r.turns.find((t) => t.kind === 'end');
  assert.equal(end.claim, undefined);
});

test('AI がパスワード・認証コードの欄に打った値は、記録・AI に送る手から伏せる（ふつうの欄はそのまま）', async () => {
  const html = '<label>合言葉 <input type="password" id="pw"></label><input aria-label="認証コード" autocomplete="one-time-code"><input aria-label="メモ">';
  const kept = [];
  const fill = (turn, name, value) => ({ move: { kind: 'act', why: `${value} を入れる`, step: { action: 'fill', ref: refOf(turn.view.aria, 'textbox', name), value, describe: `${name}に ${value} を入れる` } } });
  const r = await drive({
    html,
    kept,
    ask: (turn, i) => {
      if (turn.kind === 'end') return { summary: SUMMARY };
      if (i === 0) return fill(turn, '合言葉', 'hunter22');
      if (i === 1) return fill(turn, '認証コード', '12');
      if (i === 2) return fill(turn, 'メモ', 'ふつうの文');
      return { move: { kind: 'finish', claim: '入れた' } };
    },
  });
  // 手の値は起こす手にはそのまま渡し、文となぜ からは伏せる
  assert.equal(r.steps[0].value, 'hunter22');
  assert.equal(r.steps[0].describe, '合言葉に [redacted] を入れる');
  assert.equal(r.steps[0].why, '[redacted] を入れる');
  // 短い値も手の文からは伏せる。以後のどこからも伏せる（覚えさせる）のは長い値だけ
  assert.equal(r.steps[1].describe, '認証コードに [redacted] を入れる');
  assert.deepEqual(kept, ['hunter22']);
  assert.equal(r.steps[2].describe, 'メモに ふつうの文 を入れる');
  // 親には伏せた文と why を返し、終わりの手の一覧も伏せてある
  assert.deepEqual(r.turns[1].last, { ok: true, describe: '合言葉に [redacted] を入れる', why: '[redacted] を入れる' });
  assert.equal(r.turns[3].last.why, undefined);
  const end = r.turns.at(-1);
  assert.ok(!JSON.stringify(end.hands).includes('hunter22'));
});

test('メールのコードと同じ伏せ方: 覚えた値は why・感想・詰まった所の一言からも伏せる', () => {
  const m = createMailRedactor();
  m.capture('hunter22');
  const out = m.redact({ why: 'hunter22 で入る', impression: 'hunter22 は覚えにくい', stuck: [{ hand: 0, note: 'hunter22 が通らない' }], claim: 'hunter22 で入れた', key: 'hunter22' });
  assert.deepEqual(out, { why: '[redacted] で入る', impression: '[redacted] は覚えにくい', stuck: [{ hand: 0, note: '[redacted] が通らない' }], claim: '[redacted] で入れた', key: 'hunter22' });
});

test('節の後に受け取り終えたファイルは、いちばん新しい受け取りにしない（後ろの手の expectDownload は後ろのファイルを見る）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-task-dl-'));
  const box = new DownloadBox(path.join(dir, 'downloads'), dir);
  const p = await browser.newPage();
  let release;
  const gate = new Promise((r) => (release = r));
  let late;
  try {
    await p.setContent('<a href="data:text/plain,AAA" download="a.txt">A</a> <a href="data:text/plain,BBB" download="b.txt">B</a>');
    const out = await driveTask({
      unit: unit(),
      session: 's-dl',
      page: async () => p,
      ask: async (turn) => {
        if (turn.kind === 'end') return { summary: SUMMARY };
        if (turn.kind === 'start') return { move: { kind: 'act', why: '落とす', step: { action: 'click', ref: refOf(turn.view.aria, 'link', 'A'), describe: 'A を落とす' } } };
        return { move: { kind: 'finish', claim: '落とした' } };
      },
      runStep: async (flat) => {
        await p.getByRole('link', { name: flat.step.name ?? 'A', exact: true }).click();
        return undefined;
      },
      // A の受け取りは節が終わるまで終わらない（遅いファイル）
      saveDownload: async (d, keep) => {
        late = gate.then(() => box.save(d, keep));
        return late;
      },
      filesWaitMs: 300,
      isWall: async () => false,
      cancelled: () => false,
      screenName: () => '/',
      past: () => [],
      stepTimeoutMs: 2000,
      zoom: async () => '',
    });
    assert.equal(out.observed.result, 'done');
    // 後ろの節の download の手が B を受け取る。そのあとで A の受け取りが終わっても、いちばん新しいのは B のまま
    const b = await box.receive(p, p.getByRole('link', { name: 'B', exact: true }), 5000);
    assert.equal(b.name, 'b.txt');
    release();
    const a = await late;
    assert.equal(a.name, 'a.txt');
    assert.equal(box.last.name, 'b.txt');
    assert.ok(fs.existsSync(path.join(dir, 'downloads', 'a.txt')));
  } finally {
    await p.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('アプリの窓に重ねたページ（#1139）: 中身を見出し付きで見せ、v1… の手はそのページで起こし、拡大もそのページで撮る', async () => {
  const context = await browser.newContext();
  try {
    const win = await context.newPage();
    await win.setContent('<h1>窓</h1><div style="width:400px;height:300px"></div><button>窓のボタン</button>');
    const tab = await context.newPage();
    await tab.setContent('<title>試験のサイト</title><h1>試験のサイト</h1><button onclick="this.textContent=\'押された\'">押す</button>');
    const rect = { x: 100, y: 50, width: 400, height: 300 };
    const composed = [];
    const views = {
      shown: async () => [{ page: tab, rect, clip: rect, scale: 1 }],
      compose: async (base, layers) => {
        composed.push(layers.map((l) => l.rect));
        return `composed:${base.length}`;
      },
    };
    const turns = [];
    const ons = [];
    const zooms = [];
    const out = await driveTask({
      unit: unit(),
      session: 's-views',
      page: async () => win,
      anySite: true,
      views,
      ask: async (turn) => {
        turns.push(turn);
        if (turn.kind === 'end') return { summary: SUMMARY };
        if (turns.length === 1) return { move: { kind: 'zoom', box: { x: 120, y: 60, w: 100, h: 50 } } };
        if (turns.length === 2) return { move: { kind: 'act', why: '押す', step: { action: 'click', ref: refOf(turn.view.aria, 'button', '押す'), describe: '押す' } } };
        if (turns.length === 3) return { move: { kind: 'act', why: '読み直す', step: { action: 'reload' } } };
        return { move: { kind: 'finish', claim: '押された' } };
      },
      runStep: async (flat, _extra, on) => {
        ons.push(on);
        if (flat.step.action === 'click') await on.getByRole(flat.step.role, { name: flat.step.name }).click();
        return undefined;
      },
      isWall: async () => false,
      cancelled: () => false,
      screenName: () => '/',
      past: () => [],
      stepTimeoutMs: 2000,
      zoom: async (p, box) => {
        zooms.push({ p, box });
        return 'z';
      },
    });
    const aria = turns[0].view.aria;
    // 重ねたページが先に、見出しの下に字下げして入る。窓の読み取りも残る
    assert.match(aria, /^- document "窓に重ねたページ 1: 試験のサイト" \[box=100,50,400,300\]:/);
    assert.ok(aria.indexOf('試験のサイト') < aria.indexOf('窓のボタン'));
    const ref = refOf(aria, 'button', '押す');
    assert.match(ref, /^v1e\d+$/);
    assert.match(refOf(aria, 'button', '窓のボタン'), /^e\d+$/);
    // スクショは窓に重ねたもの
    assert.match(turns[0].view.shot, /^composed:/);
    assert.deepEqual(composed[0], [rect]);
    // 拡大は重ねたページの中の座標で、そのページを撮る
    assert.equal(zooms[0].p, tab);
    assert.deepEqual(zooms[0].box, { x: 20, y: 10, w: 100, h: 50 });
    // 手は重ねたページで起き、役と名前で長持ちする指定に直っている
    assert.equal(ons[0], tab);
    assert.equal(await tab.getByRole('button', { name: '押された' }).count(), 1);
    // 戻る・進む・再読み込みは窓でなく、重ねたページに当てる（アプリの窓を読み込み直さない）
    assert.equal(ons[1], tab);
    assert.equal(out.observed.result, 'done');
  } finally {
    await context.close();
  }
});

test('重ねたページの読み取り: box は窓の中の位置と倍率に直し、ref の頭に印を付ける。無い印の ref は断る', async () => {
  const { layerAria, layerRef } = await import('../dist/drivers/task.js');
  const text = layerAria('- heading "見出し" [level=1] [ref=e2] [box=10,20,30,40]\n- button "押す" [ref=f1e3] [box=0,0,10,10]', { tag: 'v2', rect: { x: 100, y: 50, width: 400, height: 300 }, scale: 0.5 }, 2, '題');
  assert.equal(text, '- document "窓に重ねたページ 2: 題" [box=100,50,400,300]:\n  - heading "見出し" [level=1] [ref=v2e2] [box=105,60,15,20]\n  - button "押す" [ref=v2f1e3] [box=100,50,5,5]');
  assert.deepEqual(layerRef('v2f1e3'), { tag: 'v2', ref: 'f1e3' });
  assert.equal(layerRef('e12'), null);
  assert.equal(layerRef('f1e3'), null);
});

test('重ねたページが親・窓の端で切り取られていたら、見えない所の要素は中身ごと読み取りから外す（スクロールの先は残す）', async () => {
  const { layerAria } = await import('../dist/drivers/task.js');
  const aria = [
    '- main [ref=e1] [box=0,0,200,1000]:',
    '  - button "見える" [ref=e2] [box=10,10,50,20]',
    '  - region "切れた所" [ref=e3] [box=150,10,40,40]:',
    '    - text: 隠れた文',
    '  - button "先の方" [ref=e4] [box=10,900,50,20]',
  ].join('\n');
  // view は幅 200・高さ 300。親で左の 100 だけ見えている
  const text = layerAria(aria, { tag: 'v1', rect: { x: 0, y: 0, width: 200, height: 300 }, clip: { x: 0, y: 0, width: 100, height: 300 }, scale: 1 }, 1, '題');
  assert.match(text, /\[box=0,0,100,300\]:/);
  assert.match(text, /見える/);
  assert.doesNotMatch(text, /切れた所|隠れた文/);
  assert.match(text, /先の方/);
});

test('人が辿る画面の名前は 遷移図の画面名 → 見出し → 題 → path（#1271）', () => {
  assert.equal(screenLabel('設定', { url: 'app://x/', title: 't', aria: '- heading "h"' }), '設定');
  assert.equal(screenLabel('/', { url: 'app://x/', title: 'echo', aria: '- main:\n  - heading "変更を開く" [level=1]' }), '変更を開く');
  assert.equal(screenLabel('/a', { url: 'http://h/a', title: '題', aria: '' }), '題');
  assert.equal(screenLabel('/a', { url: 'http://h/a', title: '', aria: '' }), '/a');
});
