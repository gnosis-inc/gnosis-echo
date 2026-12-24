// テスト（操作と確認の DAG）の実行。2 人のアカウント（クッキーで見分ける小さなチャットのサービス）で、
// 「B がチャットを作る → A の自分のチャットに無い → フィルターで出る → B が消す」を本当に走らせる。
// 先に `npm run build` で core と runner の dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Project, writeScreen, writeTestGraph } from '@gnosis-echo/core';

const entry = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'index.js');

/** chats: { name, owner, at }。filterBroken なら「全てのチャット」でも自分の分しか出ない */
function chatService() {
  const state = { chats: [{ name: '既存のチャット', owner: 'alice', at: 0 }], filterBroken: false };
  const page = (user, all) => {
    const list = state.chats.filter((c) => (all && !state.filterBroken) || c.owner === user);
    const pending = state.chats.some((c) => c.owner === user && Date.now() - c.at < 1200);
    return `<!doctype html><html><head><meta charset="utf-8">${pending ? '<meta http-equiv="refresh" content="1">' : ''}</head><body>
<h1>${user} のチャット</h1>
<a href="${all ? '/' : '/?all=1'}">${all ? '自分のチャット' : '全てのチャット'}</a>
<a href="/export.csv">CSV で落とす</a>
<form method="post" action="/chat"><input aria-label="メッセージ" name="name"><button>送信</button></form>
${pending ? '<button>停止</button>' : ''}
<ul>${list.map((c) => `<li>${c.name}（${c.owner}）<form method="post" action="/delete" style="display:inline"><input type="hidden" name="name" value="${c.name}"><button aria-label="${c.name} を削除">削除</button></form></li>`).join('')}</ul>
</body></html>`;
  };
  const server = http.createServer((req, res) => {
    // 認証付きの API（request の手が準備・後片付けで叩く）。ブラウザのログインとは別
    if (req.url.startsWith('/api/')) {
      if (req.headers.authorization !== 'Bearer api-key-1') return res.writeHead(401).end();
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        if (req.method === 'POST') {
          const name = JSON.parse(body).name;
          state.chats.push({ name, owner: 'bob', at: 0 });
          return res.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({ chat: { name } }));
        }
        const name = decodeURIComponent(req.url.slice('/api/chats/'.length));
        state.chats = state.chats.filter((c) => c.name !== name);
        res.writeHead(204).end();
      });
      return;
    }
    const user = /user=(\w+)/.exec(req.headers.cookie ?? '')?.[1];
    if (!user) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body><h1>ログイン</h1><input type="password"></body></html>');
      return;
    }
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const name = new URLSearchParams(body).get('name') ?? '';
        if (req.url === '/chat') state.chats.push({ name, owner: user, at: Date.now() });
        if (req.url === '/delete') state.chats = state.chats.filter((c) => !(c.name === name && c.owner === user));
        res.writeHead(303, { location: '/' });
        res.end();
      });
      return;
    }
    if (req.url === '/export.csv') {
      // 一覧を CSV で落とす（タスクの節で、審判が落ちたファイルの中身を見る）
      res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="chats.csv"' });
      res.end(`name,owner\n${state.chats.map((c) => `${c.name},${c.owner}`).join('\n')}\n`);
      return;
    }
    if (req.url === '/freeze') {
      // 描画が止まったページ（Windows で 3 本同時に走らせたときの「固まったまま」の真似）。
      // 無限ループでパーサが止まり domcontentloaded は来ない。以降、このタブへの問い合わせは戻ってこない
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body><h1>固まる</h1><script>for(;;){}</script></body></html>');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(page(user, req.url.includes('all=1')));
  });
  return { server, state };
}

function storage(dir, user) {
  const file = path.join(dir, `${user}.json`);
  fs.writeFileSync(
    file,
    JSON.stringify({ cookies: [{ name: 'user', value: user, domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] }),
  );
  return file;
}

async function setup() {
  const { server, state } = chatService();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-graph-run-'));
  const p = new Project(dir);
  p.writeConfig({
    name: 'chat',
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    stepTimeoutMs: 3000,
    headed: false,
    accounts: [
      { id: 'admin', label: 'A（管理者）' },
      { id: 'member', label: 'B（一般）' },
    ],
  });
  const home = p.createNode({ title: 'トップを開く', test: false, steps: [{ action: 'goto', path: '/', describe: 'トップを開く' }] });
  const create = p.createNode({
    from: home.id,
    title: 'チャットを作り、生成完了まで待つ',
    test: false,
    steps: [
      { action: 'fill', role: 'textbox', name: 'メッセージ', value: '{{chat}}', describe: '「{{chat}}」と入れる' },
      { action: 'click', role: 'button', name: '送信', exact: true, describe: '送信する' },
      { action: 'expectHidden', role: 'button', name: '停止', timeoutMs: 10000, describe: '生成が終わる' },
    ],
  });
  p.writeNode({ ...p.readNode(create.id), makes: { chat: 'echo-test-{{token}}-chat' } });
  const filter = p.createNode({ title: '全てのチャットにする', test: false, steps: [{ action: 'click', role: 'link', name: '全てのチャット', describe: '全てのチャットにする' }] });
  writeTestGraph(p, {
    id: 'filter',
    title: 'フィルターで他の人のチャットを見られる',
    purpose: 'A が全てのチャットにすると、B が作ったチャットが見える',
    features: ['チャットの作成', 'チャットのフィルター'],
    nodes: [
      {
        id: 'b1',
        use: create.id,
        as: 'member',
        cleanup: [{ action: 'click', role: 'button', name: '{{chat}} を削除', describe: '作った {{chat}} を消す' }],
      },
      { id: 'c1', after: ['b1'], check: { confirms: 'チャットの作成', causedBy: 'b1', steps: [{ action: 'expectVisible', text: '{{chat}}', describe: 'B の一覧に {{chat}} が出る' }] } },
      { id: 'a1', after: ['c1'], use: home.id, as: 'admin' },
      { id: 'c2', after: ['a1'], check: { confirms: 'チャットのフィルター', pairOf: 'c3', steps: [{ action: 'expectHidden', text: '{{chat}}', describe: 'A の自分のチャットに {{chat}} が無い' }] } },
      { id: 'a2', after: ['c2'], use: filter.id },
      { id: 'c3', after: ['a2'], check: { confirms: 'チャットのフィルター', causedBy: 'a2', steps: [{ action: 'expectVisible', text: '{{chat}}', describe: '{{chat}} が出る' }] } },
    ],
  });
  const storages = path.join(dir, 'storages.json');
  fs.writeFileSync(storages, JSON.stringify({ admin: storage(dir, 'alice'), member: storage(dir, 'bob') }));
  return { server, state, dir, p, storages };
}

function run(t, runId, testId = 'filter', extraArgs = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, '--workspace', t.dir, '--test', testId, '--run', runId, '--storages', t.storages, '--token', 'ab12', ...extraArgs], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const events = [];
    let buf = '';
    child.stdout.on('data', (c) => {
      buf += c.toString();
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) events.push(JSON.parse(line));
      }
    });
    child.on('close', (code) => {
      const file = path.join(t.dir, 'runs', runId, testId, 'result.json');
      if (!fs.existsSync(file)) {
        // ブラウザが起動できない等。ランナーの最後の言葉を出して落とす
        reject(new Error(`結果がありません（終了 ${code}）: ${events.filter((e) => e.type === 'log').map((e) => e.message).join(' / ')}`));
        return;
      }
      resolve({ code, events, result: JSON.parse(fs.readFileSync(file, 'utf8')) });
    });
  });
}

test('2 人のアカウントを持ち回して DAG の順に走り、機能ごとに確かめて、作ったものを後始末する', { timeout: 90_000 }, async () => {
  const t = await setup();
  try {
    const { code, result, events } = await run(t, 'r1');
    const units = Object.fromEntries(result.units.map((u) => [u.key, `${u.account}:${u.status}`]));
    assert.deepEqual(units, { b1: 'member:passed', c1: 'member:passed', a1: 'admin:passed', c2: 'admin:passed', a2: 'admin:passed', c3: 'admin:passed' }, JSON.stringify(result.units));
    assert.equal(code, 0);
    assert.deepEqual(result.features.map((f) => `${f.feature}:${f.status}`), ['チャットの作成:confirmed', 'チャットのフィルター:confirmed']);
    assert.equal(result.values.chat, 'echo-test-ab12-chat');
    // 後始末は B として走り、作ったチャットは残っていない
    assert.ok(result.steps.some((s) => s.phase === 'finally' && s.account === 'member' && s.status === 'passed'));
    assert.deepEqual(t.state.chats.map((c) => c.name), ['既存のチャット']);
    assert.ok(result.videos.admin && result.videos.member);
    assert.ok(events.some((e) => e.type === 'unit:start' && e.key === 'a1' && e.account === 'admin'));
    // 親（アプリ）が映す実況の写しは、何も付けなければ流す
    assert.ok(events.some((e) => e.type === 'frame'));
  } finally {
    t.server.close();
    fs.rmSync(t.dir, { recursive: true, force: true });
  }
});

test('--no-live: 映す人のいない親（CLI）には実況の写しを撮らず流さない。テストはそのまま走り、録画と trace は残る（#1046）', { timeout: 90_000 }, async () => {
  const t = await setup();
  try {
    const { code, result, events } = await run(t, 'r-quiet', 'filter', ['--no-live']);
    assert.equal(code, 0, JSON.stringify(result.units));
    assert.equal(events.filter((e) => e.type === 'frame').length, 0);
    assert.ok(result.videos.admin && result.videos.member);
    assert.ok(fs.readdirSync(path.join(t.dir, 'runs', 'r-quiet', 'filter')).some((f) => /^trace-.*\.zip$/.test(f)));
    // 落ちたときも、失敗の終了コード・理由・その手の画面・録画・trace は残る（写しを撮らなくても証拠は変わらない）
    t.state.filterBroken = true;
    const broken = await run(t, 'r-quiet-ng', 'filter', ['--no-live']);
    assert.equal(broken.code, 1);
    assert.equal(broken.events.filter((e) => e.type === 'frame').length, 0);
    const failure = broken.result.steps.find((s) => s.status === 'failed');
    assert.ok(failure?.error, JSON.stringify(broken.result.steps));
    assert.ok(failure.screenshot && fs.existsSync(path.join(t.dir, 'runs', 'r-quiet-ng', 'filter', failure.screenshot)));
    assert.ok(broken.result.videos.admin);
    assert.ok(fs.readdirSync(path.join(t.dir, 'runs', 'r-quiet-ng', 'filter')).some((f) => /^trace-.*\.zip$/.test(f)));
  } finally {
    t.server.close();
    fs.rmSync(t.dir, { recursive: true, force: true });
  }
});

test('フィルターが壊れていると、その機能だけ落ちて後ろは走らず、後始末はする', { timeout: 90_000 }, async () => {
  const t = await setup();
  t.state.filterBroken = true;
  try {
    const { code, result } = await run(t, 'r2');
    assert.equal(code, 1);
    const st = Object.fromEntries(result.units.map((u) => [u.key, u.status]));
    assert.equal(st.c3, 'failed');
    const failure = result.steps.find((s) => s.status === 'failed');
    assert.match(failure.aria, /チャット/);
    assert.match(failure.url, /^http:\/\/127\.0\.0\.1:/);
    assert.ok(failure.screenshot);
    assert.deepEqual(result.features.map((f) => `${f.feature}:${f.status}`), ['チャットの作成:confirmed', 'チャットのフィルター:failed']);
    assert.deepEqual(t.state.chats.map((c) => c.name), ['既存のチャット']);
  } finally {
    t.server.close();
    fs.rmSync(t.dir, { recursive: true, force: true });
  }
});

test('B のログインが無いと、B の節で止まって後ろは走らない', { timeout: 90_000 }, async () => {
  const t = await setup();
  fs.writeFileSync(t.storages, JSON.stringify({ admin: storage(t.dir, 'alice') }));
  try {
    const { result } = await run(t, 'r3');
    const st = Object.fromEntries(result.units.map((u) => [u.key, u.status]));
    assert.deepEqual(st, { b1: 'failed', c1: 'notRun', a1: 'notRun', c2: 'notRun', a2: 'notRun', c3: 'notRun' });
    assert.deepEqual(result.features.map((f) => f.status), ['unverified', 'unverified']);
  } finally {
    t.server.close();
    fs.rmSync(t.dir, { recursive: true, force: true });
  }
});

test('遷移図の手で書いたテストも、画面までの行き方を入れて走る', { timeout: 90_000 }, async () => {
  const t = await setup();
  // 遷移図: トップ（開始画面）でチャットを作る操作と、全てのチャットへの移動
  writeScreen(t.p, {
    id: 's-top',
    title: 'チャット一覧',
    path: '/',
    start: true,
    hands: [
      {
        id: 'h-create',
        kind: 'op',
        title: 'チャットを作り、生成完了まで待つ',
        to: 's-top',
        steps: [
          { action: 'fill', role: 'textbox', name: 'メッセージ', value: '{{chat}}', describe: '「{{chat}}」と入れる' },
          { action: 'click', role: 'button', name: '送信', exact: true, describe: '送信する' },
          { action: 'expectHidden', role: 'button', name: '停止', timeoutMs: 10000, describe: '生成が終わる' },
        ],
        makes: { chat: 'echo-test-{{token}}-chat' },
        cleanup: [{ action: 'click', role: 'button', name: '{{chat}} を削除', describe: '作った {{chat}} を消す' }],
      },
      { id: 'h-all', kind: 'move', title: '全てのチャットにする', to: 's-all', steps: [{ action: 'click', role: 'link', name: '全てのチャット', describe: '全てのチャットにする' }] },
    ],
  });
  writeScreen(t.p, { id: 's-all', title: '全てのチャット', path: '/?all=1', hands: [] });
  writeTestGraph(t.p, {
    id: 'model',
    title: '遷移図の手で書いたフィルターのテスト',
    purpose: 'A が全てのチャットにすると、B が作ったチャットが見える',
    features: ['チャットのフィルター'],
    nodes: [
      { id: 'b1', use: 'h-create', as: 'member' },
      { id: 'a1', after: ['b1'], use: 'h-all', as: 'admin' },
      { id: 'c1', after: ['a1'], check: { confirms: 'チャットのフィルター', causedBy: 'a1', steps: [{ action: 'expectVisible', text: '{{chat}}', describe: '{{chat}} が出る' }] } },
    ],
  });
  try {
    const { code, result } = await run(t, 'm1', 'model');
    assert.equal(code, 0, JSON.stringify(result.units));
    assert.deepEqual(result.features.map((f) => `${f.feature}:${f.status}`), ['チャットのフィルター:confirmed']);
    // B も A も、まだ開いていないので開始画面を開いてから
    const opened = result.steps.filter((s) => s.action === 'goto').map((s) => s.account);
    assert.deepEqual(opened, ['member', 'admin']);
    assert.deepEqual(t.state.chats.map((c) => c.name), ['既存のチャット']);
  } finally {
    t.server.close();
    fs.rmSync(t.dir, { recursive: true, force: true });
  }
});

test('ブラウザが応答しなくなっても止まらず、その節を失敗にして手放し、関係の無い節は開き直して走る', { timeout: 120_000 }, async () => {
  const t = await setup();
  const freeze = t.p.createNode({ title: '固まるページを開く', test: false, steps: [{ action: 'goto', path: '/freeze', describe: '固まるページを開く' }] });
  const home = t.p.createNode({ title: 'トップを開く', test: false, steps: [{ action: 'goto', path: '/', describe: 'トップを開く' }] });
  writeTestGraph(t.p, {
    id: 'frozen',
    title: '固まるページ',
    purpose: '応答しなくなったブラウザを持ち続けない',
    features: ['固まるページ', 'トップ'],
    nodes: [
      { id: 'b1', use: freeze.id, as: 'member' },
      { id: 'c1', after: ['b1'], check: { confirms: '固まるページ', causedBy: 'b1', steps: [{ action: 'expectVisible', text: '固まる', describe: '見える' }] } },
      // b1 と前後関係が無いので、b1 が落ちても走る。member のブラウザは閉じてあるので開き直す
      { id: 'b2', use: home.id, as: 'member' },
      { id: 'c2', after: ['b2'], check: { confirms: 'トップ', causedBy: 'b2', steps: [{ action: 'expectVisible', text: 'bob のチャット', describe: '一覧が出る' }] } },
    ],
  });
  try {
    const t0 = Date.now();
    const { code, result, events } = await run(t, 'f1', 'frozen');
    assert.equal(code, 1);
    assert.ok(Date.now() - t0 < 90_000, '固まったタブを待ち続けない');
    const st = Object.fromEntries(result.units.map((u) => [u.key, u.status]));
    assert.deepEqual(st, { b1: 'failed', c1: 'notRun', b2: 'passed', c2: 'passed' }, JSON.stringify(result.units));
    const first = result.steps[0];
    assert.equal(first.status, 'failed');
    assert.match(first.error, /ブラウザが応答しなくなりました/);
    assert.equal(first.screenshot, undefined, '応答しないタブに写しを頼まない');
    assert.ok(events.some((e) => e.type === 'log' && /応答しなくなりました/.test(e.message)), '理由を知らせる');
    // member のブラウザは 2 回開いている（固まった 1 回目を閉じ、b2 で開き直した）
    assert.equal(events.filter((e) => e.type === 'log' && /「member」の保存済みログイン状態でブラウザを開きました/.test(e.message)).length, 2);
    assert.ok(events.some((e) => e.type === 'run:end' && e.status === 'failed'));
  } finally {
    t.server.close();
    fs.rmSync(t.dir, { recursive: true, force: true });
  }
});

test('後始末の手が落ちたら、同じ流れの残りは待たずに未実行にし、別の流れの後始末は続ける（#987）', { timeout: 90_000 }, async () => {
  const t = await setup();
  writeScreen(t.p, {
    id: 's-top',
    title: 'チャット一覧',
    path: '/',
    start: true,
    hands: [
      {
        id: 'h-create',
        kind: 'op',
        title: 'チャットを作り、生成完了まで待つ',
        to: 's-top',
        steps: [
          { action: 'fill', role: 'textbox', name: 'メッセージ', value: '{{chat}}', describe: '「{{chat}}」と入れる' },
          { action: 'click', role: 'button', name: '送信', exact: true, describe: '送信する' },
          { action: 'expectHidden', role: 'button', name: '停止', timeoutMs: 10000, describe: '生成が終わる' },
        ],
        makes: { chat: 'echo-test-{{token}}-chat' },
        // 手の後始末（節の後始末とは別の流れ）。節の後始末が落ちても、こちらは走って片づける
        cleanup: [{ action: 'click', role: 'button', name: '{{chat}} を削除', describe: '作った {{chat}} を消す' }],
      },
    ],
  });
  writeTestGraph(t.p, {
    id: 'cleanup-chain',
    title: '後始末の流れ',
    purpose: '崩れた画面で後始末の手が 1 つずつ待って落ち、落ちた理由が並ぶのを防ぐ',
    features: ['チャットの作成'],
    nodes: [
      {
        id: 'b1',
        use: 'h-create',
        as: 'member',
        // 1 手目が落ちる流れ（選ぶ → 削除 → 消えたことの確認）。2 手目・3 手目は 1 手目の続きなので走らせない
        cleanup: [
          { action: 'click', role: 'checkbox', name: '無い行を選ぶ', describe: '無い行を選ぶ' },
          { action: 'click', role: 'button', name: '選んだものを削除', describe: '選んだものを削除する' },
          { action: 'expectHidden', text: '無い行', describe: '一覧から消えている' },
        ],
      },
      // 本編も落ちる（後始末は本編の成否に関わらず走る）
      { id: 'c1', after: ['b1'], check: { confirms: 'チャットの作成', causedBy: 'b1', steps: [{ action: 'expectVisible', text: '出ない文字', describe: '出ない文字が出る' }] } },
    ],
  });
  try {
    const { code, result } = await run(t, 'cc1', 'cleanup-chain');
    assert.equal(code, 1);
    const finals = result.steps.filter((s) => s.phase === 'finally').map((s) => `${s.describe}:${s.status}`);
    assert.deepEqual(finals, [
      '無い行を選ぶ:failed',
      '選んだものを削除する:skipped',
      '一覧から消えている:skipped',
      `作った ${result.values.chat} を消す:passed`,
    ]);
    // 落ちた理由は本編の 1 つと後始末の流れの 1 つだけ。未実行の手は待っていない
    assert.deepEqual(result.steps.filter((s) => s.status === 'failed').map((s) => s.describe), ['出ない文字が出る', '無い行を選ぶ']);
    for (const s of result.steps.filter((x) => x.status === 'skipped')) assert.equal(s.tEndMs - s.tStartMs, 0);
    // 別の流れの後始末は走ったので、作ったチャットは残っていない
    assert.deepEqual(t.state.chats.map((c) => c.name), ['既存のチャット']);
    assert.equal(result.finallyFailed, true, '後始末が 1 つでも落ちたら残す');
  } finally {
    t.server.close();
    fs.rmSync(t.dir, { recursive: true, force: true });
  }
});

// ---- タスクの節（#1002）: 親の AI の代わりに、決めた手を返す偽の親で走らせる ----

/** 読み取りの行から ref を探す（例: textbox "メッセージ" → e12） */
function refOf(aria, role, name) {
  const line = aria.split('\n').find((l) => l.includes(`${role} "${name}"`) && l.includes('[ref='));
  return line ? /\[ref=([^\]]+)\]/.exec(line)[1] : undefined;
}

function runTask(t, runId, testId, agent, extraArgs = ['--task-agent']) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, '--workspace', t.dir, '--test', testId, '--run', runId, '--storages', t.storages, '--token', 'ab12', ...extraArgs], { stdio: ['pipe', 'pipe', 'pipe'] });
    const events = [];
    const turns = [];
    let buf = '';
    child.stdout.on('data', (c) => {
      buf += c.toString();
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const e = JSON.parse(line);
        events.push(e);
        if (e.type === 'task:turn') {
          turns.push(e.turn);
          const reply = agent(e.turn, turns.length - 1);
          child.stdin.write(JSON.stringify({ type: 'task:reply', id: e.id, reply }) + '\n');
        }
      }
    });
    child.on('close', (code) => {
      const file = path.join(t.dir, 'runs', runId, testId, 'result.json');
      if (!fs.existsSync(file)) {
        reject(new Error(`結果がありません（終了 ${code}）: ${events.filter((e) => e.type === 'log').map((e) => e.message).join(' / ')}`));
        return;
      }
      resolve({ code, events, turns, result: JSON.parse(fs.readFileSync(file, 'utf8')) });
    });
  });
}

const SUMMARY = { impression: '入れる所はすぐ分かった。', stuck: [], ai: { calls: 3, input: 3000, output: 300, model: 'fake' }, key: 'fake|v1' };

/** チャットを作る偽の AI: 入れる → 送る → 終える。end には審判の判断（ok）を返す */
function makeChatAgent(verdictOk = true) {
  return (turn) => {
    if (turn.kind === 'end') return { summary: { ...SUMMARY, ...(turn.claim ? { verdict: { ok: verdictOk, reason: verdictOk ? '一覧に出ている' : '一覧に出ていない' } } : {}) } };
    const box = refOf(turn.view.aria, 'textbox', 'メッセージ');
    if (turn.kind === 'start') return { move: { kind: 'act', why: 'まず名前を入れる', step: { action: 'fill', ref: box, value: 'echo-test-ab12-task', describe: '名前を入れる' } } };
    if (turn.last?.describe === '名前を入れる') return { move: { kind: 'act', why: '送る', step: { action: 'click', ref: refOf(turn.view.aria, 'button', '送信'), describe: '送信を押す' } } };
    return { move: { kind: 'finish', claim: '一覧にチャットが出た' } };
  };
}

function writeTaskTest(t, task = {}) {
  writeTestGraph(t.p, {
    id: 'task',
    title: 'B がチャットを作れる',
    purpose: 'はじめての人がチャットを 1 つ作れる',
    features: ['チャットの作成'],
    nodes: [
      {
        id: 't1',
        as: 'member',
        task: { goal: 'チャットを 1 つ作り、一覧に出ている', persona: 'はじめて使う人', start: '/', confirms: 'チャットの作成', ...task },
        cleanup: [{ action: 'click', role: 'button', name: 'echo-test-ab12-task を削除', describe: '作ったものを消す' }],
      },
    ],
  });
}

test('タスクの節: AI の手を普通の手として記録し、できたら結果に手数・感想が入り、2 回目は前の回と比べる', { timeout: 120_000 }, async () => {
  const t = await setup();
  try {
    writeTaskTest(t);
    const { result, turns } = await runTask(t, 'r-task-1', 'task', makeChatAgent());
    assert.equal(result.status, 'passed', JSON.stringify(result.units));
    const u = result.units[0];
    assert.equal(u.kind, 'task');
    assert.equal(u.task.result, 'done');
    assert.equal(u.task.actions, 2);
    assert.equal(u.task.impression, '入れる所はすぐ分かった。');
    assert.ok(u.task.key);
    assert.deepEqual(u.task.compared, { runs: [], slower: false, newStuck: [], past: { done: 0, total: 0 } });
    // 最初の goto はランナーの手、入れる・押すは AI の手（なぜ を持つ）。後始末も走って作ったものは残らない
    const ai = result.steps.filter((s) => s.by === 'ai');
    assert.deepEqual(ai.map((s) => [s.action, s.why, s.status]), [['fill', 'まず名前を入れる', 'passed'], ['click', '送る', 'passed']]);
    assert.ok(ai.every((s) => s.sourceNode === 't1' && s.screenshot));
    assert.deepEqual(t.state.chats.map((c) => c.name), ['既存のチャット']);
    // 親には 目的・役柄・画面 を渡し、最後に終わり方を渡す
    assert.equal(turns[0].kind, 'start');
    assert.equal(turns[0].task.persona, 'はじめて使う人');
    // 作るものの名前の頭は実行ごとの符号つき（後始末が echo-test-{{token}} で指す）
    assert.equal(turns[0].task.namePrefix, 'echo-test-ab12');
    assert.ok(turns[0].view.aria.includes('メッセージ'));
    assert.equal(turns.at(-1).kind, 'end');
    assert.equal(turns.at(-1).hands.length, 2);
    const second = await runTask(t, 'r-task-2', 'task', makeChatAgent());
    assert.deepEqual(second.result.units[0].task.compared.past, { done: 1, total: 1 });
    assert.equal(second.result.units[0].task.compared.runs[0].runId, 'r-task-1');
  } finally {
    t.server.close();
    fs.rmSync(t.dir, { recursive: true, force: true });
  }
});

test('タスクの節: 審判が認めなければできなかった、URL で飛ぶ手は断って手数に数えない、同じ所を 3 回でとめる', { timeout: 120_000 }, async () => {
  const t = await setup();
  try {
    writeTaskTest(t);
    const rejected = await runTask(t, 'r-task-r', 'task', makeChatAgent(false));
    assert.equal(rejected.result.units[0].task.result, 'not-done');
    assert.equal(rejected.result.units[0].task.reason, 'verifier-rejected');
    assert.equal(rejected.result.status, 'failed');
    // 同じリンクに乗せ続ける（画面は変わらない）。最初は goto を頼んで断られる
    const loop = (turn, i) => {
      if (turn.kind === 'end') return { summary: SUMMARY };
      if (i === 0) return { move: { kind: 'act', why: '直接開く', step: { action: 'goto', path: '/?all=1', describe: '直接開く' } } };
      return { move: { kind: 'act', why: '探す', step: { action: 'hover', ref: refOf(turn.view.aria, 'link', '全てのチャット'), describe: 'リンクに乗せる' } } };
    };
    const { result, turns } = await runTask(t, 'r-task-s', 'task', loop);
    assert.equal(turns[1].last.ok, false);
    assert.match(turns[1].last.error, /URL/);
    assert.equal(result.units[0].task.reason, 'stuck');
    assert.equal(result.units[0].task.actions, 3);
  } finally {
    t.server.close();
    fs.rmSync(t.dir, { recursive: true, force: true });
  }
});

test('タスクの節: AI はブラウザの戻る・再読み込みを使える（記録には back / reload で残る）', { timeout: 120_000 }, async () => {
  const t = await setup();
  try {
    writeTaskTest(t);
    const agent = (turn, i) => {
      if (turn.kind === 'end') return { summary: { ...SUMMARY, ...(turn.claim ? { verdict: { ok: true, reason: '戻れた' } } : {}) } };
      if (i === 0) return { move: { kind: 'act', why: '全部見る', step: { action: 'click', ref: refOf(turn.view.aria, 'link', '全てのチャット'), describe: '全てのチャットを開く' } } };
      if (i === 1) return { move: { kind: 'act', why: '元の画面に戻りたい', step: { action: 'back' } } };
      if (i === 2) return { move: { kind: 'act', why: '最新にしたい', step: { action: 'reload', describe: '読み込み直す' } } };
      return { move: { kind: 'finish', claim: '最初の画面に戻れた' } };
    };
    const { result, turns } = await runTask(t, 'r-task-nav', 'task', agent);
    const ai = result.steps.filter((s) => s.by === 'ai');
    assert.deepEqual(ai.map((s) => [s.action, s.status]), [['click', 'passed'], ['back', 'passed'], ['reload', 'passed']]);
    assert.ok(turns[1].view.url.includes('all=1'));
    assert.ok(!turns[2].view.url.includes('all=1'), turns[2].view.url);
    assert.equal(turns[2].last.describe, '戻る');
    assert.equal(result.units[0].task.result, 'done');
  } finally {
    t.server.close();
    fs.rmSync(t.dir, { recursive: true, force: true });
  }
});

test('タスクの節: AI が押して落ちたファイルの名前・種類・大きさ・中身の頭を審判に渡し、ファイルは実行の downloads に残る', { timeout: 120_000 }, async () => {
  const t = await setup();
  try {
    writeTaskTest(t, { goal: 'チャットの一覧を CSV で手元に落とす' });
    // 2 回落とす（同じ名前は重ならずに 2 つ残る）
    const agent = (turn, i) => {
      if (turn.kind === 'end') return { summary: { ...SUMMARY, verdict: { ok: true, reason: '落ちた' } } };
      if (i < 2) return { move: { kind: 'act', why: '落とす', step: { action: 'click', ref: refOf(turn.view.aria, 'link', 'CSV で落とす'), describe: 'CSV で落とす' } } };
      return { move: { kind: 'finish', claim: 'CSV を落とした' } };
    };
    const { result, turns } = await runTask(t, 'r-task-dl', 'task', agent);
    const end = turns.at(-1);
    assert.equal(end.kind, 'end');
    assert.equal(end.downloads.length, 2);
    assert.equal(end.downloads[0].name, 'chats.csv');
    assert.ok(end.downloads[0].kind);
    assert.ok(end.downloads[0].bytes > 0);
    assert.match(end.downloads[0].text, /既存のチャット/);
    for (const f of ['chats.csv', 'chats (2).csv']) assert.ok(fs.existsSync(path.join(t.dir, 'runs', 'r-task-dl', 'task', 'downloads', f)), f);
    assert.equal(result.units[0].task.result, 'done');
  } finally {
    t.server.close();
    fs.rmSync(t.dir, { recursive: true, force: true });
  }
});

test('タスクの節: AI に頼む口が無ければ判断できなかった、ログイン画面では AI の手を起こさない', { timeout: 120_000 }, async () => {
  const t = await setup();
  try {
    writeTaskTest(t);
    const none = await runTask(t, 'r-task-n', 'task', () => ({}), []);
    assert.equal(none.result.units[0].task.result, 'not-judged');
    assert.equal(none.result.units[0].task.reason, 'no-ai');
    assert.deepEqual(none.result.steps.filter((s) => s.by === 'ai'), []);
    // B のログインが無い: ログイン画面で止まり、AI には頼まない
    fs.writeFileSync(t.storages, JSON.stringify({ admin: storage(t.dir, 'alice') }));
    const wall = await runTask(t, 'r-task-w', 'task', () => {
      throw new Error('ログイン画面では頼まない');
    }, ['--task-agent', '--ask-login']);
    assert.equal(wall.result.units[0].task.reason, 'login-wall');
    // 普通の手と同じく、再ログインの入口に知らせる
    assert.ok(wall.events.some((e) => e.type === 'login:wall' && e.account === 'member'));
    assert.equal(wall.turns.filter((x) => x.kind !== 'end').length, 0);
  } finally {
    t.server.close();
    fs.rmSync(t.dir, { recursive: true, force: true });
  }
});

test('タスクの節: 目的の {{値}} は実行時の値にして渡し、計画が付けた開始状態へ戻す手は先に流す', { timeout: 120_000 }, async () => {
  const t = await setup();
  try {
    // チャットを作る手は状態 chats を変える。戻し方は「全てのチャットを開いてから戻る」
    writeScreen(t.p, {
      id: 's-top',
      title: 'チャット一覧',
      path: '/',
      start: true,
      hands: [
        {
          id: 'h-create',
          kind: 'op',
          title: 'チャットを作る',
          to: 's-top',
          changes: ['chats'],
          steps: [
            { action: 'fill', role: 'textbox', name: 'メッセージ', value: 'echo-test-{{token}}-op', describe: '名前を入れる' },
            { action: 'click', role: 'button', name: '送信', exact: true, describe: '送信する' },
          ],
          cleanup: [{ action: 'click', role: 'button', name: 'echo-test-{{token}}-op を削除', describe: '消す' }],
        },
      ],
    });
    fs.writeFileSync(path.join(t.dir, 'model', 'resets.yaml'), '- state: chats\n  to: s-top\n  steps:\n    - { action: goto, path: "/", describe: 一覧へ戻す }\n');
    writeTestGraph(t.p, {
      id: 'task-reset',
      title: 'タスクの後に操作',
      purpose: 'タスクの前に開始状態へ戻す',
      features: ['チャットの作成'],
      nodes: [
        { id: 't1', as: 'member', task: { goal: '「echo-test-{{token}}-task」というチャットを作る', persona: 'はじめての人', start: '/', confirms: 'チャットの作成' } },
        { id: 'b1', after: ['t1'], use: 'h-create', as: 'member' },
      ],
    });
    const { result, turns } = await runTask(t, 'r-task-reset', 'task-reset', (turn) => (turn.kind === 'end' ? { summary: { ...SUMMARY, verdict: { ok: true, reason: 'x' } } } : { move: { kind: 'finish', claim: '作った' } }));
    assert.equal(turns[0].task.goal, '「echo-test-ab12-task」というチャットを作る');
    const first = result.steps[0];
    assert.equal(first.sourceNode, 't1');
    assert.equal(first.handId, 'reset:chats');
    assert.equal(first.describe, '一覧へ戻す');
    // 戻す手はブラウザごとに 1 回だけ（後ろの操作の節では流し直さない）
    assert.equal(result.steps.filter((s) => s.handId === 'reset:chats').length, 1);
  } finally {
    t.server.close();
    fs.rmSync(t.dir, { recursive: true, force: true });
  }
});

test('タスクの節: --skip-tasks ならその節とそれに頼る節は回していないにして、残りが通ればテストは通る', { timeout: 120_000 }, async () => {
  const t = await setup();
  try {
    writeTestGraph(t.p, {
      id: 'task-skip',
      title: 'タスクを飛ばす',
      purpose: 'アプリの無い CI で回す',
      features: ['チャットの作成'],
      nodes: [
        { id: 't1', as: 'member', task: { goal: 'チャットを作る', persona: 'はじめての人', start: '/' } },
        { id: 'c1', after: ['t1'], as: 'member', check: { confirms: 'チャットの作成', waiver: '飛ばす試し', steps: [{ action: 'goto', path: '/', describe: '開く' }, { action: 'expectVisible', text: '既存のチャット', describe: '一覧が出る' }] } },
        { id: 'a1', as: 'admin', check: { confirms: 'チャットの作成', waiver: '関係の無い節', steps: [{ action: 'goto', path: '/', describe: '開く' }, { action: 'expectVisible', text: '既存のチャット', describe: '一覧が出る' }] } },
      ],
    });
    const { result, turns, code } = await runTask(t, 'r-task-skip', 'task-skip', () => assert.fail('飛ばすので頼まない'), ['--skip-tasks']);
    assert.deepEqual(result.units.map((u) => `${u.key}:${u.status}`), ['t1:notRun', 'c1:notRun', 'a1:passed']);
    assert.match(result.units[0].error, /--skip-tasks/);
    assert.equal(result.status, 'passed');
    assert.equal(code, 0);
    assert.equal(turns.length, 0);
  } finally {
    t.server.close();
    fs.rmSync(t.dir, { recursive: true, force: true });
  }
});

test('アカウント id が __proto__ でも異常終了せず、そのアカウントの節が走る（#1089）', { timeout: 90_000 }, async () => {
  const { server } = chatService();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-graph-proto-'));
  try {
    const p = new Project(dir);
    p.writeConfig({ name: 'chat', baseUrl: `http://127.0.0.1:${server.address().port}`, stepTimeoutMs: 3000, headed: false, accounts: [{ id: '__proto__', label: 'x' }] });
    const home = p.createNode({ title: 'トップを開く', test: false, steps: [{ action: 'goto', path: '/', describe: 'トップを開く' }] });
    writeTestGraph(p, {
      id: 'proto',
      title: '名前が特殊なアカウント',
      purpose: '走る',
      features: ['トップ'],
      nodes: [
        { id: 'a1', use: home.id, as: '__proto__' },
        { id: 'c1', after: ['a1'], check: { confirms: 'トップ', causedBy: 'a1', steps: [{ action: 'expectVisible', text: 'のチャット', describe: '見える' }] } },
      ],
    });
    const storages = path.join(dir, 'storages.json');
    fs.writeFileSync(storages, `{"__proto__": ${JSON.stringify(storage(dir, 'alice'))}}`);
    const { result } = await run({ dir, storages }, 'r1', 'proto');
    assert.deepEqual(result.units.map((u) => `${u.key}:${u.status}`), ['a1:passed', 'c1:passed'], JSON.stringify(result.units));
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('request の手: 準備で API からデータを作り、その画面で確かめ、後片付けで API から消す', { timeout: 90_000 }, async () => {
  const t = await setup();
  process.env.GNOSIS_ECHO_SECRET_api_key = 'api-key-1';
  process.env.GNOSIS_ECHO_ORIGINS_api_key = new URL(`http://127.0.0.1:${t.server.address().port}`).origin;
  const home = t.p.createNode({ title: 'トップを開く', test: false, steps: [{ action: 'goto', path: '/', describe: 'トップを開く' }] });
  const make = t.p.createNode({
    title: 'API でチャットを作る',
    test: false,
    steps: [
      {
        action: 'request',
        method: 'POST',
        url: '/api/chats',
        headers: { authorization: { valueFrom: 'api_key', prefix: 'Bearer ' }, 'content-type': 'application/json' },
        body: '{"name":"echo-test-{{token}}-api"}',
        take: { name: 'made', json: 'chat.name' },
        describe: 'API でチャットを作る',
      },
    ],
  });
  writeTestGraph(t.p, {
    id: 'api',
    title: 'API で作ったチャットが画面に出る',
    purpose: '準備で API を叩いて作ったデータを画面で確かめ、後片付けで API から消す',
    features: ['チャットの作成'],
    nodes: [
      {
        id: 'p1',
        use: make.id,
        as: 'member',
        cleanup: [{ action: 'request', method: 'DELETE', url: '/api/chats/{{made}}', headers: { authorization: { valueFrom: 'api_key', prefix: 'Bearer ' } }, describe: 'API でチャットを消す' }],
      },
      { id: 'b1', after: ['p1'], use: home.id, as: 'member' },
      { id: 'c1', after: ['b1'], check: { confirms: 'チャットの作成', causedBy: 'p1', steps: [{ action: 'expectVisible', text: '{{made}}', describe: '{{made}} が出る' }] } },
    ],
  });
  try {
    const { code, result } = await run(t, 'api1', 'api');
    assert.equal(code, 0, JSON.stringify(result.steps.filter((s) => s.status === 'failed')));
    assert.equal(result.values.made, 'echo-test-ab12-api');
    assert.deepEqual(result.steps.filter((s) => s.phase === 'finally').map((s) => s.status), ['passed']);
    assert.deepEqual(t.state.chats.map((c) => c.name), ['既存のチャット']);
    // 成功した request の証跡: method・クエリ無しの URL・状態コード（ヘッダ・本文・応答は残さない）
    assert.deepEqual(result.steps.find((x) => x.action === 'request' && !x.phase).request, { method: 'POST', url: `http://127.0.0.1:${t.server.address().port}/api/chats`, status: 201 });
    // 秘密の値は証跡のどこにも残らない
    assert.ok(!JSON.stringify(result).includes('api-key-1'));
  } finally {
    t.server.close();
  }
});
