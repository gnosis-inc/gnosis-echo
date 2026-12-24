// タスクの節の AI（#1002）。1 手ごとの答えをランナーの形に直し、量の上限・感想・審判を返す
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TASK_VERDICT_SYSTEM_EN, TaskAgents, judgeTask, parseMove, taskPrompt, verdictSent } from '../dist/index.js';

/** 組み込みの文（アプリは上書きを重ねた文を渡す） */
const prompt = (id) => taskPrompt(id);

const view = { url: 'http://x/', title: 'x', aria: '- button "申請" [ref=e3]', shot: 'AAAA', tabs: [{ url: 'http://x/', title: 'x', current: true }] };
const start = (tokens = 1_000_000) => ({ kind: 'start', session: 's1', unit: 't1', task: { goal: '申請する', persona: '入って 2 週目', namePrefix: 'echo-test-ab12', limits: { minutes: 10, actions: 50, tokens } }, view });

/** answers を順に返す偽の AI。呼ばれるたびに使った量を onUsage に渡す */
function agents(answers, seen = [], usage = { input: 100, output: 10 }) {
  let i = 0;
  return new TaskAgents((onUsage) => {
    const ai = {
      model: 'm1',
      structured: async (req) => {
        seen.push(req);
        onUsage(usage);
        const a = answers[i++];
        if (a === 'cut') throw Object.assign(new Error('AI の出力が上限で途中で切れました'), { name: 'AiOutputLimitError' });
        return a === 'refuse' ? { refused: true } : { refused: false, text: JSON.stringify(a) };
      },
    };
    return { ai };
  });
}

test('役柄・目的・これまでの手・いまの画面を資料として渡し、1 手をランナーの形で返す', async () => {
  const seen = [];
  const a = agents([{ kind: 'act', why: '申請の入口に見えた', arg: '{"action":"click","ref":"e3","describe":"「申請」を押す"}', feeling: '' }], seen);
  const r = await a.turn(start(), prompt);
  assert.deepEqual(r.move, { kind: 'act', why: '申請の入口に見えた', step: { action: 'click', ref: 'e3', describe: '「申請」を押す' } });
  const sent = JSON.parse(seen[0].text);
  // 役柄・目的は節の間ずっと同じ頭に置く（キャッシュさせる。#1178）。実行ごとの符号は頭に入れない
  const head = JSON.parse(seen[0].head);
  assert.equal(head.you, '入って 2 週目');
  assert.equal(head.goal, '申請する');
  assert.equal(head.namePrefix, undefined);
  assert.equal(sent.namePrefix, 'echo-test-ab12');
  assert.equal(sent.now.screen, view.aria);
  assert.equal(seen[0].attachments?.[0].kind, 'image');
});

test('長い画面でも、開いたメニューの項目は AI に渡る（裏の隠れた画面で上限を使い切らない。#1096）', async () => {
  const seen = [];
  const back = Array.from({ length: 600 }, (_, i) => `    - generic [box=0,${i},256,40]: 裏の画面の行 ${i}`).join('\n');
  const aria = `- generic:\n  - generic [aria-hidden]:\n${back}\n  - menu "アカウント" [active] [ref=e90]:\n    - menuitem "管理の画面を開く" [ref=e92]`;
  const a = agents([{ kind: 'wait', why: '待つ', arg: '1', feeling: '' }], seen);
  await a.turn({ ...start(), view: { ...view, aria } }, prompt);
  const screen = JSON.parse(seen[0].text).now.screen;
  assert.ok(screen.length < aria.length);
  assert.match(screen, /menuitem "管理の画面を開く" \[ref=e92\]/);
});

test('ランナーが秘密の値を伏せたら、これまでの手の行を伏せた文に差し替えて送る', async () => {
  const seen = [];
  const a = agents(
    [
      { kind: 'act', why: 'hunter22 で入る', arg: '{"action":"fill","ref":"e3","value":"hunter22","describe":"合言葉に hunter22 を入れる"}', feeling: 'hunter22 は覚えにくい' },
      { kind: 'wait', why: '待つ', arg: '1', feeling: '' },
    ],
    seen,
  );
  await a.turn(start(), prompt);
  await a.turn({ kind: 'next', session: 's1', unit: 't1', view, last: { ok: true, describe: '合言葉に [redacted] を入れる', why: '[redacted] で入る' } }, prompt);
  const sofar = JSON.parse(seen[1].text).sofar;
  assert.ok(!sofar.join('\n').includes('hunter22'), sofar.join('\n'));
  assert.equal(sofar[0], '1. 合言葉に [redacted] を入れる（[redacted] で入る）');
  // 感想の材料（その手の感じたこと）からも外す
  await a.turn({ kind: 'end', session: 's1', unit: 't1', reason: 'gave-up', note: 'x', path: [], hands: [] }, prompt);
  assert.ok(!seen[2].text.includes('hunter22'), seen[2].text);
});

test('AI の量が上限を超えたら、次の手は聞かずに止める', async () => {
  const a = agents([{ kind: 'wait', why: '待つ', arg: '3', feeling: '' }, { kind: 'wait', why: '待つ', arg: '3', feeling: '' }], [], { input: 600, output: 1 });
  assert.equal((await a.turn(start(1000), prompt)).move?.kind, 'wait');
  assert.equal((await a.turn({ kind: 'next', session: 's1', unit: 't1', view, last: { ok: true, describe: '待った' } }, prompt)).move?.kind, 'wait');
  const stop = await a.turn({ kind: 'next', session: 's1', unit: 't1', view }, prompt);
  assert.deepEqual(stop.move && { kind: stop.move.kind, reason: stop.move.reason }, { kind: 'stop', reason: 'limit-tokens' });
});

test('終わり: 感想と詰まった所を返し、終えたと言ったときだけ流れを知らない審判に聞く。鍵はモデルと指示文から', async () => {
  const seen = [];
  const a = agents(
    [
      { kind: 'finish', why: '出た', arg: '一覧に承認待ちが出た', feeling: '申請ボタンが小さくて迷った' },
      { impression: '入力は分かりやすかった。', stuck: [{ hand: 0, kind: 'not-found', note: 'ボタンが小さい' }, { hand: 9, kind: 'other', note: '無い手' }] },
      { ok: true, reason: '承認待ちが出ている' },
    ],
    seen,
  );
  await a.turn(start(), prompt);
  const end = await a.turn({ kind: 'end', session: 's1', unit: 't1', claim: '一覧に承認待ちが出た', view, path: ['/'], hands: [{ n: 0, describe: '押す', why: 'x', ok: true, screen: '/' }] }, prompt);
  const s = end.summary;
  assert.equal(s.impression, '入力は分かりやすかった。');
  assert.deepEqual(s.stuck, [{ hand: 0, kind: 'not-found', note: 'ボタンが小さい', screen: '/' }]);
  assert.deepEqual(s.verdict, { ok: true, reason: '承認待ちが出ている' });
  assert.deepEqual(s.ai, { calls: 3, input: 300, output: 30, model: 'm1' });
  assert.match(s.key, /^m1\|[0-9a-f]{12}$/);
  // 審判には流れ（感じたこと・これまでの手）を渡さない
  const judge = JSON.parse(seen[2].text);
  assert.deepEqual(Object.keys(judge).sort(), ['goal', 'last', 'path']);
  // 感想には感じたことを渡す
  assert.deepEqual(JSON.parse(seen[1].text).feelings, ['1: 申請ボタンが小さくて迷った']);
});

test('終わり: 節の間に落ちたファイルがあれば、名前・種類・大きさ・中身の頭を審判に渡す', async () => {
  const seen = [];
  const a = agents([{ kind: 'finish', why: '落ちた', arg: 'CSV を落とした', feeling: '' }, { impression: 'すぐ見つかった。', stuck: [] }, { ok: true, reason: 'CSV に一覧がある' }], seen);
  await a.turn(start(), prompt);
  const end = await a.turn({ kind: 'end', session: 's1', unit: 't1', claim: 'CSV を落とした', view, path: ['/'], hands: [], downloads: [{ name: 'list.csv', kind: 'csv', bytes: 20, text: 'name\n申請 1' }, { name: 'x.bin', bytes: 3, error: '読めません' }] }, prompt);
  assert.deepEqual(end.summary?.verdict, { ok: true, reason: 'CSV に一覧がある' });
  assert.deepEqual(JSON.parse(seen[2].text).downloads, [{ name: 'list.csv', kind: 'csv', bytes: 20, text: 'name\n申請 1' }, { name: 'x.bin', kind: '', bytes: 3, error: '読めません' }]);
});

test('答えが出力の上限で切れたら、短く答えるよう頼み直して 1 回だけ聞き直し、道を続ける（#1135）', async () => {
  const seen = [];
  const w = { kind: 'wait', why: '待つ', arg: '1', feeling: '' };
  const a = agents(['cut', w, w, 'cut', { impression: '短く書いた。', stuck: [] }], seen);
  assert.equal((await a.turn(start(), prompt)).move?.kind, 'wait');
  // 頼み直しは同じ資料のまま、システムプロンプトに短くする頼みを足し、上限を広げる
  assert.equal(seen[1].text, seen[0].text);
  assert.ok(seen[1].system.startsWith(seen[0].system) && seen[1].system.length > seen[0].system.length);
  assert.match(seen[1].system, /途中で切れました/);
  assert.equal(seen[1].maxTokens, seen[0].maxTokens * 2);
  // 次の手は元の指示文・上限に戻る（切れたのはその回だけ）
  await a.turn({ kind: 'next', session: 's1', unit: 't1', view, last: { ok: true, describe: '待った' } }, prompt);
  assert.equal(seen[2].system, seen[0].system);
  // 感想も同じく 1 回だけ聞き直す
  const end = await a.turn({ kind: 'end', session: 's1', unit: 't1', reason: 'gave-up', note: 'x', path: [], hands: [] }, prompt);
  assert.equal(end.summary?.impression, '短く書いた。');
});

test('聞き直しても切れたら、今までどおり理由つきで止める（成功に見せない）', async () => {
  const r = await agents(['cut', 'cut']).turn(start(), prompt);
  assert.equal(r.reason, 'no-ai');
  assert.match(r.error, /上限で途中で切れました/);
});

test('切れた回で AI の量の上限に届いたら、聞き直さずに量の上限で止める', async () => {
  const seen = [];
  // 1 回で入力 600。上限 1000 なので 1 手目は聞ける。2 手目が切れた時点で 1200 になり、聞き直さない
  const a = agents([{ kind: 'wait', why: '待つ', arg: '1', feeling: '' }, 'cut', { kind: 'wait', why: '待つ', arg: '1', feeling: '' }], seen, { input: 600, output: 1 });
  await a.turn(start(1000), prompt);
  const r = await a.turn({ kind: 'next', session: 's1', unit: 't1', view, last: { ok: true, describe: '待った' } }, prompt);
  assert.deepEqual(r.move && { kind: r.move.kind, reason: r.move.reason }, { kind: 'stop', reason: 'limit-tokens' });
  assert.equal(seen.length, 2);
});

test('切れたのでない失敗（通信など）は聞き直さない', async () => {
  const seen = [];
  let calls = 0;
  const a = new TaskAgents(() => ({ ai: { model: 'm1', structured: async (req) => (seen.push(req), calls++, Promise.reject(new Error('つながらない'))) } }));
  assert.equal((await a.turn(start(), prompt)).reason, 'no-ai');
  assert.equal(calls, 1);
});

test('AI につながらない・流れが無い・答えの形が違うときは、理由つきで返す（成功に見せない）', async () => {
  const none = new TaskAgents(() => ({ ai: null, reason: '接続が無い' }));
  assert.deepEqual(await none.turn(start(), prompt), { error: '接続が無い', reason: 'no-ai' });
  const a = agents([{ kind: 'act', why: 'x', arg: 'こわれた', feeling: '' }]);
  assert.equal((await a.turn(start(), prompt)).reason, 'no-ai');
  assert.equal((await agents([]).turn({ kind: 'next', session: 'nope', unit: 't1', view }, prompt)).reason, 'no-ai');
  assert.equal((await agents(['refuse']).turn(start(), prompt)).reason, 'no-ai');
});

test('parseMove: 種類ごとの arg を読み、describe が無ければ理由で埋める', () => {
  assert.deepEqual(parseMove(JSON.stringify({ kind: 'zoom', why: '小さい', arg: '{"x":1,"y":2,"w":3,"h":4}', feeling: '' })), { move: { kind: 'zoom', box: { x: 1, y: 2, w: 3, h: 4 } }, line: '拡大して見た（小さい）', feeling: '' });
  const act = parseMove(JSON.stringify({ kind: 'act', why: '押す', arg: '{"action":"click","ref":"e1"}', feeling: '' }));
  assert.ok('move' in act && act.move.kind === 'act' && act.move.step.describe === '押す');
  assert.ok('move' in parseMove(JSON.stringify({ kind: 'give_up', why: '無理', arg: '', feeling: '' })));
  assert.ok('error' in parseMove('{"kind":"fly"}'));
});

test('システムプロンプトは呼ぶ側が渡した文を、利用者と審判で使い分ける', async () => {
  const seen = [];
  const a = agents([{ kind: 'finish', why: '出た', arg: '出た', feeling: '' }, { impression: 'x', stuck: [] }, { ok: true, reason: 'y' }], seen);
  const asked = [];
  const mine = (id, model) => (asked.push(`${id}@${model}`), `SYS:${id}`);
  await a.turn(start(), mine);
  await a.turn({ kind: 'end', session: 's1', unit: 't1', claim: '出た', view, path: ['/'], hands: [] }, mine);
  assert.deepEqual(seen.map((r) => r.system), ['SYS:task', 'SYS:task', 'SYS:task-verdict']);
  assert.ok(asked.every((x) => x.endsWith('@m1')));
  assert.match(taskPrompt('task'), /利用者/);
});

test('審判（judgeTask）は答えの形が違う・拒まれたら undefined、送る文は verdictSent と同じ（精度の測定も同じ道を通る #1208）', async () => {
  const sent = verdictSent({ goal: '申請する', done: '承認待ちが出る', path: ['/'], view });
  assert.deepEqual(Object.keys(JSON.parse(sent.text)), ['goal', 'done', 'path', 'last']);
  assert.equal(sent.shot, 'AAAA');
  const seen = [];
  const ai = (text) => ({ model: 'm', structured: async (req) => (seen.push(req), text === null ? { refused: true } : { refused: false, text }) });
  assert.deepEqual(await judgeTask(ai(JSON.stringify({ ok: true, reason: ' 音は画面からは見えない ' })), 'SYS', sent), { ok: true, reason: '音は画面からは見えない' });
  assert.equal(seen[0].system, 'SYS');
  assert.equal(seen[0].text, sent.text);
  assert.equal(seen[0].attachments[0].data, 'AAAA');
  assert.equal(await judgeTask(ai(JSON.stringify({ ok: 'yes', reason: 'x' })), 'SYS', sent), undefined);
  assert.equal(await judgeTask(ai(null), 'SYS', sent), undefined);
});

test('審判の指示文は「壊れている証拠が無ければ ok」で、目的と違う画面は false のまま（日英とも、#1208）', () => {
  const ja = taskPrompt('task-verdict');
  assert.match(ja, /壊れている証拠が見えるときだけ/);
  assert.match(ja, /終わりの画面が目的と明らかに違う/);
  assert.match(ja, /画面からは見えない/);
  assert.doesNotMatch(ja, /分からないなら ok は false/);
  assert.match(TASK_VERDICT_SYSTEM_EN, /only when you see evidence that something is broken/);
  assert.match(TASK_VERDICT_SYSTEM_EN, /the last screen is clearly not what the goal is about/);
  assert.match(TASK_VERDICT_SYSTEM_EN, /not visible on the screen/);
  assert.doesNotMatch(TASK_VERDICT_SYSTEM_EN, /you cannot tell, ok is false/);
});
