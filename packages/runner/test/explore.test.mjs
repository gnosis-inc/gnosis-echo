// 試し走りモード（AI が操作するブラウザ）の確認。ランナーを --explore で本当に起動し、頼み（explore:op）を送る。
// 先に `npm run build -w @gnosis-echo/runner` で dist を作っておく。headless の chromium を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const entry = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'index.js');

const PAGE = `<!doctype html><html><body>
<nav><a href="/next">次へ</a><button aria-label="設定" onclick="document.getElementById('out').textContent='設定を開いた'"><svg width="10" height="10"></svg></button></nav>
<main><h1>一覧</h1>
<button onclick="document.getElementById('out').textContent='削除した'">削除</button>
<button>削除する</button>
<input placeholder="検索">
<ul><li>項目A <button onclick="document.getElementById('out').textContent='A を編集'">編集</button></li>
<li>項目B <button onclick="document.getElementById('out').textContent='B を編集'">編集</button></li></ul>
<p id="out">まだ</p></main></body></html>`;

async function withExplore(fn, html = PAGE) {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(req.url === '/next' ? '<!doctype html><html><body><h1>次の画面</h1></body></html>' : html);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-explore-'));
  fs.writeFileSync(path.join(dir, 'project.yaml'), `name: t\nbaseUrl: http://127.0.0.1:${server.address().port}\nstepTimeoutMs: 3000\n`);
  const child = spawn(process.execPath, [entry, '--workspace', dir, '--explore'], { stdio: ['pipe', 'pipe', 'pipe'] });
  // 終わりは起動直後から見ておく（ブラウザが無いなどで即死したとき、後から close を待つと永遠に待つ）
  const closed = new Promise((r) => child.on('close', r));
  let stderr = '';
  child.stderr.on('data', (c) => (stderr += c.toString()));
  const events = [];
  const waiters = [];
  let buf = '';
  child.stdout.on('data', (c) => {
    buf += c.toString();
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const ev = JSON.parse(line);
      events.push(ev);
      for (const w of [...waiters]) if (w.match(ev)) waiters.splice(waiters.indexOf(w), 1), w.resolve(ev);
    }
  });
  const next = (match, ms = 20_000) =>
    new Promise((resolve, reject) => {
      const hit = events.find(match);
      if (hit) return resolve(hit);
      const t = setTimeout(() => reject(new Error('待ちきれませんでした')), ms);
      waiters.push({ match, resolve: (e) => (clearTimeout(t), resolve(e)) });
      // ランナーが先に終わったら待たずに落とす（理由は最後の log イベントか stderr に出ている）
      closed.then(() => {
        clearTimeout(t);
        const log = events.filter((e) => e.type === 'log').at(-1)?.message ?? stderr.trim();
        reject(new Error(`ランナーが終わりました: ${log}`));
      });
    });
  let n = 0;
  const op = async (o) => {
    const id = `r${++n}`;
    child.stdin.write(JSON.stringify({ type: 'explore:op', id, op: o }) + '\n');
    return (await next((e) => e.type === 'explore:reply' && e.id === id)).reply;
  };
  const send = (cmd) => child.stdin.write(JSON.stringify(cmd) + '\n');
  try {
    await next((e) => e.type === 'snapshot');
    await fn({ op, send, next, events });
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      send({ type: 'explore:end' });
      const t = setTimeout(() => child.kill(), 5000);
      await closed;
      clearTimeout(t);
    }
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const refOf = (aria, re) => {
  const line = aria.split('\n').find((l) => re.test(l));
  return line && /\[ref=(e\d+)\]/.exec(line)?.[1];
};

test('look は ref つきの読み取りと写しを返し、ref で押した手は完全一致の role+名前に直して積む', async () => {
  await withExplore(async ({ op }) => {
    const look = await op({ op: 'look', shot: true });
    assert.equal(look.ok, true);
    assert.match(look.view.aria, /button "削除" \[ref=e\d+\]/);
    assert.ok(look.view.shot && look.view.shot.length > 1000);
    const ref = refOf(look.view.aria, /button "削除" /);
    const res = await op({ op: 'act', steps: [{ action: 'click', describe: '削除を押す', ref }, { action: 'expectText', describe: '消えた', selector: '#out', contains: '削除した' }] });
    assert.equal(res.act.ok, true, res.act.error);
    // 「削除」は「削除する」にも部分一致するので、完全一致で積む。ref は残さない
    assert.deepEqual(res.act.steps[0], { action: 'click', describe: '削除を押す', role: 'button', name: '削除', exact: true });
  });
});

test('名前の無い要素は aria-label、同じ名前が並ぶ要素は位置の selector に直す', async () => {
  await withExplore(async ({ op }) => {
    const { view } = await op({ op: 'look', shot: false });
    const gear = refOf(view.aria, /button "設定"/);
    const edits = view.aria.split('\n').filter((l) => /button "編集"/.test(l)).map((l) => /\[ref=(e\d+)\]/.exec(l)[1]);
    assert.equal(edits.length, 2);
    const res = await op({
      op: 'act',
      steps: [
        { action: 'click', describe: 'B を編集', ref: edits[1] },
        { action: 'expectText', describe: 'B', selector: '#out', contains: 'B を編集' },
        { action: 'click', describe: '設定', ref: gear },
      ],
    });
    assert.equal(res.act.ok, true, res.act.error);
    assert.match(res.act.steps[0].selector, /li:nth-of-type\(2\) > button/);
    // 「設定」はアクセシブルネームで 1 つに決まる
    assert.deepEqual({ role: res.act.steps[2].role, name: res.act.steps[2].name }, { role: 'button', name: '設定' });
  });
});

test('2 つ以上に当たる手・人の手・形の違う手・古い ref は走らせずに理由を返す', async () => {
  await withExplore(async ({ op }) => {
    const many = await op({ op: 'act', steps: [{ action: 'click', describe: '編集', role: 'button', name: '編集' }] });
    assert.equal(many.act.ok, false);
    assert.match(many.act.error, /2 個に当たります/);
    const human = await op({ op: 'act', steps: [{ action: 'awaitUser', describe: '人', message: 'して' }] });
    assert.match(human.act.error, /ask_human/);
    const bad = await op({ op: 'act', steps: [{ action: 'fill', describe: '入れる', selector: 'input' }] });
    assert.match(bad.act.error, /value か valueFrom/);
    const stale = await op({ op: 'act', steps: [{ action: 'click', describe: '古い', ref: 'e999' }] });
    assert.match(stale.act.error, /いまの画面にありません/);
    // 通った手のあとに止まったら、通った手だけを返す
    const half = await op({ op: 'act', steps: [{ action: 'expectVisible', describe: '見出し', role: 'heading', name: '一覧' }, { action: 'click', describe: '無い', role: 'button', name: '存在しない' }] });
    assert.equal(half.act.ok, false);
    assert.equal(half.act.index, 1);
    assert.equal(half.act.steps.length, 1);
  });
});

test('zoom は拡大した写しを返し、record 中の人の操作はステップとして流れる', async () => {
  await withExplore(async ({ op, send, next }) => {
    const z = await op({ op: 'zoom', box: { x: 0, y: 0, w: 120, h: 40 } });
    assert.ok(z.image && z.image.length > 500);
    assert.equal((await op({ op: 'live', on: true })).ok, true);
    await next((e) => e.type === 'explore:frame');
    assert.equal((await op({ op: 'record', on: true })).ok, true);
    const { view } = await op({ op: 'look', shot: false });
    const box = /button "削除" \[ref=e\d+\][^\n]*\[box=(\d+),(\d+),(\d+),(\d+)\]/.exec(view.aria);
    const [x, y, w, h] = box.slice(1).map(Number);
    const at = { x: (x + w / 2) / view.viewport.width, y: (y + h / 2) / view.viewport.height };
    send({ type: 'explore:input', input: { kind: 'mouse', event: 'down', ...at, button: 'left', clickCount: 1 } });
    send({ type: 'explore:input', input: { kind: 'mouse', event: 'up', ...at, button: 'left', clickCount: 1 } });
    const ev = await next((e) => e.type === 'record:step');
    assert.equal(ev.step.action, 'click');
    assert.equal(ev.step.name, '削除');
  });
});

/** 並び替え（HTML5 の DnD）。listitem は中身を名前にできない role なので、ref は表示文字の指定に直るはず */
const SORT_PAGE = `<!doctype html><html><body><h1>並び</h1><ul id="list">
<li draggable="true">りんご</li><li draggable="true">みかん</li><li draggable="true">ぶどう</li></ul>
<p id="order">りんご,みかん,ぶどう</p><script>
let dragging=null;const list=document.getElementById('list');
list.addEventListener('dragstart',e=>{dragging=e.target;});
list.addEventListener('dragover',e=>{e.preventDefault();const li=e.target.closest('li');if(!li||li===dragging)return;const r=li.getBoundingClientRect();list.insertBefore(dragging,e.clientY>r.top+r.height/2?li.nextSibling:li);
 document.getElementById('order').textContent=[...list.querySelectorAll('li')].map(l=>l.textContent).join(',');});
</script></body></html>`;

test('drag は掴む要素も落とす先（to.ref）も長持ちする指定に直して走らせる', async () => {
  await withExplore(async ({ op }) => {
    const { view } = await op({ op: 'look', shot: false });
    const apple = refOf(view.aria, /listitem.*りんご/);
    const grape = refOf(view.aria, /listitem.*ぶどう/);
    assert.ok(apple && grape, view.aria);
    const res = await op({
      op: 'act',
      steps: [
        { action: 'drag', describe: 'りんごをぶどうへ', ref: apple, to: { ref: grape }, edge: 'bottom' },
        { action: 'expectText', describe: '並びが変わった', selector: '#order', contains: 'みかん,ぶどう,りんご' },
      ],
    });
    assert.equal(res.act.ok, true, res.act.error);
    assert.deepEqual(res.act.steps[0], { action: 'drag', describe: 'りんごをぶどうへ', text: 'りんご', exact: true, to: { text: 'ぶどう', exact: true }, edge: 'bottom' });
    // 落とす先の古い ref は理由つきで止まる
    const stale = await op({ op: 'act', steps: [{ action: 'drag', describe: 'x', ref: apple, to: { ref: 'e999' } }] });
    assert.equal(stale.act.ok, false);
    assert.match(stale.act.error, /落とす先.*いまの画面にありません/);
  }, SORT_PAGE);
});

test('act: やめる依頼（explore:cancel）で、待っている手を見切って済んだ手を添えて返る', { timeout: 60_000 }, async () => {
  await withExplore(async ({ op, send }) => {
    const t0 = Date.now();
    const pending = op({
      op: 'act',
      steps: [
        { action: 'click', role: 'button', name: '削除', exact: true, describe: '削除を押す' },
        // 出てこない回答を長い上限で待つ（AI の分析の待ちの真似）
        { action: 'expectVisible', text: '回答', describe: '回答を待つ', timeoutMs: 120_000 },
      ],
    });
    await new Promise((r) => setTimeout(r, 1500));
    send({ type: 'explore:cancel' });
    const r = await pending;
    assert.ok(Date.now() - t0 < 20_000, `${Date.now() - t0}ms`);
    assert.equal(r.act.ok, false);
    assert.equal(r.act.index, 1);
    assert.match(r.act.error, /止め/);
    // 済んだ手（削除を押した）は返る（下書きに残せる）
    assert.deepEqual(r.act.steps.map((s) => s.describe), ['削除を押す']);
    // やめた後も次の頼みは受け付ける
    const again = await op({ op: 'act', steps: [{ action: 'expectText', text: '削除した', contains: '削除した', describe: '押した結果が出ている' }] });
    assert.equal(again.act.ok, true);
  });
});
