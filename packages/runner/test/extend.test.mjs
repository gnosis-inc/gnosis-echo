// 時間切れの延長（#528）。長い上限を付けた確認の手が時間切れになったら、画面を見て判断してもらい、
// 進んでいれば同じ手をもう一度待つ。画面がまったく変わっていなければ聞かずに失敗のまま。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { COMMON_ACCOUNT, Project, planTest, writeTestGraph } from '@gnosis-echo/core';
import { runTestGraph } from '../dist/drivers/graph.js';
import { isLoginWall } from '../dist/drivers/web.js';
import { chromium } from 'playwright';
import { canExtend, decideExtension } from '../dist/drivers/extend.js';

// 「分析中 0」のあと「完了」が出るページ。moving なら待っている間「分析中 n」の数字が動く。
// endsWhenAsked なら、AI に判断を頼んだ時に終わる（/state を見て待つ）。そうでなければ終わらない。
// ページを開いてからの時刻で終わらせない（#1175）。Windows の CI では手の始まりや撮影が遅れ、時間切れの前に終わったり、
// 判断のための撮影の最中に終わって（埋め込みの枠の位置がずれ）延長の判断ごと取りやめになったりして、落ちたり通ったりした
// 埋め込みのページ（入力欄に値が入っている）も置く。写しでは枠ごと塗る
const page = (endsWhenAsked, moving) => `<!doctype html><html><body><p id="s">分析中 0</p>
<iframe srcdoc="<input aria-label='コード' value='123456'>"></iframe>
<script>
  let n = 0;
  const tick = ${moving} ? setInterval(() => { s.textContent = '分析中 ' + (++n); }, 200) : 0;
  const finish = () => { clearInterval(tick); s.remove(); const d = document.createElement('h1'); d.textContent = '完了'; document.body.append(d); };
  const poll = ${endsWhenAsked} ? setInterval(async () => { if ((await (await fetch('/state')).text()) === 'done') { clearInterval(poll); finish(); } }, 100) : 0;
</script></body></html>`;

const waitDone = { action: 'expectVisible', text: '完了', timeoutMs: 1500, extendWhileProgressing: true, describe: '分析が終わる' };

async function runWith({ endsWhenAsked, moving, judge, extendMs = 4000, check = waitDone, login = false, common = false, askLogin = false }) {
  let judged = false;
  const server = http.createServer((req, res) => {
    if (req.url === '/state') return res.end(judged ? 'done' : 'wait');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    // login: パスワード欄のあるログイン画面（ログインを人に頼まない実行でも送らない）
    res.end(login ? page(endsWhenAsked, moving).replace('<p id="s">', '<input type="password" aria-label="パスワード"><p id="s">') : page(endsWhenAsked, moving));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-extend-'));
  try {
    const p = new Project(dir);
    p.writeConfig({ name: 'x', baseUrl: `http://127.0.0.1:${server.address().port}`, stepTimeoutMs: 500, headed: false });
    const open = p.createNode({ title: '開く', test: false, steps: [{ action: 'goto', path: common ? `http://127.0.0.1:${server.address().port}/` : '/', describe: '開く' }] });
    writeTestGraph(p, {
      id: 'wait',
      title: '分析の完了を待つ',
      purpose: '分析が終わる',
      features: ['分析'],
      nodes: [
        { id: 'o', ...(common ? { in: 'common', steps: [{ action: 'goto', path: `http://127.0.0.1:${server.address().port}/`, describe: '開く' }] } : { use: open.id }) },
        { id: 'c', after: ['o'], ...(common ? { in: 'common' } : {}), check: { confirms: '分析', causedBy: 'o', steps: [check] } },
      ],
    });
    const { plan, problems } = planTest(p, 'wait');
    assert.deepEqual(problems, []);
    const asked = [];
    const logs = [];
    const commonState = path.join(dir, 'common.json');
    if (common) fs.writeFileSync(commonState, JSON.stringify({ cookies: [], origins: [] }));
    const result = await runTestGraph({
      plan,
      config: { ...p.readConfig(), device: 'pc' },
      outDir: path.join(dir, 'out'),
      filesDir: p.filesDir,
      storages: common ? { [COMMON_ACCOUNT]: commonState } : {},
      token: 'ab12',
      askLogin,
      ...(judge ? { extend: { judge: async (q) => (asked.push(q), (judged = true), judge(q)), extendMs, lookBackMs: 600 } } : {}),
      emit: (e) => e.type === 'log' && logs.push(e.message),
      waitForUser: async () => {},
      waitForInput: async () => '',
    });
    return { result, asked, logs, step: result.steps.find((s) => s.describe === '分析が終わる') };
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('対象は extendWhileProgressing を付け、stepTimeoutMs より長い上限を付けた確認の手だけ', () => {
  const on = { extendWhileProgressing: true };
  assert.equal(canExtend({ action: 'expectVisible', text: 'a', timeoutMs: 60000, describe: 'x', ...on }, 15000), true);
  // 付けていない手の合否は変えない
  assert.equal(canExtend({ action: 'expectVisible', text: 'a', timeoutMs: 60000, describe: 'x' }, 15000), false);
  assert.equal(canExtend({ action: 'expectVisible', text: 'a', describe: 'x', ...on }, 15000), false);
  assert.equal(canExtend({ action: 'expectVisible', text: 'a', timeoutMs: 15000, describe: 'x', ...on }, 15000), false);
  assert.equal(canExtend({ action: 'click', text: 'a', timeoutMs: 60000, describe: 'x', ...on }, 15000), false);
});

test('画面が動いていて AI が「進んでいる」と言えば延長し、通ったことと延長したことを残す', { timeout: 60_000 }, async () => {
  const { result, asked, step } = await runWith({ endsWhenAsked: true, moving: true, judge: async () => ({ progressing: true, reason: '分析中の数字が増えている' }) });
  assert.equal(result.status, 'passed', JSON.stringify(step));
  assert.equal(asked.length, 1);
  assert.ok(asked[0].shot);
  assert.equal(asked[0].aria, '');
  assert.doesNotMatch(asked[0].aria, /123456/);
  assert.deepEqual(step.extended, { ms: 4000, reason: '分析中の数字が増えている' });
});

test('延長しても終わらなければ、延長したと書いて失敗にする', { timeout: 60_000 }, async () => {
  const { result, step } = await runWith({ endsWhenAsked: false, moving: true, extendMs: 1000, judge: async () => ({ progressing: true, reason: '動いている' }) });
  assert.equal(result.status, 'failed');
  assert.ok(step.extended);
  assert.match(step.error, /延長しても終わりませんでした/);
});

test('AI が「止まっている」と言えば延長しない', { timeout: 60_000 }, async () => {
  const { result, asked, step } = await runWith({ endsWhenAsked: true, moving: true, judge: async () => ({ progressing: false, reason: 'エラーが出ている' }) });
  assert.equal(result.status, 'failed');
  assert.equal(asked.length, 1);
  assert.equal(step.extended, undefined);
  assert.match(step.error, /延長しませんでした（エラーが出ている）/);
});

test('画面がまったく変わっていなければ AI に聞かずに失敗のまま', { timeout: 60_000 }, async () => {
  const { result, asked, logs } = await runWith({ endsWhenAsked: false, moving: false, judge: async () => ({ progressing: true, reason: '' }) });
  assert.equal(result.status, 'failed');
  assert.equal(asked.length, 0);
  assert.ok(logs.some((m) => m.includes('画面が変わっていない')), logs.join('\n'));
  assert.match(result.steps.find((s) => s.describe === '分析が終わる').error, /画面が変わっていないため延長しませんでした/);
});

test('ログイン画面で時間切れになったら、AI に送らずに失敗のまま', { timeout: 60_000 }, async () => {
  const { result, asked } = await runWith({ endsWhenAsked: false, moving: true, judge: async () => ({ progressing: true, reason: 'x' }), login: true });
  assert.equal(result.status, 'failed');
  assert.equal(asked.length, 0);
});

for (const mode of [{ common: false, askLogin: true }, { common: true, askLogin: false }]) {
  test('ログイン画面を送らない（共通=' + mode.common + '、ログイン依頼=' + mode.askLogin + '）', { timeout: 60_000 }, async () => {
    const { result, asked } = await runWith({ endsWhenAsked: false, moving: true, judge: async () => ({ progressing: true, reason: 'x' }), login: true, ...mode });
    assert.equal(result.status, 'failed');
    assert.equal(asked.length, 0);
    assert.ok(result.steps.every(s => !s.extended));
    if (mode.common) assert.ok(result.steps.some(s => s.account === COMMON_ACCOUNT));
  });
}

test('判断を頼む口が無ければ（CLI だけの実行）、今までどおり時間切れで失敗し、CI で通す直し方を添える', { timeout: 60_000 }, async () => {
  const { result, step } = await runWith({ endsWhenAsked: true, moving: true });
  assert.equal(result.status, 'failed');
  assert.equal(step.extended, undefined);
  assert.match(step.error, /timeoutMs を延ばしてください/);
});

test('extendWhileProgressing を付けていない手は、判断を頼める実行でも今までどおり失敗', { timeout: 60_000 }, async () => {
  const { result, asked, step } = await runWith({ endsWhenAsked: true, moving: true, judge: async () => ({ progressing: true, reason: 'x' }), check: { ...waitDone, extendWhileProgressing: undefined } });
  assert.equal(result.status, 'failed');
  assert.equal(asked.length, 0);
  assert.doesNotMatch(step.error, /timeoutMs を延ばして/);
});

test('「出てから消える」で出たことを確かめ済みなら、判断の間に消えても延長で通る', { timeout: 60_000 }, async () => {
  // 「分析中」は判断を頼んだ時に消え始める。判断（2 秒かかる）の間に消える
  const check = { action: 'expectHidden', text: '分析中', appearFirst: true, timeoutMs: 1500, extendWhileProgressing: true, describe: '分析が終わる' };
  const { result, asked, step } = await runWith({
    endsWhenAsked: true,
    moving: true,
    check,
    judge: async () => {
      await new Promise((r) => setTimeout(r, 2000));
      return { progressing: true, reason: '分析中' };
    },
  });
  assert.equal(asked.length, 1);
  assert.equal(result.status, 'passed', step.error);
  assert.ok(step.extended);
});

async function withProgressPage(work) {
  const embedded = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(req.url === '/nested' ? '<input value="nested-secret">' : '<input value="iframe-secret"><iframe src="/nested"></iframe>');
  });
  await new Promise(r => embedded.listen(0, '127.0.0.1', r));
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><style>
      body{margin:0;background:red}input,textarea,select,[contenteditable],iframe{position:absolute;box-sizing:border-box;width:220px;left:20px}
      input{top:20px;height:40px}textarea{top:80px;height:60px}select{top:160px;height:40px}[contenteditable]{top:220px;height:60px}iframe{top:20px;left:300px;width:250px;height:240px;border:0}
    </style><input id="plain" aria-label="ID" value="input-secret">
    <textarea id="memo" aria-label="メモ">first-secret\nsecond-secret</textarea>
    <select id="choice" aria-label="選択"><option selected>select-secret</option></select>
    <div id="rich" contenteditable role="textbox" aria-label="編集">rich-secret<p>child-secret</p></div>
    <iframe id="embed" src="http://127.0.0.1:${embedded.address().port}/"></iframe>`);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 400 } });
    await page.goto(base + '/work?token=query-secret#fragment-secret');
    await work(page, base);
  } finally {
    await browser.close();
    await Promise.all([new Promise(r => server.close(r)), new Promise(r => embedded.close(r))]);
  }
}

const question = { index: 0, describe: '処理が終わる', waitedMs: 1500 };

test('入力欄と別オリジン・入れ子iframeを画像の画素で伏せ、複数行の入力値は読み取りとして送らない', { timeout: 60_000 }, async () => {
  await withProgressPage(async (page, base) => {
    assert.equal(page.frames().length, 3);
    const raw = await page.locator('body').ariaSnapshot();
    assert.match(raw, /second-secret/);
    assert.match(raw, /child-secret/);
    const asked = [];
    const judge = async q => { asked.push(q); return { progressing: false, reason: 'まだ不明' }; };
    const maySend = async () => !(await isLoginWall(page, base, undefined, true));
    await decideExtension(page, question, undefined, judge, maySend);
    assert.equal(asked.length, 1);
    assert.equal(asked[0].url, '');
    assert.equal(asked[0].aria, '');
    const points = [];
    for (const selector of ['#plain', '#memo', '#choice', '#rich', '#embed']) {
      const b = await page.locator(selector).boundingBox();
      points.push({ x: Math.floor(b.x + b.width / 2), y: Math.floor(b.y + b.height / 2) });
    }
    points.push({ x: 750, y: 350 });
    // 判断へ実際に渡したJPEGをブラウザでデコードする（取得オプションだけを検査しない）。
    const pixels = await page.evaluate(async ({ shot, points }) => {
      const img = new Image(); img.src = 'data:image/jpeg;base64,' + shot; await img.decode();
      const canvas = document.createElement('canvas'); canvas.width = img.width; canvas.height = img.height;
      const ctx = canvas.getContext('2d'); ctx.drawImage(img, 0, 0);
      return points.map(p => Array.from(ctx.getImageData(p.x, p.y, 1, 1).data));
    }, { shot: asked[0].shot, points });
    for (const pixel of pixels.slice(0, -1)) for (const c of pixel.slice(0, 3)) assert.ok(Math.abs(c - 136) <= 8, JSON.stringify(pixel));
    assert.ok(pixels.at(-1)[0] > 240 && pixels.at(-1)[1] < 15, 'マスク外の画面は判断に使える');
    await page.evaluate(() => {
      document.querySelector('#plain').value = 'changed-secret';
      document.querySelector('#memo').value = 'changed\nmultiline-secret';
      document.querySelector('#rich').textContent = 'changed-rich-secret';
    });
    const decision = await decideExtension(page, question, Buffer.from(asked[0].shot, 'base64'), judge, maySend);
    assert.equal(decision.why, 'still');
    assert.equal(asked.length, 1, '伏せた入力値だけの変化では判断を呼ばない');
  });
});

test('マスク付きの撮影が失敗したら、読み取りだけに切り替えてAIに送らない', { timeout: 60_000 }, async () => {
  await withProgressPage(async page => {
    let calls = 0;
    page.screenshot = async () => { throw Error('cannot capture masked view'); };
    const listeners = page.listenerCount('framenavigated');
    await assert.rejects(decideExtension(page, question, undefined, async () => { calls++; return { progressing: true, reason: 'x' }; }, async () => true), /cannot capture/);
    assert.equal(calls, 0);
    assert.equal(page.listenerCount('framenavigated'), listeners);
  });
});

for (const navigation of [true, false]) {
  test('撮影中にログイン画面へ移った資料を送らない（ページ遷移=' + navigation + '）', { timeout: 60_000 }, async () => {
    await withProgressPage(async (page, base) => {
      let calls = 0;
      const screenshot = page.screenshot.bind(page);
      page.screenshot = async options => {
        const shot = await screenshot(options);
        if (navigation) await page.goto(base + '/login');
        else await page.evaluate(() => { const p = document.createElement('input'); p.type = 'password'; document.body.append(p); });
        return shot;
      };
      const maySend = async () => !(await isLoginWall(page, base, undefined, true));
      await assert.rejects(decideExtension(page, question, undefined, async () => { calls++; return { progressing: true, reason: 'x' }; }, maySend), /changed while capturing/);
      assert.equal(calls, 0);
    });
  });
}

test('送信前だけ、判定の例外・期限切れ・閉じたページを安全な画面と扱わない', { timeout: 30_000 }, async () => {
  const make = count => ({ isClosed: () => false, url: () => 'http://example.test/work', frames: () => [{ locator: () => ({ count }) }] });
  const broken = make(async () => { throw Error('frame detached'); });
  assert.equal(await isLoginWall(broken, 'http://example.test', undefined, true), true);
  assert.equal(await isLoginWall(broken, 'http://example.test'), false);
  const stuck = make(() => new Promise(() => {}));
  assert.deepEqual(await Promise.all([isLoginWall(stuck, 'http://example.test', undefined, true), isLoginWall(stuck, 'http://example.test')]), [true, false]);
  const closed = { isClosed: () => true };
  assert.equal(await isLoginWall(closed, 'http://example.test', undefined, true), true);
  assert.equal(await isLoginWall(closed, 'http://example.test'), false);
});

for (const change of ['replace', 'move']) {
  test('撮影中の入力欄の差し替え・移動を検出して送信しない（' + change + '）', { timeout: 60_000 }, async () => {
    await withProgressPage(async (page, base) => {
      let calls = 0;
      const screenshot = page.screenshot.bind(page);
      page.screenshot = async options => {
        const shot = await screenshot(options);
        await page.evaluate(kind => {
          const input = document.querySelector('#plain');
          if (kind === 'replace') {
            const replacement = input.cloneNode(); replacement.value = 'new-input-secret'; input.replaceWith(replacement);
          } else input.style.left = '60px';
        }, change);
        return shot;
      };
      const maySend = async () => !(await isLoginWall(page, base, undefined, true));
      await assert.rejects(decideExtension(page, question, undefined, async () => { calls++; return { progressing: true, reason: 'x' }; }, maySend), /controls changed while capturing/);
      assert.equal(calls, 0);
    });
  });
}
