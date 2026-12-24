// クラッシュの受け口: 許可リストに合うものだけを Issue にし、同じ不具合は 1 つにまとめ、数に上限がある
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCrashIntake } from '../src/crash.mjs';

const common = { appVersion: '0.1.0', platform: 'darwin', arch: 'arm64', surface: 'desktop' };
const report = (extra = {}) => ({ kind: 'main-exception', errorName: 'TypeError', frames: ['out/main/index.js:10:5', '<external>'], common, ...extra });

function make() {
  const issues = [];
  const comments = [];
  let t = 0;
  const github = {
    find: async (marker) => {
      const i = issues.find((x) => x.body.includes(marker));
      return i ? { number: i.number, open: !i.closed } : null;
    },
    create: async (issue) => (issues.push({ ...issue, number: issues.length + 1 }), issues.length),
    comment: async (n, body) => void comments.push({ n, body }),
  };
  const intake = createCrashIntake({ github, now: () => t });
  const post = (reports, ip = '198.51.100.1') => intake({ method: 'POST', ip, body: JSON.stringify({ reports }) });
  return { issues, comments, post, advance: (ms) => (t += ms) };
}

test('許可リストに合う要約だけを Issue にする（ランダムな ID・メッセージは載せない）', async () => {
  const { issues, post } = make();
  assert.equal(
    await post([
      report(),
      report({ message: 'https://example.com を開けない' }),
      report({ frames: ['at /Users/me/secret/a.js:1:1'] }),
      report({ kind: 'anything' }),
      report({ common: { ...common, installId: '2b1f3c9e-6a0d-4d4b-9a51-6c0f5b1f2e10' } }),
    ]),
    204,
  );
  assert.equal(
    await post([
      report({ errorName: 'Error: https://example.com' }),
      report({ errorName: 'CheckoutCouponError' }),
      report({ frames: ['checkoutCoupon <external>'] }),
      report({ common: { ...common, appVersion: '0.0.1' } }),
    ]),
    204,
  );
  assert.equal(issues.length, 1);
  assert.deepEqual(issues[0].labels, ['crash']);
  assert.match(issues[0].title, /main-exception TypeError \(out\/main\/index\.js:10:5\)/);
  assert.ok(!JSON.stringify(issues).includes('example.com'));
  assert.ok(!issues[0].body.includes('message'));
});

test('閉じた Issue と同じ不具合は、開き直さず再発としてコメントする（動いている間に閉じても）', async () => {
  const { issues, comments, post, advance } = make();
  await post([report()]);
  issues[0].closed = true;
  advance(86_400_000);
  await post([report({ common: { ...common, appVersion: '0.2.0' } })]);
  assert.equal(issues.length, 1);
  assert.match(comments[0].body, /閉じた後にまた起きました:\n- 0\.2\.0/);
});

test('同じ指紋は版・行番号が違っても 1 つの Issue に、コメントは 1 日 1 回', async () => {
  const { issues, comments, post, advance } = make();
  const fingerprint = '0123456789abcdef';
  await post([report({ fingerprint })]);
  await post([report({ fingerprint, frames: ['out/main/index.js:99:1'], common: { ...common, appVersion: '0.1.1' } })]);
  await post([report({ fingerprint })]);
  assert.equal(issues.length, 1);
  assert.equal(comments.length, 0);
  advance(86_400_000);
  await post([report({ fingerprint, common: { ...common, appVersion: '0.1.1' } })]);
  await post([report({ fingerprint })]);
  assert.equal(comments.length, 1);
  assert.match(comments[0].body, /0\.1\.1 \/ darwin arm64/);
  await post([report({ fingerprint: 'fedcba9876543210' })]);
  assert.equal(issues.length, 2);
});

test('同じ不具合が同時に届いても Issue は 1 つ', async () => {
  const { issues, post } = make();
  await Promise.all([post([report()]), post([report()]), post([report()])]);
  assert.equal(issues.length, 1);
});

test('コメントに失敗したら、送り直しでもう一度書く', async () => {
  let fail = true;
  const comments = [];
  const intake = createCrashIntake({
    github: {
      find: async () => ({ number: 7, open: true }),
      create: async () => 1,
      comment: async (n, body) => {
        if (fail) throw new Error('down');
        comments.push(body);
      },
    },
  });
  const send = () => intake({ method: 'POST', ip: 'x', body: JSON.stringify({ reports: [report()] }) });
  assert.equal(await send(), 503);
  fail = false;
  assert.equal(await send(), 204);
  assert.equal(comments.length, 1);
});

test('作る Issue の数と同じ IP からの回数に上限がある', async () => {
  const { issues, post, advance } = make();
  for (let i = 0; i < 15; i++) {
    await post([report({ exitCode: i })], `203.0.113.${i}`);
    advance(60_000);
  }
  assert.equal(issues.length, 10);
  advance(3_600_000);
  for (let i = 0; i < 20; i++) assert.equal(await post([], '203.0.113.1'), 204);
  assert.equal(await post([], '203.0.113.1'), 429);
});

test('GitHub に届かなければ 503（アプリが次の起動で送り直す）', async () => {
  const intake = createCrashIntake({
    github: { find: async () => null, create: async () => { throw new Error('down'); }, comment: async () => {} },
  });
  assert.equal(await intake({ method: 'POST', ip: 'x', body: JSON.stringify({ reports: [report()] }) }), 503);
  assert.equal(await intake({ method: 'GET', ip: 'x', body: '' }), 405);
  assert.equal(await intake({ method: 'POST', ip: 'x', body: '{' }), 400);
});


test('全IPと検索・作成・コメントで同じ呼出し枠を使い、同時受信も分の上限を超えない', async () => {
  let time = 0;
  const calls = [];
  const intake = createCrashIntake({
    now: () => time,
    github: {
      find: async (marker) => { calls.push('find'); return { number: 1, open: true }; },
      create: async () => { calls.push('create'); return 1; },
      comment: async () => { calls.push('comment'); },
    },
  });
  const post = (n) => intake({method:'POST',ip:'sender-'+n,body:JSON.stringify({reports:[report({exitCode:n})]})});
  const statuses = await Promise.all(Array.from({length:20},(_,i)=>post(i)));
  assert.equal(calls.length,10);
  assert.ok(statuses.includes(429));
  assert.ok(calls.includes('find'));
  time = 60_000;
  assert.equal(await post(100),204);
  assert.deepEqual(calls.slice(-2),['find','comment']);
  // 新規Issueでも検索と作成が同じ予算を使う。
  const created=[];
  const fresh=createCrashIntake({github:{find:async()=>{created.push('find');return null;},create:async()=>{created.push('create');return 1;},comment:async()=>{}},now:()=>0});
  for(let i=0;i<6;i++) await fresh({method:'POST',ip:'fresh-'+i,body:JSON.stringify({reports:[report({exitCode:i})]})});
  assert.equal(created.length,10);
  assert.equal(created.filter(c=>c==='create').length,5);
});

test('検索失敗も全体の毎時上限に含め、分を変えたりIPを替えても回復せず、翌時に回復する', async () => {
  let time = 0;
  let searches = 0;
  const intake = createCrashIntake({now:()=>time,github:{
    find:async()=>{searches++;throw Error('search unavailable');},create:async()=>1,comment:async()=>{},
  }});
  const post = (i) => intake({method:'POST',ip:'sender-'+i,body:JSON.stringify({reports:[report()]})});
  for(let minute=0;minute<10;minute++) {
    time=minute*60_000;
    for(let n=0;n<10;n++) assert.equal(await post(minute*10+n),503);
    assert.equal(await post('extra-'+minute),429);
  }
  assert.equal(searches,100);
  time=10*60_000;
  assert.equal(await post('hour-exhausted'),429);
  assert.equal(searches,100);
  time=3_600_000;
  assert.equal(await post('next-hour'),503);
  assert.equal(searches,101);
});


test('途中まで成功した複数報告の再送でIssueを重複させず、作成件数の枠切れも429にする', async () => {
  const {post,issues,advance}=make();
  const reports=Array.from({length:5},(_,i)=>report({exitCode:i}));
  assert.equal(await post(reports),204);
  assert.equal(await post([report({exitCode:5})]),429);
  advance(60_000);
  assert.equal(await post([...reports.slice(1),report({exitCode:5})]),204);
  assert.equal(issues.length,6);
  for(let i=6;i<10;i++){advance(60_000);assert.equal(await post([report({exitCode:i})]),204);}
  advance(60_000);
  assert.equal(await post([report({exitCode:10})]),429);
  assert.equal(issues.length,10);
});

test('検索の待機中に時刻をまたいだ作成は新しい時間帯の枠を使う', async () => {
  let time=0, created=0, release, entered;
  const waiting=new Promise(r=>entered=r);
  const intake=createCrashIntake({now:()=>time,github:{
    find:async()=>{if(created===10){entered();return new Promise(r=>release=r);}return null;},
    create:async()=>++created,comment:async()=>{},
  }});
  const post=n=>intake({method:'POST',ip:'sender-'+n,body:JSON.stringify({reports:[report({exitCode:n})]})});
  for(let i=0;i<10;i++){time=i*60_000;assert.equal(await post(i),204);}
  time=59*60_000;
  const pending=post(10);await waiting;
  time=3_600_000;release(null);
  assert.equal(await pending,204);
  assert.equal(created,11);
});

test('コメントの毎時上限でも未処理を429で返し、次の時間帯に再送できる', async () => {
  let time=0, comments=0;
  const intake=createCrashIntake({now:()=>time,github:{find:async()=>({number:1,open:true}),create:async()=>1,comment:async()=>{comments++;}}});
  const post=n=>intake({method:'POST',ip:'sender-'+n,body:JSON.stringify({reports:[report({exitCode:n})]})});
  for(let i=0;i<30;i++){time=Math.floor(i/5)*60_000;assert.equal(await post(i),204);}
  time=6*60_000;
  assert.equal(await post(30),429);
  assert.equal(comments,30);
  time=3_600_000;
  assert.equal(await post(30),204);
  assert.equal(comments,31);
});
