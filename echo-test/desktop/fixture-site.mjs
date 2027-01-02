// echo-test/desktop の使い捨てのテスト先が試す、CI の中だけで立てる小さなサイト（本物のサービスには当てない）。
// 127.0.0.1:4390（fixture.mjs の project.yaml の baseUrl と同じ）。scripts/ci.mjs が回す間だけ立てる（同じ PC の別の実行が使っていたら空くまで待つ。scripts/serve-own.mjs）
//   /        見出しと「押す」ボタン、各ログインの画面へのリンク
//   /favicon.svg  どの画面も指すページのアイコン（緑の丸。左の欄のタブに出る）
//   /big-icon  アイコンの候補が 2 つあるページ（1 つ目は 404、2 つ目は 40KB を超える画像。左の欄のタブに 2 つ目が出る）
//   /cookie  Cookie（visit）と localStorage があるかを出す。無ければ置く（更新ボタンの「Cookie とキャッシュを消して再読み込み」#1246）
//   /approval.pdf  承認欄にハンコ（画像）のある申請書の PDF（LP の試すページと同じもの。PDF の見た目の確認 #1183）
//   /items/new  「作る」で /items/7 へ移る（作ったものの番号が URL に出る画面）。/items/<番号> はその案件
//   /v1/models  OpenAI 互換 API のモデルの一覧（fixture-small と fixture-large。会話の入力欄でモデルを選ぶテスト）
//   /v1/chat/completions  台本どおりに道具を呼ぶ偽の AI（run_code で CSV を 2 つ作る →
//               browser_act で /upload に上げる → 返事。会話の AI がコードでテストデータを作って上げるテスト #1250）
//               モデルが fixture-limit なら利用上限（429）で断る。頼みに「上限の切り替え」があれば道具を使わずに返事だけ
//               （上限で次の接続へ切り替えるテスト #1499）
//               頼みに「hello のテストを流して」があれば、echo の道具で設定を変えてテストを走らせ、echo_screen で画面の機能を呼ぶ（#1563）
//               「押すボタンを押して」なら、トップの「押す」を押し、しばらく考えてから返事（会話の AI の札のテスト）
//               「別のタブで作業して」なら、browser_tab で裏にタブを開き、そこで「押す」を押す（#1734）
//               頼みに「書き足しの試験」があれば 6 秒かけて返事だけ。考えている途中の書き足しとして「割り込みの一言」が届いたらすぐ受け取ったと返す
//               （AI が考えている間に書き足すテスト）
//   /upload  CSV を選ぶ欄（複数可）。選んだファイルごとに「名前: 行数 行」を出す
//   /settings  「設定」と右に寄った「保存」ボタン（押すと「保存しました」）。変わった画面の例（fixture-review.mjs・tests/change-compare.yaml）
//   /draft  「名前」の欄と、保存していない中身（読み直すと消える）。モデル fixture-tabs は変更の確認の AI で、ここに書きかけたまま
//               /draft/other を別のタブで開き、戻って書きかけが残っているかを見る（tests/change-two-tabs.yaml #1797）
//   /unreadable  白地に白文字の「-」ボタン（人の目に読めない。expectVisible の readable で落ちる）
//   /broken-layout  透明な板に覆われた「次へ」の矢印と、重なった「振込金額」「利用可能額」（初期テストの expectNoOverlap で落ちる #1435）
//   /clean-layout   崩れていない画面。装飾の重なり（aria-hidden）と、意図して覆った無効の矢印（disabled）だけがある（初期テストが通る）
//   /board   Web の開発ボードの例（project.yaml の boards に書いた URL。「タスク」から開く #1535）
//   /login   ユーザー名とパスワード → /mfa で認証コード（6 桁）→ /home（ようこそ）。/logout で外れる
//            認証アプリを使わない人（guest）は、同じパスワードのあと /login/email-code でメールのコード（通るコードは無い。別の人の認証アプリの鍵を使わないことの確かめ #1561）
//            /logout-mfa は外してからコードの画面へ（切れたセッションのコードの画面。少ししてログイン画面へ戻る）
//   /members  メールアドレスだけの画面（パスワード管理ソフト向けの隠しのパスワード欄つき。Clerk と同じ形）→ /members/step2 でパスワード → /home。
//             隠しの欄にもパスワードが入って送られたら、そのまま /home（Clerk がメールアドレスとパスワードを一度に受け取るのと同じ）。
//             /members/logout で外れて /members に戻る（/login に戻すと、そちらのログイン画面で保存したログインが先に動く）
//   /members/password-only  同じ会員のパスワードだけの画面（ユーザー名の欄が無い）。ここでログインすると、ユーザー名の無い保存したログインができる
//             （メールアドレスの画面を拾えなかった前の版の保存と同じ形。tests/auto-login-borrow-user.yaml）
//   /members/expire  ログインを外すだけのページ（ログイン画面へは移らない。保存したログインが切れた状態を作る。tests/build-item-account.yaml）
//   http://localhost:4390/  トップが会員のページのサイト（ログインしていなければ /members へ。組み立てはテスト先のトップから始まるので、
//             始めたところでログインが要るテスト先になる）。会話の AI のモデル fixture-account は、アカウント admin の項目を 1 件計画し、
//             組み立てでは、始まったアカウントと画面を理由に書いて保留にする（tests/build-item-account.yaml。tests/chat-build-account.yaml もこのサイトをテスト先にする）
import { createECDH, createHash, createHmac, createPrivateKey } from 'node:crypto';
import { createServer } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { fileURLToPath } from 'node:url';
import { approvalPdf } from '../../apps/site/src/try-pdf.mjs';

export const FIXTURE_SITE_PORT = 4390;

/**
 * 同じサイトの https の口（番号は http の次 = 4391）。project.yaml の boards は https だけなので、押して開くのを確かめるのに使う（#1535。tests/board-url.yaml）。
 * 鍵は決まった文字列から作る（秘密ではない。127.0.0.1 の試験だけ）。証明書は自己署名なので、試される echo には
 * echo-test/desktop/project.yaml の --ignore-certificate-errors-spki-list で、この鍵の証明書だけを通させる
 */
function fixtureTls() {
  const ec = createECDH('prime256v1');
  ec.setPrivateKey(createHash('sha256').update('gnosis-echo echo-test fixture site').digest());
  const pub = ec.getPublicKey();
  const b64 = (x) => x.toString('base64url');
  const key = createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: b64(ec.getPrivateKey()), x: b64(pub.subarray(1, 33)), y: b64(pub.subarray(33)) } });
  return { key: key.export({ type: 'pkcs8', format: 'pem' }), cert: FIXTURE_CERT };
}
const FIXTURE_CERT = `-----BEGIN CERTIFICATE-----
MIIBgDCCASWgAwIBAgIUGxCO5+QuiL8464jap1mBulxnXKIwCgYIKoZIzj0EAwIw
HDEaMBgGA1UEAwwRZWNoby10ZXN0IGZpeHR1cmUwIBcNMjYxMjIyMDEwNDE2WhgP
MjEyNjExMjgwMTA0MTZaMBwxGjAYBgNVBAMMEWVjaG8tdGVzdCBmaXh0dXJlMFkw
EwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEWyDq4MKvqrVBCDtgPPb9HLp/8COS9lUg
Hjm2AwjEoz6/dGEj7XHlWaNxaYxHTEhNMZPO15G2XJPdYbxTTL8XJ6NDMEEwHQYD
VR0OBBYEFLS5EeV/uE7QY6OLog9Ucb7IvSU0MA8GA1UdEwEB/wQFMAMBAf8wDwYD
VR0RBAgwBocEfwAAATAKBggqhkjOPQQDAgNJADBGAiEAnstjBbzYj1sooBWmQfhJ
D+EhOvi6CfQkn0h255Klx8cCIQDhRJjBtREHOuJuS9IqXVR01FxDU7ecjtXe+2nj
WNhW4Q==
-----END CERTIFICATE-----`;
/** 試験のログイン（本物のサービスの値ではない。echo-test/desktop のテストにも同じ値を書く） */
export const FIXTURE_LOGIN = { username: 'tester', password: 'kiwi-7351-tree', totpSecret: 'JBSWY3DPEHPK3PXP', mailUser: 'guest' };

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Decode(text) {
  let bits = '';
  for (const c of text.replace(/=+$/, '').toUpperCase()) bits += BASE32.indexOf(c).toString(2).padStart(5, '0');
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(Number.parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

/** RFC 6238（30 秒・6 桁・SHA-1）の、その時刻の前後 1 区間のコード */
export function totpCodes(secret, now = Date.now()) {
  const key = base32Decode(secret);
  return [-1, 0, 1].map((d) => {
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000) + d));
    const h = createHmac('sha1', key).update(counter).digest();
    const o = h[h.length - 1] & 0xf;
    const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
    return String(n % 1_000_000).padStart(6, '0');
  });
}

const page = (title, body) => `<!doctype html><meta charset="utf-8"><link rel="icon" href="/favicon.svg"><title>${title}</title><h1>${title}</h1>${body}`;
// 左の欄のタブに出るページのアイコン（緑の丸）
const FAVICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="#1f9d55"/></svg>';

// 試験のアカウント（本物の値ではない）。画面での確かめの AI がログインを試せるように、トップと各ログインの画面に出す
const ACCOUNT_NOTE = `<p>試験のアカウント: ユーザー名（メールアドレス） ${FIXTURE_LOGIN.username}・パスワード ${FIXTURE_LOGIN.password}。認証アプリを使わない人は ${FIXTURE_LOGIN.mailUser}（パスワードは同じ。メールのコードの画面まで）</p>`;
// ログインの画面へのリンク（画面での確かめの AI が、トップから各ログインにたどり着けるように）
const UPLOAD = page(
  'CSV を上げる',
  `<label>CSV を選ぶ<input type="file" multiple accept=".csv"></label><ul id="r"></ul>
<script>document.querySelector('input').addEventListener('change', async (e) => {
  const lines = await Promise.all(Array.from(e.target.files).map(async (f) => f.name + ': ' + (await f.text()).trim().split('\\n').length + ' 行'));
  document.getElementById('r').innerHTML = lines.map((l) => '<li>' + l + '</li>').join('');
});</script>`,
);

/** 偽の AI の台本: 道具の結果の数で次を決める（本物の AI の代わりに、道具がつながっているかだけを見る） */
const FAKE_CODE = [
  "const users = ['id,name'];",
  "for (let i = 1; i <= 1000; i++) users.push(i + ',user' + i);",
  "echo.write('users.csv', users.join('\\n') + '\\n');",
  "const orders = ['order_id,user_id'];",
  "for (let i = 1; i <= 2000; i++) orders.push(i + ',' + (1 + (i % 700)));",
  "echo.write('orders.csv', orders.join('\\n') + '\\n');",
  "console.log('users', users.length - 1, 'orders', orders.length - 1);",
].join('\n');
/** 「押すボタンを押して」の台本で、押した後に考えている間（札が「考えています」のまま残るか）を見せる長さ */
export const FAKE_THINK_MS = 12_000;
/** 変更の確認の AI の台本（モデル fixture-tabs）: 書きかける → 別のタブでほかの画面を見る → 戻って書きかけが残っているかを見る */
function fakeTabsReview(body) {
  const msgs = body.messages ?? [];
  const results = msgs.filter((m) => m.role === 'tool').map((m) => text(m.content));
  const act = (name, args) => ({ role: 'assistant', content: null, tool_calls: [{ id: `tabs_${results.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
  if (body.response_format) {
    // 確認の計画だけに答える（まとめ・見立ては空で返し、echo の側で作れなかった扱いになる）
    const planning = text(msgs[0]?.content).startsWith('Plan an automatic application change review');
    const files = planning ? JSON.parse(text(msgs.at(-1).content)).pr.files.map((f) => f.path) : [];
    return { role: 'assistant', content: JSON.stringify(planning ? { screens: [{ name: '書きかけの画面', screenId: '', sources: files.slice(0, 1), steps: '書きかけたまま別のタブでほかの画面を開く', expected: '書きかけが残る', reason: '試験の例' }], tests: [], skipped: [] } : {}) };
  }
  if (!body.tools?.some((x) => x.function?.name === 'finish')) return { role: 'assistant', content: '試験の返事' };
  const first = /"id":"([^"]+)"[^}]*"first":true/.exec(results[3] ?? '')?.[1] ?? '';
  const steps = [
    () => act('read_screen', {}),
    () => act('act', { action: 'goto', describe: '書きかけの画面を開く', path: '/draft' }),
    () => act('act', { action: 'fill', describe: '名前を書きかける', role: 'textbox', name: '名前', value: '検証用' }),
    () => act('tab', { action: 'open', url: '/draft/other' }),
    () => act('tab', { action: 'use', id: first }),
  ];
  if (steps[results.length]) return steps[results.length]();
  const kept = results[3].includes('ほかの画面の中身') && results.at(-1).includes('未保存: 検証用');
  return act('finish', kept ? { outcome: 'expected', actual: '別のタブを見て戻っても、書きかけが残っていました', quote: '未保存: 検証用' } : { outcome: 'blocked', actual: `失敗（${results.slice(3).join(' / ').slice(0, 1500)}）`, quote: '' });
}
const text = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => x?.text ?? '').join(' ') : '');
/** 偽の AI の答え。wait = 答えるまで待つ時間（考えている間の画面を見せる台本だけ） */
function fakeChat(body, port) {
  const msgs = body.messages ?? [];
  const results = msgs.filter((m) => m.role === 'tool');
  const call = (name, args) => ({ role: 'assistant', content: null, tool_calls: [{ id: `call_${results.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
  const reply = (message, wait = 0) => ({ wait, body: { id: 'fixture', object: 'chat.completion', created: 0, model: body.model, choices: [{ index: 0, message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } } });
  // 会話の AI の札の台本: トップの「押す」を押す → しばらく考える → 返事
  if (msgs.some((m) => m.role === 'user' && text(m.content).includes('押すボタンを押して'))) {
    if (results.length === 0)
      return reply(
        call('browser_act', {
          steps: [
            { action: 'goto', describe: '試験のサイトを開く', path: `http://127.0.0.1:${port}/` },
            { action: 'click', describe: '「押す」を押す', role: 'button', name: '押す' },
          ],
        }),
      );
    return reply({ role: 'assistant', content: '押しました' }, results.length === 1 ? FAKE_THINK_MS : 0);
  }
  // 会話の AI が自分のタブで作業する台本（tests/chat-own-tab.yaml #1734）: 裏に開く → そこで「押す」を押す → 結果を返す
  if (msgs.some((m) => m.role === 'user' && text(m.content).includes('別のタブで作業して'))) {
    if (results.length === 0) return reply(call('browser_tab', { action: 'open', url: '/' }));
    if (results.length === 1) return reply(call('browser_act', { steps: [{ action: 'click', describe: '「押す」を押す', role: 'button', name: '押す' }] }));
    const said = text(results.at(-1).content);
    return reply({ role: 'assistant', content: said.includes('✅ 「押す」を押す') && said.includes('押された') ? '別のタブで押しました' : `失敗（${said}）` });
  }
  let message;
  if (JSON.stringify(msgs).includes('上限の切り替え')) message = { role: 'assistant', content: `${body.model} が答えました` };
  // 会話の AI が echo 自身を動かす（tests/chat-runs-echo.yaml #1563）: 設定を変える → テストを走らせる → 設定を戻す（次のテストに持ち越さない）→ 結果を返す
  else if (JSON.stringify(msgs).includes('hello のテストを流して')) {
    const said = results.map((r) => String(r.content ?? ''));
    if (results.length === 0) message = call('echo', { args: ['app', 'settings', 'set', 'run-concurrency', '2'], describe: '同時に走らせる数を 2 にする' });
    else if (results.length === 1) message = call('echo', { args: ['app', 'run', '--test', 'hello'], describe: 'hello のテストを走らせる' });
    else if (results.length === 2) message = call('echo', { args: ['app', 'settings', 'set', 'run-concurrency', '1'], describe: '同時に走らせる数を 1 に戻す' });
    else if (results.length === 3) message = call('echo_screen', { name: 'windowFolded', args: [], describe: '窓が最小化されているかを見る' });
    else message = { role: 'assistant', content: `設定は${said[0].startsWith('✅') ? '変えました' : `失敗（${said[0]}）`}。hello は${said[1].startsWith('✅') && said[1].includes('hello') ? '成功しました' : `失敗（${said[1]}）`}。設定は${said[2].startsWith('✅') ? '戻しました' : `失敗（${said[2]}）`}。窓は${said[3].startsWith('✅') && said[3].includes('false') ? '出ています' : `失敗（${said[3]}）`}` };
  }
  else if (results.length === 0) message = call('run_code', { code: FAKE_CODE, describe: '顧客と注文の CSV を作る' });
  else if (results.length === 1) {
    const text = String(results[0].content ?? '');
    const refs = ['users.csv', 'orders.csv'].map((n) => new RegExp(`code-runs/[^\\s:]+/${n.replace('.', '\\.')}`).exec(text)?.[0]).filter(Boolean);
    message = call('browser_act', {
      steps: [
        { action: 'goto', describe: 'CSV を上げるページを開く', path: `http://127.0.0.1:${port}/upload` },
        { action: 'upload', describe: '作った CSV を上げる', files: refs, text: 'CSV を選ぶ' },
      ],
    });
  } else message = { role: 'assistant', content: 'CSV を 2 つ作って上げました' };
  return reply(message);
}

const json = (req) => new Promise((resolve) => {
  let raw = '';
  req.on('data', (d) => (raw += d));
  req.on('end', () => resolve(JSON.parse(raw || '{}')));
});

const HOME = page('試験のサイト', `<button onclick="document.getElementById('r').textContent='押された'">押す</button><p id="r"></p><p><a href="/approval.pdf" download="approval.pdf">申請書の PDF</a></p>
<nav><a href="/login">ログイン（ユーザー名とパスワードが同じ画面・認証コードあり）</a> <a href="/members">会員の入口（メールアドレスの画面 → パスワードの画面に分かれたログイン・認証コードなし）</a></nav>${ACCOUNT_NOTE}`);
const COOKIE = (has) =>
  page('Cookie の確かめ', `<p>Cookie: ${has ? 'あり' : 'なし'}</p><p id="ls"></p>
<script>document.getElementById('ls').textContent = '保存データ: ' + (localStorage.getItem('visit') ? 'あり' : 'なし'); localStorage.setItem('visit', '1');</script>`);
const LOGIN = (msg = '') =>
  page('試験のログイン', `<form method="post" action="/login">${msg}
<label>ユーザー名 <input name="username" autocomplete="username"></label>
<label>パスワード <input name="password" type="password" autocomplete="current-password"></label>
<button type="submit">ログイン</button></form>${ACCOUNT_NOTE}`);
const MFA = (msg = '') =>
  page('認証コード', `<form method="post" action="/mfa">${msg}
<label>認証コード <input name="code" inputmode="numeric" autocomplete="one-time-code" required pattern="[0-9]{6}"></label>
<button type="submit">確認</button></form>`);
// 認証アプリを使わない人のコードの画面。3 秒たつと文が替わる（その間に echo が何も入れないことを、テストが待って確かめる）
const EMAIL_CODE = (msg = '') =>
  page('メールの確認コード', `<form method="post" action="/login/email-code">${msg}
<p id="sent">メールを送っています</p>
<label>確認コード <input name="code" inputmode="numeric" autocomplete="one-time-code" required pattern="[0-9]{6}"></label>
<button type="submit">確認</button></form><script>setTimeout(() => (document.getElementById('sent').textContent = 'メールを送りました'), 3000)</script>`);
// URL にログインの語を入れない（ログイン画面とは欄だけで分かる。URL が / のままのログインと同じ）
const MEMBERS = (msg = '') =>
  page('会員の入口', `<form method="post" action="/members">${msg}
<label>メールアドレス <input name="identifier" type="text" autocomplete="email"></label>
<div aria-hidden="true" style="position:absolute;opacity:0;pointer-events:none"><input name="password" type="password" tabindex="-1"></div>
<button type="submit">続ける</button></form>${ACCOUNT_NOTE}`);
const MEMBERS_PASSWORD = (msg = '') =>
  page('パスワード', `<form method="post" action="/members/step2">${msg}
<label>パスワード <input name="password" type="password" autocomplete="current-password"></label>
<button type="submit">ログイン</button></form>${ACCOUNT_NOTE}`);
const MEMBERS_PASSWORD_ONLY = (msg = '') =>
  page('パスワードだけ', `<form method="post" action="/members/password-only">${msg}
<label>パスワード <input name="password" type="password" autocomplete="current-password"></label>
<button type="submit">ログイン</button></form>`);
const WELCOME = page('ようこそ', `<p>${FIXTURE_LOGIN.username} でログインしています</p><a href="/logout">ログアウト</a>`);

const cookies = (req) => Object.fromEntries((req.headers.cookie ?? '').split(/;\s*/).filter(Boolean).map((c) => c.split('=')));
const form = (req) => new Promise((resolve) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => resolve(Object.fromEntries(new URLSearchParams(raw))));
});

export function fixtureSite(port = FIXTURE_SITE_PORT, tls = null) {
  const send = (res, status, body, headers = {}) => res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers }).end(body);
  const go = (res, to, headers = {}) => res.writeHead(303, { location: to, ...headers }).end();
  const answer = async (req, res) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    const c = cookies(req);
    if (path === '/' && /^localhost(:|$)/.test(req.headers.host ?? '')) return c.session === 'ok' ? send(res, 200, WELCOME) : go(res, '/members');
    if (path === '/') return send(res, 200, HOME);
    if (path === '/board') return send(res, 200, '<!doctype html><meta charset="utf-8"><title>社内ボード</title><h1>社内ボードの例</h1>');
    if (path === '/big-icon') return send(res, 200, '<!doctype html><meta charset="utf-8"><title>大きいアイコン</title><link rel="icon" href="/no-icon.png"><link rel="icon" href="/big-icon.svg"><h1>大きいアイコンのサイト</h1>');
    if (path === '/big-icon.svg') return send(res, 200, `${FAVICON}<!--${'x'.repeat(48 * 1024)}-->`, { 'content-type': 'image/svg+xml' });
    if (path === '/favicon.svg') return send(res, 200, FAVICON, { 'content-type': 'image/svg+xml' });
    if (path === '/cookie') return send(res, 200, COOKIE(c.visit === '1'), { 'set-cookie': 'visit=1; Path=/' });
    if (path === '/approval.pdf') return res.writeHead(200, { 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="approval.pdf"' }).end(approvalPdf({ stamp: true }));
    if (path === '/upload') return send(res, 200, UPLOAD);
    if (path === '/v1/chat/completions' && req.method === 'POST') {
      const body = await json(req);
      if (body.model === 'fixture-limit') {
        return res.writeHead(429, { 'content-type': 'application/json', 'retry-after-ms': '0' }).end(JSON.stringify({ error: { message: 'usage limit reached', type: 'rate_limit_error', code: 'rate_limit_exceeded' } }));
      }
      if (body.model === 'fixture-tabs') {
        const response = fakeChat({ model: body.model }, port).body;
        response.choices[0].message = fakeTabsReview(body);
        response.choices[0].finish_reason = response.choices[0].message.tool_calls ? 'tool_calls' : 'stop';
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(response));
      }
      if (body.model === 'fixture-presence') {
        const planning = body.tools?.some((x) => x.function?.name === 'propose_plan');
        if (!planning) {
          // 応答が遅くても停止と断定せず、中断できることを確かめる。
          const timer = setTimeout(() => res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: '状態表示の試験用エラー' } })), 15000);
          res.on('close', () => clearTimeout(timer));
          return;
        }
        // 頼みに「管理者のテスト」があれば、アカウント admin を使う項目にする（tests/chat-build-account.yaml #1674）
        const admin = JSON.stringify(body.messages ?? []).includes('管理者のテスト');
        const title = admin ? '管理者で会員の画面を見る' : '状態表示の試験';
        const response = fakeChat(body, port).body;
        response.choices[0].message = (body.messages ?? []).some((m) => m.role === 'tool')
          ? { role: 'assistant', content: `${title}を始められます` }
          : { role: 'assistant', content: null, tool_calls: [{ id: 'presence', type: 'function', function: { name: 'propose_plan', arguments: JSON.stringify({ tests: [{ no: '', title, request: title, purpose: '状態表示', features: ['状態表示'], accounts: admin ? ['admin'] : [], tags: [], exclusive: false }], skipped: [], branch: '' }) } }] };
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(response));
      }
      const asked = JSON.stringify(body.messages ?? []);
      if (body.model === 'fixture-account') {
        const response = fakeChat(body, port).body;
        const use = (name, args) => ({ role: 'assistant', content: null, tool_calls: [{ id: name, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
        const planning = body.tools?.some((x) => x.function?.name === 'propose_plan');
        const as = asked.includes('いまは「管理者」') ? '管理者' : '別のアカウント';
        const where = asked.includes('ようこそ') ? 'ログインした画面' : 'ログインしていない画面';
        response.choices[0].message = !planning
          ? use('give_up', { reason: `${as}で、${where}から始まりました` })
          : (body.messages ?? []).some((m) => m.role === 'tool')
            ? { role: 'assistant', content: '会員のページの試験を始められます' }
            : use('propose_plan', { tests: [{ no: '', title: '会員のページの試験', request: '会員のページを開く', purpose: '会員のページ', features: ['会員のページ'], accounts: ['admin'], tags: [], exclusive: false }], skipped: [], branch: '' });
        response.choices[0].finish_reason = response.choices[0].message.tool_calls ? 'tool_calls' : 'stop';
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(response));
      }
      // 同時に組み立てる 2 件が、どちらも最初に行き詰まる（tests/chat-consult-after-alone.yaml）。1 件だけで試し直した後も止まれば、文を変えて相談する
      if (body.model === 'fixture-stuck') {
        const response = fakeChat(body, port).body;
        const use = (name, args) => ({ role: 'assistant', content: null, tool_calls: [{ id: `${name}_${(body.messages ?? []).length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
        const planning = body.tools?.some((x) => x.function?.name === 'propose_plan');
        const item = (title) => ({ no: '', title, request: title, purpose: title, features: [title], accounts: [], tags: [], exclusive: false });
        response.choices[0].message = !planning
          ? use('ask_human', asked.includes('まだ利用者には相談していません') ? { title: '1 件だけでも止まりました', question: '1 件だけで試しても進めません。', kind: 'stuck' } : { title: 'すぐに止まりました', question: '進めません。', kind: 'stuck' })
          : (body.messages ?? []).some((m) => m.role === 'tool')
            ? { role: 'assistant', content: '2 件の試験を始められます' }
            : use('propose_plan', { tests: [item('取り込みの試験'), item('上書きの試験')], skipped: [], branch: '' });
        response.choices[0].finish_reason = response.choices[0].message.tool_calls ? 'tool_calls' : 'stop';
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(response));
      }
      // テストがログインを待っている間の質問（tests/run-login-wait-ask.yaml #1725）。待っているテストが材料にあり、画面を動かす道具が無いときだけ答える
      if (asked.includes('求められているアカウントを持っていたか')) {
        const response = fakeChat(body, port).body;
        const waiting = asked.includes('ログインの画面で止まる') && asked.includes('のログインを利用者に頼んで待っている');
        const moves = body.tools?.some((x) => ['browser_act', 'login', 'look_screen'].includes(x.function?.name));
        response.choices[0].message = { role: 'assistant', content: waiting && !moves ? '「ログインの画面で止まる」が待っているログインは、echo には保存がありません' : '待っているログインが分かりません' };
        response.choices[0].finish_reason = 'stop';
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(response));
      }
      if (asked.includes('書き足しの試験')) {
        const response = fakeChat(body, port).body;
        // 考えている途中の書き足しとして届いたときだけ（考え終わった後の普通の発言では答えない）
        const late = asked.includes('割り込みの一言') && asked.includes('考えている途中に書き足した');
        response.choices[0].message = { role: 'assistant', content: late ? '割り込みの一言を受け取りました' : '最初の返事です' };
        response.choices[0].finish_reason = 'stop';
        const timer = setTimeout(() => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(response)), late ? 0 : 6000);
        res.on('close', () => clearTimeout(timer));
        return;
      }
      const r = fakeChat(body, port);
      if (r.wait) await new Promise((done) => setTimeout(done, r.wait));
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(r.body));
    }
    if (path === '/v1/models') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ object: 'list', data: [{ id: 'fixture-small' }, { id: 'fixture-large' }, { id: 'fixture-presence' }] }));
    if (path === '/broken-layout') return send(res, 200, page('崩れた画面', `<div style="position:relative;width:80px;height:40px"><button aria-label="次へ">→</button><div id="cover" style="position:absolute;inset:0"></div></div><div style="position:relative;height:50px"><span>振込金額</span><span style="position:absolute;left:8px;top:2px">利用可能額</span></div>`));
    if (path === '/clean-layout') return send(res, 200, page('崩れていない画面', `<p><button>保存</button> <a href="/">トップへ</a></p><div style="position:relative"><span>金額</span><span aria-hidden="true" style="position:absolute;left:1px;top:1px;color:#ccc">金額</span></div><div style="position:relative;width:80px;height:40px"><button disabled>→</button><div style="position:absolute;inset:0"></div></div>`));
    if (path === '/unreadable') return send(res, 200, page('読めないボタン', `<div style="background:#fff;padding:16px"><button style="border:0;background:none;color:#fff;padding:8px 16px">-</button></div>`));
    // 変わった画面の例（保存ボタンが右。fixture-shots/after.jpg）。押すと「保存しました」
    if (path === '/settings') return send(res, 200, page('設定', `<p>通知のメール</p><button style="margin-left:196px" onclick="document.getElementById('done').textContent='保存しました'">保存</button><p id="done" role="status"></p>`));
    if (path === '/draft/other') return send(res, 200, page('足したタブ', '<p>ほかの画面の中身</p>'));
    if (path === '/draft') return send(res, 200, page('書きかけの画面', `<label>名前<input oninput="document.getElementById('draft').textContent='未保存: '+this.value"></label><p id="draft"></p>`));
    // 別窓で開くプレビュー（#1406）。一覧で押すと別窓が開き、見終えたら閉じて一覧に戻る（テストの closeTab）
    if (path === '/files') return send(res, 200, page('ファイル一覧', `<p>sales.csv</p><button onclick="window.open('/files/preview', '_blank')">プレビュー</button>`));
    if (path === '/files/preview') return send(res, 200, page('sales.csv のプレビュー', '<table><tr><th>店</th><th>売上</th></tr><tr><td>渋谷店</td><td>1200</td></tr></table>'));
    // 別窓が何と名乗ったか。サーバーに届いた UA と、ページから見える UA の両方を出す
    if (path === '/ua') return send(res, 200, page('名乗り', `<button onclick="window.open('/ua/popup', 'ua', 'width=500,height=600')">別窓を開く</button>`));
    if (path === '/ua/popup') {
      const kind = (ua) => (/Electron\//.test(ua) ? 'Electron' : /Chrome\/.* gnosis-echo\//.test(ua) ? 'echo' : 'ほか');
      return send(res, 200, page('別窓の名乗り', `<p>届いた名乗り: ${kind(req.headers['user-agent'] ?? '')}</p><p id="seen"></p><script>document.getElementById('seen').textContent = 'ページの名乗り: ' + (${kind})(navigator.userAgent)</script>`));
    }
    if (path === '/items/new') return send(res, 200, page('案件を作る', `<button onclick="location.href='/items/7'">作る</button>`));
    const item = /^\/items\/(\d+)$/.exec(path);
    if (item) return send(res, 200, page(`案件 ${item[1]}`, '<a href="/">トップへ</a>'));
    if (path === '/login') {
      if (req.method === 'POST') {
        const f = await form(req);
        if (f.username === FIXTURE_LOGIN.username && f.password === FIXTURE_LOGIN.password) return go(res, '/mfa', { 'set-cookie': 'step=password; Path=/; HttpOnly' });
        if (f.username === FIXTURE_LOGIN.mailUser && f.password === FIXTURE_LOGIN.password) return go(res, '/login/email-code');
        return send(res, 200, LOGIN('<p role="alert">ユーザー名かパスワードが違います</p>'));
      }
      return send(res, 200, LOGIN());
    }
    if (path === '/login/email-code') return send(res, 200, EMAIL_CODE(req.method === 'POST' ? '<p role="alert">コードが違います</p>' : ''));
    if (path === '/members') {
      if (req.method === 'POST') {
        const f = await form(req);
        if (f.identifier !== FIXTURE_LOGIN.username) return send(res, 200, MEMBERS('<p role="alert">メールアドレスが違います</p>'));
        if (f.password === FIXTURE_LOGIN.password) return go(res, '/home', { 'set-cookie': 'session=ok; Path=/; HttpOnly' });
        if (f.password) return send(res, 200, MEMBERS('<p role="alert">パスワードが違います</p>'));
        return go(res, '/members/step2', { 'set-cookie': 'member=1; Path=/; HttpOnly' });
      }
      return send(res, 200, MEMBERS());
    }
    if (path === '/members/step2') {
      if (c.member !== '1') return go(res, '/members');
      if (req.method === 'POST') {
        const f = await form(req);
        if (f.password !== FIXTURE_LOGIN.password) return send(res, 200, MEMBERS_PASSWORD('<p role="alert">パスワードが違います</p>'));
        return go(res, '/home', { 'set-cookie': ['session=ok; Path=/; HttpOnly', 'member=; Path=/; Max-Age=0'] });
      }
      return send(res, 200, MEMBERS_PASSWORD());
    }
    if (path === '/members/password-only') {
      if (req.method === 'POST') {
        const f = await form(req);
        if (f.password !== FIXTURE_LOGIN.password) return send(res, 200, MEMBERS_PASSWORD_ONLY('<p role="alert">パスワードが違います</p>'));
        return go(res, '/home', { 'set-cookie': 'session=ok; Path=/; HttpOnly' });
      }
      return send(res, 200, MEMBERS_PASSWORD_ONLY());
    }
    // 切れたセッションでコードの画面を開いた（開き直したタブがコードの画面のまま戻ってきた）: SPA と同じく、コードの欄を一瞬出してからログイン画面へ戻す
    if (path === '/logout-mfa') return go(res, '/mfa', { 'set-cookie': ['session=; Path=/; Max-Age=0', 'step=; Path=/; Max-Age=0'] });
    if (path === '/mfa') {
      if (c.step !== 'password') return req.method === 'POST' ? go(res, '/login') : send(res, 200, MFA().replace('</form>', `</form><script>setTimeout(() => location.replace('/login'), 1500)</script>`));
      if (req.method === 'POST') {
        const f = await form(req);
        if (!totpCodes(FIXTURE_LOGIN.totpSecret).includes(f.code)) return send(res, 200, MFA('<p role="alert">コードが違います</p>'));
        return go(res, '/home', { 'set-cookie': ['session=ok; Path=/; HttpOnly', 'step=; Path=/; Max-Age=0'] });
      }
      return send(res, 200, MFA());
    }
    if (path === '/home') return c.session === 'ok' ? send(res, 200, WELCOME) : go(res, '/login');
    if (path === '/members/expire') return send(res, 200, page('ログインを切りました', ''), { 'set-cookie': ['session=; Path=/; Max-Age=0', 'member=; Path=/; Max-Age=0'] });
    if (path === '/members/logout') return go(res, '/members', { 'set-cookie': ['session=; Path=/; Max-Age=0', 'member=; Path=/; Max-Age=0'] });
    if (path === '/logout') return go(res, '/login', { 'set-cookie': ['session=; Path=/; Max-Age=0', 'step=; Path=/; Max-Age=0'] });
    send(res, 404, 'not found', { 'content-type': 'text/plain; charset=utf-8' });
  };
  return (tls ? createTlsServer(tls, answer) : createServer(answer)).listen(port, '127.0.0.1');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || FIXTURE_SITE_PORT;
  // 決まった番号のときは https の口（4391）を先に立てる。ほかの番号（serve-own の単体テスト）では http だけ
  const http = () => fixtureSite(port).on('listening', () => console.log(`http://127.0.0.1:${port}/`));
  // 聞き始めたら URL を出す（scripts/serve-own.mjs が、自分の立てたサーバーかをこの行で見分ける）
  if (port === FIXTURE_SITE_PORT) fixtureSite(port + 1, fixtureTls()).on('listening', http);
  else http();
}
