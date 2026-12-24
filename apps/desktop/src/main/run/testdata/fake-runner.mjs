// RunController のテスト用の偽ランナー。本物と同じく stdout に JSONL を流し、stdin で命令を受ける。
// --case <id> を読み、FAKE_LOG に開始・終了時刻を書く。human- で始まるケースは await:input で、wait-user- は await:user で人の手を待つ。
import fs from 'node:fs';
const args = process.argv.slice(2);
// テスト（--test）のときは --storages の中身もログに書く。wall- で始まるテストは、初回だけ member のログイン切れで止まる
const isTest = args.includes('--test');
const caseId = args[args.indexOf(isTest ? '--test' : '--case') + 1];
const emit = (e) => process.stdout.write(JSON.stringify(e) + '\n');
const log = (what) => fs.appendFileSync(process.env.FAKE_LOG, `${Date.now()} ${what} ${caseId}\n`);
let buf = '';
const waiters = [];
const tabWaiters = [];
const judgeWaiters = [];
process.stdin.on('data', (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    const cmd = JSON.parse(line);
    if (cmd.type === 'user:input' || cmd.type === 'user:continue') waiters.shift()?.(cmd.value);
    if (cmd.type === 'tab:ready' || cmd.type === 'tab:failed' || cmd.type === 'cdp:in') tabWaiters.shift()?.(cmd);
    if (cmd.type === 'judge:reply' || cmd.type === 'judge:checked') judgeWaiters.shift()?.(cmd);
    if (cmd.type === 'run:cancel') { log(`cancel:${cmd.reason ?? 'manual'}`); process.exit(0); }
  }
});
log('start');
// 接続（project.yaml の net）の中継口を渡されたか（中身は書かない）
if (process.env.GNOSIS_ECHO_NET_PROXY) log(`net:${JSON.parse(process.env.GNOSIS_ECHO_NET_PROXY).server}`);
if (isTest) {
  const storages = JSON.parse(fs.readFileSync(args[args.indexOf('--storages') + 1], 'utf8'));
  log(`storages:${Object.keys(storages).sort().join(',')}`);
  const marker = `${process.env.FAKE_LOG}.walled`;
  if (caseId.startsWith('wall-') && !fs.existsSync(marker)) {
    fs.writeFileSync(marker, '');
    emit({ type: 'login:wall', reason: 'expired', url: 'http://x/login', account: 'member' });
    emit({ type: 'run:end', caseId, status: 'failed', dir: '' });
    process.exit(1);
  }
}
emit({ type: 'run:start', caseId, title: caseId, totalSteps: 2 });
// pair- で始まるケースは、もう 1 件の pair- が始まるまで終わらない（並列に走ったことを、起動の速さに頼らずに確かめる）。
// 1 件ずつしか走らせていなければ 20 秒で諦めて終わり、テストは同時数で落ちる
if (caseId.startsWith('pair-')) {
  const pairs = () => fs.readFileSync(process.env.FAKE_LOG, 'utf8').split('\n').filter((l) => / start pair-/.test(l)).length;
  const until = Date.now() + 20_000;
  while (pairs() < 2 && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
}
// --attach: echo のタブを頼み、CDP を 1 往復して返す（本物は Playwright が connectOverCDP する）
if (args.includes('--attach')) {
  const next = () => new Promise((r) => tabWaiters.push(r));
  emit({ type: 'tab:open', channel: 'member#1', account: 'member', device: 'pc' });
  const answer = await next();
  log(`${answer.type}:${answer.channel}`);
  if (answer.type === 'tab:ready') {
    emit({ type: 'cdp:out', channel: 'member#1', data: JSON.stringify({ id: 1, method: 'Browser.getVersion' }) });
    const reply = await next();
    log(`cdp:${reply.channel}:${JSON.parse(reply.data).id}`);
    emit({ type: 'tab:close', channel: 'member#1' });
  }
}
emit({ type: 'step:start', index: 0, describe: 'one', action: 'click' });
// silent- で始まるケースは、ここで黙ったまま何も返さない（ブラウザごと固まったランナーの真似。中止にも応じない）
if (caseId.startsWith('silent-')) {
  process.stdin.removeAllListeners('data');
  await new Promise(() => {});
}
await new Promise((r) => setTimeout(r, 300));
if (caseId.startsWith('wait-user-')) {
  // 本物は run:cancel で待ちを中止として失敗させ run:end を返す。ここでは上の run:cancel で exit(0)（run:end 無し）→ 親が失敗にする
  emit({ type: 'await:user', index: 1, message: `touch ${caseId}` });
  await new Promise((r) => waiters.push(r));
  emit({ type: 'step:start', index: 1, describe: 'two', action: 'fill' });
}
// slow- で始まるテストは、時間切れの延長を頼む（--judge-progress のときだけ）。答えをログに書き、進んでいれば通る
if (caseId.startsWith('slow-') && args.includes('--judge-progress')) {
  emit({ type: 'judge:progress', id: 'j1', index: 0, describe: 'one', waitedMs: 60000, url: 'http://x/', aria: '- text: 分析中', shot: 'AAAA' });
  const reply = await new Promise((r) => judgeWaiters.push(r));
  log(`judge:${reply.id}:${reply.progressing}:${reply.reason}`);
}
// ai- で始まるテストは、expectAi の判断を頼む（--judge-check のときだけ）。答えをログに書く
if (caseId.startsWith('ai-') && args.includes('--judge-check')) {
  emit({ type: 'judge:check', id: 'k1', index: 0, describe: 'one', points: ['出ている'], text: '結果', past: [], shot: 'AAAA' });
  const reply = await new Promise((r) => judgeWaiters.push(r));
  log(`check:${reply.id}:${reply.points.map((p) => `${p.point}=${p.ok}`).join(',')}`);
}
if (caseId.startsWith('human-')) {
  emit({ type: 'await:input', index: 1, prompt: `code for ${caseId}`, timeoutMs: 10000 });
  const v = await new Promise((r) => waiters.push(r));
  log(`input:${v}`);
  emit({ type: 'step:start', index: 1, describe: 'two', action: 'fill' });
}
log('end');
emit({ type: 'run:end', caseId, status: caseId.startsWith('fail-') ? 'failed' : 'passed', dir: '' });
process.exit(0);
