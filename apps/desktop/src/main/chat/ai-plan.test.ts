// `npm test -w @gnosis-echo/desktop`（Node の型ストリップで .ts をそのまま実行する）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHAT_SYSTEM_PROMPT, PROMPTS } from '@gnosis-echo/ai';
import { MAX_PLANNED_TESTS, PLAN_PARAMS, buildChatText, parsePlan } from './ai-plan.ts';

test('parsePlan: 項目を取り出す。題・依頼の無い項目は捨て、設計の無い項目は目的を題で埋める', () => {
  const r = parsePlan({
    tests: [
      { no: '#3', title: '管理画面が開ける', request: '歯車から…' },
      {
        no: '#8',
        title: '分析設定',
        request: 'ON/OFF',
        exclusive: true,
        purpose: 'OFF にすると画面から消える',
        features: ['分析設定の保存', 'チャットの設定'],
        accounts: ['admin'],
        tags: ['Nightly', 'bad tag', 'nightly', 'settings'],
        outline: '1. [admin] OFF にする',
      },
      { no: '', title: '', request: 'x' },
    ],
    skipped: [{ no: '#41', title: '負荷試験', reason: '' }],
    branch: ' echo/chat-filter-tests ',
  });
  assert.deepEqual(r.tests, [
    { no: '#3', title: '管理画面が開ける', request: '歯車から…', exclusive: false, purpose: '管理画面が開ける', features: [], accounts: [], tags: [], outline: '' },
    {
      no: '#8',
      title: '分析設定',
      request: 'ON/OFF',
      exclusive: true,
      purpose: 'OFF にすると画面から消える',
      features: ['分析設定の保存', 'チャットの設定'],
      accounts: ['admin'],
      // タグは core の形に整える（小文字・重複なし・合わないものは落とす）
      tags: ['nightly', 'settings'],
      outline: '1. [admin] OFF にする',
    },
  ]);
  assert.deepEqual(r.skipped, [{ no: '#41', title: '負荷試験', reason: '理由なし' }]);
  assert.equal(r.branch, 'echo/chat-filter-tests');
  assert.deepEqual(parsePlan(null), { tests: [], skipped: [], branch: '' });
});

test('parsePlan: 上限を超えた分は保留に回す', () => {
  const tests = Array.from({ length: MAX_PLANNED_TESTS + 2 }, (_, i) => ({ no: `#${i}`, title: `t${i}`, request: `r${i}` }));
  const r = parsePlan({ tests, skipped: [], branch: '' });
  assert.equal(r.tests.length, MAX_PLANNED_TESTS);
  assert.equal(r.skipped.length, 2);
  assert.match(r.skipped[0].reason, /件まで/);
});

test('buildChatText: 会話・いまの計画（利用者の操作込み）・地図が入る。画面は前もって入れない', () => {
  const text = buildChatText({
    name: 'svc',
    baseUrl: 'https://example.test',
    startDescription: 'トップページから',
    account: { label: '既定' },
    attachments: [],
    existingTags: ['nightly', 'smoke'],
    siteMap: '## S1「トップ」 /\n要素: button（名前なし）selector=header > button（開く）',
    transcript: [
      { role: 'user', text: 'この表の項目をテストにしたい', attachmentNames: ['検証.xlsx'] },
      { role: 'ai', text: '表を読みました。管理者ですか？' },
      { role: 'user', text: '管理者です' },
    ],
    currentPlan: {
      tests: [{ no: '#3', title: 'a', selected: false }],
      skipped: [{ no: '#13', title: 'b', reason: '権限', selected: true }],
    },
  });
  assert.match(text, /利用者: この表の項目をテストにしたい（添付: 「検証.xlsx」）/);
  assert.match(text, /あなた: 表を読みました。管理者ですか？/);
  assert.match(text, /#3 a（利用者が外した）/);
  assert.match(text, /#13 b — 権限（利用者が「作る」に戻した）/);
  assert.match(text, /# 対象サービスの遷移図の索引（探検で分かった画面/);
  assert.match(text, /selector=header > button（開く）/);
  assert.match(text, /# 今あるタグ（テストの tags の候補。新しいタグを作ってもよい）\n- nightly\n- smoke/);
  assert.doesNotMatch(text, /ariaSnapshot/);
});

test('CHAT_SYSTEM_PROMPT: 道具の使い分け（画面・ログイン・git は要るときだけ）と計画の決まりが入る', () => {
  assert.match(CHAT_SYSTEM_PROMPT, /git の操作など）では、画面を読まない・ログインを頼まない/);
  assert.match(CHAT_SYSTEM_PROMPT, /ログイン画面だったら、login で/);
  assert.match(CHAT_SYSTEM_PROMPT, /既定のブランチ（main など）に直接コミット・push しない/);
  assert.match(CHAT_SYSTEM_PROMPT, /迷ったら保留にせず/);
  assert.doesNotMatch(CHAT_SYSTEM_PROMPT, /questionText/);
});

test('CHAT_SYSTEM_PROMPT: 聞く前に調べ、進め方は決めて前提を残し、聞くのは害が大きいことだけ', () => {
  const prompt = CHAT_SYSTEM_PROMPT;
  const investigate = prompt.indexOf('聞く前に調べる');
  const decide = prompt.indexOf('進め方（項目の分け方');
  const ask = prompt.indexOf('ask_user で聞くのは、調べても決まらず');
  assert.ok(investigate >= 0 && investigate < decide && decide < ask, '調べる → 決める → 聞く の順');
  assert.match(prompt, /前提: 〜」と書く（purpose はカードに出る/);
  assert.match(prompt, /送信・購入など外に届く手を、前提として自分で補わない/);
  assert.match(prompt, /操作の許可は調べて代えられない/);
  assert.match(prompt, /依頼の範囲が広い・ふわっとしているだけなら聞かず/);
  assert.match(prompt, /どう動くのが正しいのか、依頼・資料・画面から読み取れないとき/);
  assert.doesNotMatch(prompt, /分からないことは推測せず ask_user/);
  // 変えないもの: 取り返しのつかない操作の確認・文で質問しない・「分からない」の保留
  assert.match(prompt, /利用者が「はい」と言ってから起こす/);
  assert.match(prompt, /文の返事に混ぜず必ず ask_user/);
  assert.match(prompt, /その点は推測で決めずに保留/);
});

test('組み立ての決まり: 相談の前に確かめるが、人にしかできないこと・外に届く手・期待結果は相談する', () => {
  const build = PROMPTS.find((p) => p.id === 'build')!.text.ja;
  assert.match(build, /相談の前に自分で確かめる/);
  assert.match(build, /試してよいのは、読む・開く・自分が作った echo-test- のもの/);
  assert.match(build, /2 段階認証/);
  assert.match(build, /外に届く・お金がかかる・戻せない手.*依頼文に書いてあっても/);
  assert.match(build, /期待結果・仕様の判断/);
  assert.match(build, /同じことで 2 回駄目/);
  assert.match(build, /聞かなくてよいのは、外に届かず費用もかからない、自分が作った echo-test- のものの変更・削除だけ/);
  assert.doesNotMatch(build, /受信口宛の送信/);
});

test('英語のプロンプトも同じ順番と歯止めを持つ', () => {
  const chat = PROMPTS.find((p) => p.id === 'chat')!.text.en;
  const build = PROMPTS.find((p) => p.id === 'build')!.text.en;
  assert.ok(chat.indexOf('Investigate before asking') < chat.indexOf('Use ask_user only'));
  assert.doesNotMatch(chat, /Do not guess what you do not know/);
  assert.match(build, /Before consulting, check for yourself/);
  assert.match(build, /reaches outside, costs money or cannot be undone.*Even if the request text includes it/);
  assert.match(chat, /Permission for an operation cannot be replaced by investigating/);
  assert.match(build, /expected result or a spec judgement/);
});

test('PLAN_PARAMS: optional フィールドが無い', () => {
  const walk = (schema: Record<string, unknown>): void => {
    if (schema.type === 'object') {
      const props = Object.keys((schema.properties ?? {}) as object);
      assert.deepEqual([...((schema.required ?? []) as string[])].sort(), props.sort());
      for (const p of Object.values(schema.properties as Record<string, Record<string, unknown>>)) walk(p);
    } else if (schema.type === 'array') walk(schema.items as Record<string, unknown>);
  };
  walk(PLAN_PARAMS as unknown as Record<string, unknown>);
});
