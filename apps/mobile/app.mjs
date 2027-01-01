import { parse, code } from './otp.mjs';
import { openVault, openVaultBio, openVaultDevice, deviceAvailable, hasDevice, hasPassword, removeVault, saved, hasBio, NoBio } from './vault.mjs';
import { parseLink, newPhoneKeys, openGrant, read, readRaw, write, remove as removeBlob, clear, list, Gone } from './box.mjs';
import { SERVERS } from './config.mjs';
import { account, signIn, finish, listen, signOut } from './account.mjs';
import { load } from './store.mjs';
import { scan, stop as stopScan } from './scan.mjs';
import { approvalCard, changeCard, failedCard } from './work.mjs';
import { canApprove, offerKey } from './approve.mjs';
import { AI_KEYS, Cancelled, canPlan, openPlan } from './chatgpt.mjs';

await load(['echo.auth.v1', 'echo.account.v1', ...AI_KEYS]);

const el = id => document.getElementById(id);
// iOS・Android のアプリ（Capacitor）の中か。画面のファイルはアプリに入っているので service worker は要らない（#1439）
const native = !!window.Capacitor?.isNativePlatform?.();
const say = message => el('notice').textContent = message;
let vault, generation = 0, timer, pcTimer;
let updates = [];
function show(id) {
  say('');
  for (const view of ['signin', 'stuck', 'unlock', 'home', 'ai', 'register', 'connect']) el(view).hidden = id !== view;
  // アプリで端末の鍵を使うときは、ロックしても合言葉なしで開き直すだけなので出さない
  el('lock').hidden = id === 'unlock' || id === 'signin' || id === 'stuck' || (deviceAvailable() && hasDevice());
  el('signout').hidden = !native;
  el('ai-open').hidden = !canPlan();
  el('who').textContent = account()?.name || account()?.email || '';
  el('register').reset();
  el('connect').reset();
  el('list').replaceChildren();
  el('pcs').replaceChildren();
  clearInterval(timer);
  clearInterval(pcTimer);
  stopScan();
  el('video').hidden = el('pc-video').hidden = true;
  generation++;
  if (id === 'register' || id === 'connect') camera(id);
  if (id === 'home') {
    el('empty').hidden = vault.items.length + vault.pcs.length > 0;
    el('search').value = '';
    // アプリの中ではパスキーの PRF が使えない（生体認証は OS の仕組みに置き換える。N2）
    el('bio-setup').hidden = native || !window.PublicKeyCredential;
    el('bio-setup').textContent = vault.bio ? '生体認証で開くのをやめる' : '生体認証で開けるようにする';
    updates = vault.items.map(item => card(item, el('list')));
    filter();
    timer = setInterval(() => updates.forEach(update => update()), 500);
    const current = generation;
    refreshPcs(current);
    // PC の呼び出しに早く気づけるよう、開いている間は 5 秒ごと（閉じたり隠したりするとロックして止まる）
    pcTimer = setInterval(() => { if (!document.hidden) refreshPcs(current); }, 5000);
  }
}

// ---- つないだ PC（#1439）: PC の echo が箱に置いた認証アプリの鍵を読んで、手元の鍵と同じようにコードを出す ----
// vault.pcs の 1 件は、つないだ箱（server・token・box・key・pc）か、PC が認めるのを待つ受付（pending: 受付の箱、priv、name、pc）
const pcViews = new Map();
const pcBox = entry => entry.pending ? entry.pending.box : entry.box;
const dropPc = entry => change({ items: vault.items, pcs: vault.pcs.filter(p => p !== entry) });
async function refreshPcs(current) {
  for (const entry of vault.pcs) {
    let view = pcViews.get(pcBox(entry));
    if (!view || !view.section.isConnected) {
      view = pcSection(entry);
      pcViews.set(pcBox(entry), view);
    }
    try {
      if (entry.pending) {
        // PC が認めると、受付の箱にこのスマホだけが開ける本当の箱が置かれる。受け取ったら受付から消す
        const got = await readRaw(entry.pending, 'grant.json');
        if (current !== generation) return;
        if (!got) {
          view.state.textContent = 'PC の echo で「このスマホを認める」を押してください。';
          continue;
        }
        const link = await openGrant(entry.pending, entry.priv, got.text);
        if (!link) {
          view.state.textContent = 'PC からの受け渡しを開けません。外してつなぎ直してください。';
          continue;
        }
        await write(link, 'phone.json', { v: 1, name: entry.name });
        if (current !== generation) return;
        // 本当の箱を手元に保存できてから、受け取ったと PC に知らせる（受け渡しを消す）。先に消すと、保存に失敗したとき戻れない
        await change({ items: vault.items, pcs: vault.pcs.map(p => p === entry ? link : p) });
        if (!vault?.pcs.includes(link)) return;
        await removeBlob(entry.pending, 'grant.json', got.generation).catch(() => {});
        return;
      }
      const got = await read(entry, 'totp.json');
      if (current !== generation) return;
      const items = (got?.value?.items ?? []).flatMap(i => {
        try { return [{ ...parse(i.totp), site: String(i.site ?? ''), user: String(i.user ?? ''), id: String(i.id ?? '') }]; } catch { return []; }
      });
      const sig = JSON.stringify(items.map(i => [i.id, i.site, i.user, i.secret, i.digits, i.period, i.algorithm]));
      view.state.textContent = items.length ? '' : 'PC の echo に認証アプリの鍵がありません。';
      view.keys = items;
      if (canApprove()) {
        // 送り損ねた・登録が変わって鍵が替わったときは、次の見回りで置き直す。生体認証が使えない端末では置けない（承認のカードに理由を出す）
        view.offered = await offerKey(entry, view.offered).catch(() => view.offered);
        if (current !== generation) return;
      }
      await refreshCalls(entry, view, current);
      if (current !== generation) return;
      if (sig === view.sig) continue;
      view.sig = sig;
      view.list.replaceChildren();
      updates = updates.filter(u => !view.updates.includes(u));
      view.updates = items.map(item => card(item, view.list, entry.pc));
      updates.push(...view.updates);
      filter();
    } catch (e) {
      if (current !== generation) return;
      if (e instanceof Gone) {
        await dropPc(entry);
        say((entry.pc || 'PC') + (entry.pending ? ' でつなぐのをやめたか、時間が過ぎました。' : ' で外されました。'));
        return;
      }
      view.state.textContent = 'PC の鍵を読めません。電波を確認してください。';
    }
  }
}
function pcSection(entry) {
  const section = document.createElement('section');
  section.className = 'pc';
  section.innerHTML = '<header><h2></h2><button>外す</button></header><ol class="calls"></ol><p></p><div></div>';
  section.querySelector('h2').textContent = entry.pc || 'PC';
  const state = section.querySelector('p');
  section.querySelector('button').onclick = async () => {
    if (!window.confirm((entry.pc || 'PC') + ' とのつながりを外しますか？ PC の認証アプリの鍵はこのスマホから消えます。')) return;
    // 箱の中身を全部消す（PC が止まっていても、箱に秘密を残さない）。名乗りが消えたのを見て PC がトークンを消す
    try { await clear(entry.pending ?? entry); }
    catch (e) { if (!(e instanceof Gone)) return say('外せませんでした。電波を確認してください。'); }
    await dropPc(entry);
  };
  el('pcs').append(section);
  return { section, state, list: section.querySelector('div'), calls: section.querySelector('ol'), updates: [], sig: '', keys: [], callSig: '', cards: new Map(), offered: '', sent: new Set() };
}

// ---- PC からの呼び出し（#1439 の ④）: PC の echo が人を待っているものに、その場で答える ----
// 答えは answers/<id>.json に置くだけ。PC は今も待っていて期限の内の答えだけを受け、受けたら呼び出しを消す
const KIND = { question: 'AI の質問', consult: '相談', input: '入力を待っています', continue: '続けるか待っています', notice: 'お知らせ', change: '変更の確認', failed: '落ちたテスト', approval: 'CI の承認' };
async function refreshCalls(entry, view, current) {
  const items = (await list(entry, 'calls')).filter(i => i.name.endsWith('.json'));
  if (current !== generation) return;
  const sig = items.map(i => i.name + ':' + i.generation).join(',');
  // 変わったときだけ描き直す（書いている途中の答えを消さない）
  if (sig === view.callSig) return;
  // 前と同じ呼び出しは、読み直さず作り直さない（写真を何度も落とさない・書いている途中の答えを消さない）
  const cards = new Map();
  let missed = false;
  for (const item of items) {
    const key = item.name + ':' + item.generation;
    let card = view.cards.get(key);
    if (!card) {
      try {
        const got = await read(entry, item.name);
        if (current !== generation) return;
        if (got?.value?.v === 1 && typeof got.value.id === 'string' && KIND[got.value.kind]) {
          const call = { ...got.value, name: item.name, generation: item.generation };
          card = { at: call.at, li: callCard(entry, call, view) };
        }
      } catch (e) {
        // 箱の鍵で開けない呼び出しは出さない。電波などで読めなかったものは、次の見回りで読み直す
        if (e.message !== 'open') missed = true;
      }
    }
    if (card) cards.set(key, card);
  }
  if (current !== generation) return;
  view.callSig = missed ? '' : sig;
  for (const [key, card] of view.cards) if (!cards.has(key)) { card.li.remove(); card.li.querySelectorAll('img').forEach(i => URL.revokeObjectURL(i.src)); }
  view.cards = cards;
  // 並びが変わるところだけ動かす（動かすと、書いている欄の入力が切れる）
  [...cards.values()].sort((a, b) => b.at - a.at).forEach(({ li }, i) => { if (view.calls.children[i] !== li) view.calls.insertBefore(li, view.calls.children[i] ?? null); });
}
function callCard(entry, call, view) {
  const li = document.createElement('li');
  li.innerHTML = '<small></small><h3></h3><p></p><section></section><div></div>';
  li.querySelector('small').textContent = KIND[call.kind] + (call.until ? '・' + new Date(call.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ' まで' : '');
  li.querySelector('h3').textContent = call.title || '';
  // 変更の確認では、AI が見たことを期待と並べて出す
  li.querySelector('p').textContent = call.kind === 'change' ? '' : call.text || '';
  const body = li.querySelector('section');
  const act = li.lastElementChild;
  const button = (label, onclick, primary) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    if (primary) b.className = 'primary';
    b.onclick = onclick;
    act.append(b);
    return b;
  };
  const field = (tag, attrs) => {
    const f = document.createElement(tag);
    Object.assign(f, attrs);
    act.append(f);
    return f;
  };
  const sent = message => {
    act.replaceChildren(message);
    li.classList.add('sent');
  };
  if (view.sent.has(call.id)) {
    sent('送りました。PC の echo が受け取ると消えます。');
    return li;
  }
  const send = async answer => {
    li.inert = true;
    try {
      const r = await write(entry, `answers/${call.id}.json`, { v: 1, id: call.id, ...answer });
      view.sent.add(call.id);
      sent(r === 'conflict' ? 'もう答えています。PC の echo が受け取るのを待っています。' : '送りました。PC の echo が受け取ると消えます。');
    } catch (e) {
      say(e instanceof Gone ? (entry.pc || 'PC') + ' で外されました。' : '送れませんでした。電波を確認してください。');
      li.inert = false;
    }
  };
  if (call.kind === 'question') {
    for (const c of Array.isArray(call.choices) ? call.choices : []) button(String(c), () => send({ choice: String(c) }));
    const text = field('input', { placeholder: '一言で答える', maxLength: 4000 });
    button('送る', () => text.value.trim() ? send({ text: text.value.trim() }) : say('答えを書いてください。'), true);
  } else if (call.kind === 'consult') {
    const text = field('textarea', { placeholder: '返事', maxLength: 4000, rows: 3 });
    button('送る', () => text.value.trim() ? send({ text: text.value.trim() }) : say('返事を書いてください。'), true);
  } else if (call.kind === 'input') {
    // PC と同じ認証アプリの鍵があれば、そのコードをワンタップで送る
    for (const key of view.keys) {
      button((key.site || 'コード') + (key.user ? '（' + key.user + '）' : '') + ' のコードを送る', async () => {
        try { send({ value: await code(key, Date.now()) }); } catch { say('コードを作れません。'); }
      });
    }
    const value = field('input', { placeholder: '入力する値', autocomplete: 'one-time-code', maxLength: 4000 });
    button('送る', () => value.value ? send({ value: value.value }) : say('値を入れてください。'), true);
  } else if (call.kind === 'continue') {
    button('続ける', () => send({ action: 'continue' }), true);
    // 止めるのは実行の全体（PC の中止ボタンと同じ）。並んでいるほかのテストも止まると分かるように
    button('実行を止める', () => window.confirm('PC の echo の実行を全部止めますか？ 並んでいるほかのテストも止まります。') && send({ action: 'stop' }));
  } else if (call.kind === 'change') {
    changeCard(call, body, { button, field, send });
  } else if (call.kind === 'failed') {
    failedCard(call, body, { button, send });
  } else if (call.kind === 'approval') {
    approvalCard(entry, call, body, { button, send, say });
  } else {
    button('見た', async () => {
      li.inert = true;
      try { await removeBlob(entry, call.name, call.generation); li.remove(); }
      catch { li.inert = false; say('消せませんでした。電波を確認してください。'); }
    });
  }
  return li;
}
function lock() {
  vault = null;
  el('home').inert = el('register').inert = el('connect').inert = false;
  pcViews.clear();
  // アプリは echo のアカウントでサインインしてから使う（#1439）。ブラウザは戻り先（gnosis-echo://）を受け取れないので、合言葉だけで開く
  if (native && !account()) return show('signin');
  // アプリでは、端末の鍵（キーチェーン・Keystore）で合言葉なしで開く（#1439 の N2）。合言葉で作ってあった保管庫は、合言葉で一度開く
  if (deviceAvailable() && (!saved() || hasDevice())) return openDevice();
  show('unlock');
  askPassword();
}
function askPassword() {
  el('unlock').reset();
  const exists = !!saved();
  el('again').hidden = el('warning').hidden = exists;
  el('intro').textContent = !exists ? 'この端末の合言葉を決める' : hasBio() ? 'ロックを解除' : '合言葉でロックを解除';
  el('enter').textContent = exists ? '開く' : '始める';
  el('bio').hidden = !hasBio();
  el('enter').classList.toggle('primary', !hasBio());
}
el('lock').onclick = lock;
/** プランで呼べると確かめたか。残さないので、アプリを開き直したら確かめ直す */
let aiOk = false;
/** 端末の鍵で開き直したときに戻る画面。ログインに 1 分以上かかってロックしても、AI の画面に戻る */
let screen = 'home';
/** ChatGPT の行を今の状態に描く。wait: ログインの画面が開いている */
async function drawAi(wait = '') {
  const a = (await openPlan()).account();
  const ready = !!a?.signedIn && a.planAllowed && aiOk;
  el('chatgpt-state').textContent = wait || (!a ? 'Plus・Pro のプラン' : !a.planAllowed ? 'プランの利用が許可されていません' : !a.signedIn ? 'ログインが切れました' : !aiOk ? 'まだ使えません' : a.email || 'つながっています');
  el('chatgpt').disabled = !!wait;
  el('chatgpt').classList.toggle('on', !wait && ready);
  el('chatgpt-off').hidden = !!wait || !a;
}
el('ai-open').onclick = async () => {
  show(screen = 'ai');
  // 確かめている・ログインを待っている間に開き直したときは、その表示のまま
  if (el('chatgpt').disabled) return;
  const a = (await openPlan()).account();
  if (a?.signedIn && a.planAllowed && !aiOk) await connectAi(); else await drawAi();
};
el('ai-back').onclick = () => show(screen = 'home');
el('chatgpt').onclick = connectAi;
/** ログインしていなければログインし、プランで呼べるかを確かめる */
async function connectAi() {
  const plan = await openPlan();
  const before = plan.account();
  const signedIn = before?.signedIn && before.planAllowed;
  if (signedIn && aiOk) return;
  say('');
  try {
    if (!signedIn) {
      await drawAi('ログインを待っています');
      await plan.signIn({ consent: before?.planAllowed === false });
    }
    // つながったかは、使えるモデルを読めるかで確かめる
    if (plan.account().planAllowed) {
      aiOk = false;
      await drawAi('確かめています');
      if (!(await plan.models()).length) throw Error('このアカウントのプランで使える AI がありません。');
      aiOk = true;
    }
  } catch (e) { if (!(e instanceof Cancelled) && screen === 'ai') say(e?.message || 'ChatGPT につなげませんでした。'); }
  await drawAi();
}
el('chatgpt-off').onclick = async () => {
  el('chatgpt-off').disabled = true;
  try { await (await openPlan()).remove(); aiOk = false; }
  catch { say('切れませんでした。もう一度押してください。'); }
  finally { el('chatgpt-off').disabled = false; }
  await drawAi();
};
el('signin-go').onclick = async () => {
  try { if (await signIn()) lock(); }
  catch (e) { if (e?.code !== 'CANCELLED') say(e?.message || 'サインインの画面を開けませんでした。'); }
};
listen(async url => {
  try { if (await finish(url)) lock(); }
  catch (e) { say(e.message); }
});
el('signout').onclick = async () => {
  // 同じ端末で次にサインインした人が、前の人のプランを使えないようにする。取り消しの返事は待たない
  const off = canPlan() ? openPlan().then(plan => plan.remove()).then(() => { aiOk = false; }) : null;
  screen = 'home';
  await signOut();
  lock();
  try { await off; } catch { say('ChatGPT を切れませんでした。もう一度サインインして、AI をつなぐ画面で切ってください。'); }
};
// ほかの認証アプリと同じく、コードを貼りに別のアプリへ行って戻るくらいではロックしない。離れて 1 分でロックする（#1439 の B）
const GRACE = 60000;
let hiddenAt = 0, hiddenTimer;
window.addEventListener('pagehide', lock);
// 開いている途中（合言葉・生体認証の待ち）に離れても同じく測る。開き終えたのが離れて 1 分を過ぎた後なら、開かずにロックする
document.addEventListener('visibilitychange', () => {
  clearTimeout(hiddenTimer);
  // 離れている間はカメラを止め、戻ったら読み直す
  if (document.hidden) stopScan();
  else for (const id of ['register', 'connect']) if (!el(id).hidden && !el(id).inert && !el(id === 'connect' ? 'pc-code' : 'secret').value) camera(id);
  if (document.hidden) {
    hiddenAt = Date.now();
    hiddenTimer = setTimeout(lock, GRACE);
  } else if (Date.now() - hiddenAt >= GRACE && hiddenAt) {
    // 隠れている間はタイマーが止まる端末があるので、戻ったときにも測る
    lock();
  }
  if (!document.hidden) hiddenAt = 0;
});
window.addEventListener('storage', lock);
function opened(result) {
  // 端末の鍵で開くときは、ロックしても開き直すだけなので測らない（隠れたまま開き直すと繰り返すため）
  if (!hasDevice() && document.hidden && Date.now() - hiddenAt >= GRACE) return lock();
  vault = result;
  el('unlock').reset();
  show(screen);
}
async function openDevice() {
  show('unlock');
  el('unlock').hidden = true;
  const current = generation;
  try {
    const result = await openVaultDevice();
    if (generation === current) opened(result);
  } catch {
    if (generation === current) stuck();
  }
}
/** 端末の鍵で開けないとき。合言葉の包みが残っていれば合言葉で、無ければ消して作り直せる */
function stuck() {
  show('stuck');
  el('reset').hidden = !saved() || hasPassword();
  el('reset').textContent = '鍵と PC のつながりを消して作り直す';
  delete el('reset').dataset.sure;
  if (!hasPassword()) return;
  el('unlock').hidden = false;
  askPassword();
}
el('retry').onclick = lock;
el('reset').onclick = async () => {
  if (!el('reset').dataset.sure) {
    el('reset').dataset.sure = '1';
    el('reset').textContent = '戻せません。全部消す';
    return;
  }
  try { await removeVault(); lock(); }
  catch { say('消せませんでした。もう一度押してください。'); }
};
el('bio').onclick = async () => {
  const current = generation;
  el('bio').disabled = true;
  try {
    const result = await openVaultBio();
    if (generation !== current) return;
    opened(result);
  } catch (e) {
    if (generation === current) say(e instanceof NoBio ? 'この端末では生体認証で開けません。合言葉で開いてください。' : '生体認証で開けませんでした。もう一度押すか、合言葉で開いてください。');
  } finally { el('bio').disabled = false; }
};
el('unlock').onsubmit = async e => {
  e.preventDefault();
  const password = el('password').value;
  if (!saved() && password !== el('confirm').value) return say('合言葉が一致しません。');
  const current = generation;
  el('enter').disabled = true;
  try {
    const result = await openVault(password);
    if (generation !== current) return;
    // アプリでは、次から合言葉なしで開けるよう端末の鍵でも包む
    // 端末の鍵で開けずに合言葉で開いたときは、今の端末の鍵で包み直す
    if (deviceAvailable()) await result.enableDevice().catch(() => {});
    opened(result);
  } catch { say('開けません。合言葉と端末の保存設定を確認してください。'); }
  finally { el('enter').disabled = false; }
};
async function change({ items, pcs }) {
  if (vault.saving) return;
  const active = vault;
  active.saving = true;
  el('home').inert = el('register').inert = el('connect').inert = true;
  const current = generation;
  try {
    await vault.save({ items, pcs });
    if (current !== generation) return;
    vault.items = items;
    vault.pcs = pcs;
    pcViews.clear();
    show('home');
  } catch {
    if (current === generation) say('保存できません。開き直してから再度お試しください。');
  } finally {
    active.saving = false;
    if (vault === active) el('home').inert = el('register').inert = el('connect').inert = false;
  }
}
// ---- 鍵の一覧: ほかの認証アプリと同じく、行を押すとコピー・残り 5 秒からは次のコードも出す ----
const MARKS = ['#195ac7', '#147866', '#9a4dc4', '#c2551b', '#a3366b', '#3d6b8f'];
function mark(site) {
  let h = 0;
  for (const c of site) h = (h * 31 + c.codePointAt(0)) >>> 0;
  return MARKS[h % MARKS.length];
}
const spaced = value => value.slice(0, 3) + ' ' + value.slice(3);
function card(item, list, from) {
  const row = document.createElement('article');
  row.className = 'key';
  row.tabIndex = 0;
  row.setAttribute('role', 'button');
  row.innerHTML = '<span class="mark"></span><div class="who"><h2></h2><small></small></div><div class="nums"><output></output><small class="next"></small></div><span class="left"></span>';
  const site = item.site || '?';
  row.querySelector('.mark').textContent = [...site][0].toUpperCase();
  row.querySelector('.mark').style.background = mark(site);
  row.querySelector('h2').textContent = item.site;
  row.querySelector('.who small').textContent = item.user;
  row.dataset.q = (item.site + ' ' + item.user).toLowerCase();
  row.setAttribute('aria-label', item.site + ' ' + item.user + ' のコードをコピー');
  const output = row.querySelector('output');
  const next = row.querySelector('.next');
  const left = row.querySelector('.left');
  let step, now = '', then = '', copiedUntil = 0;
  // 自分で足した鍵は名前を変えたり消したりできる。PC から届いた鍵は PC の echo で変える（ここで変えても次に読むと戻る）
  if (from === undefined) {
    const edit = document.createElement('button');
    edit.className = 'edit';
    edit.textContent = '編集';
    edit.onclick = e => { e.stopPropagation(); editor(item, row); };
    row.append(edit);
  }
  async function copy() {
    // 押した時のコードを渡す。切り替わった直後でも、先に作っておいた次のコードを使う（コードを作るのを待つとコピーが拒まれる端末がある）
    const s = Math.floor(Date.now() / 1000 / item.period);
    const value = s === step ? now : s === step + 1 ? then : '';
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      copiedUntil = Date.now() + 1500;
      update();
    } catch { say('コードを長押ししてコピーしてください。'); }
  }
  row.onclick = e => { if (e.target === row || !e.target.closest('button')) copy(); };
  row.onkeydown = e => { if (e.target === row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); copy(); } };
  list.append(row);
  async function update() {
    const t = Date.now();
    const s = Math.floor(t / 1000 / item.period);
    const rest = item.period - Math.floor(t / 1000) % item.period;
    left.textContent = rest;
    left.style.setProperty('--p', rest / item.period);
    row.classList.toggle('soon', rest <= 5);
    next.textContent = t < copiedUntil ? 'コピーしました' : rest <= 5 && then ? '次 ' + spaced(then) : '';
    if (s === step) return;
    try {
      const [a, b] = await Promise.all([code(item, t), code(item, t + item.period * 1000)]);
      if (Math.floor(Date.now() / 1000 / item.period) !== s) return;
      step = s; now = a; then = b;
      output.textContent = spaced(a);
      update();
    } catch { say('コードを作れません。設定キーを確認してください。'); }
  }
  update();
  return update;
}
function editor(item, row) {
  const form = document.createElement('form');
  form.className = 'editor';
  form.autocomplete = 'off';
  form.innerHTML = '<label>サービス名<input required></label><label>ログイン ID<input autocapitalize="none"></label><button class="primary">保存</button><button type="button">削除</button><button type="button">やめる</button>';
  const [site, user] = form.querySelectorAll('input');
  const [, remove, cancel] = form.querySelectorAll('button');
  site.value = item.site;
  user.value = item.user;
  row.hidden = true;
  row.after(form);
  site.focus();
  cancel.onclick = () => { form.remove(); row.hidden = false; };
  remove.onclick = () => {
    if (window.confirm(item.site + ' ' + item.user + ' をこの端末から削除しますか？ 復旧方法を確認してください。')) {
      change({ items: vault.items.filter(i => i !== item), pcs: vault.pcs });
    }
  };
  form.onsubmit = e => {
    e.preventDefault();
    const changed = { ...item, site: site.value.trim(), user: user.value.trim() };
    if (!changed.site) return say('サービス名を入力してください。');
    if (vault.items.some(i => i !== item && i.site === changed.site && i.user === changed.user)) return say('同じサービスと ID が登録済みです。');
    change({ items: vault.items.map(i => i === item ? changed : i), pcs: vault.pcs });
  };
}
/** 5 件からは検索欄を出し、サービス名・ID で絞る */
function filter() {
  const rows = document.querySelectorAll('#home article.key');
  const search = el('search');
  search.hidden = rows.length < 5;
  const q = search.hidden ? '' : search.value.trim().toLowerCase();
  for (const row of rows) row.classList.toggle('out', !!q && !row.dataset.q.includes(q));
}
el('search').oninput = filter;

el('bio-setup').onclick = async () => {
  const active = vault;
  const current = generation;
  el('home').inert = true;
  try {
    if (active.bio) {
      await active.disableBio();
      if (current === generation) { show('home'); say('生体認証で開くのをやめました。次からは合言葉で開きます。'); }
    } else {
      await active.enableBio();
      if (current === generation) { show('home'); say('次からは生体認証で開けます。合言葉も今までどおり使えます。'); }
    }
  } catch (e) {
    if (current === generation) say(e instanceof NoBio ? 'この端末やブラウザでは生体認証で開けません。合言葉で開いてください。' : '生体認証を設定できませんでした。');
  } finally { if (vault === active) el('home').inert = false; }
};
el('add').onclick = () => show('register');
el('cancel').onclick = () => show('home');
el('pair').onclick = () => {
  show('connect');
  el('phone-name').value = /iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad' : /Android/.test(navigator.userAgent) ? 'Android' : 'スマホ';
};
el('connect-cancel').onclick = () => show('home');
/** QR を読む画面で、開いたらすぐカメラを映して読む（#1439）。カメラが使えなければ写真・文字で */
function camera(id) {
  const current = generation;
  const video = el(id === 'connect' ? 'pc-video' : 'video');
  el('pc-photo').hidden = true;
  if (document.hidden) return;
  if (!navigator.mediaDevices?.getUserMedia) return el('pc-photo').hidden = false;
  video.hidden = false;
  scan(video, text => {
    if (current !== generation) return;
    if (id === 'register') {
      try { fill(text); } catch { say('認証用の QR ではありません。'); return false; }
      video.hidden = true;
      return;
    }
    try { parseLink(text, SERVERS); } catch { say('PC の echo の 設定 → スマホ で出る QR を読んでください。'); return false; }
    video.hidden = true;
    el('pc-code').value = text;
    el('connect').requestSubmit();
  }).catch(() => {
    if (current !== generation) return;
    video.hidden = true;
    el('pc-photo').hidden = false;
  });
}
/** 写真の QR を読む。読めなければ throw */
async function readQr(file) {
  const image = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
  const w = canvas.width = image.width * scale, h = canvas.height = image.height * scale;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0, w, h);
  image.close();
  return jsQR(ctx.getImageData(0, 0, w, h).data, w, h).data;
}
el('pc-image').onchange = async e => {
  const current = generation;
  el('pc-code').value = '';
  try {
    const text = await readQr(e.target.files[0]);
    if (current !== generation) return;
    el('pc-code').value = text;
    say('');
  } catch { say('PC の QR を読み取れません。画面全体が写るように撮り直してください。'); }
};
el('connect').onsubmit = async e => {
  e.preventDefault();
  let link;
  try { link = parseLink(el('pc-code').value.trim(), SERVERS); }
  catch { return say('PC の echo の 設定 → スマホ で出る QR を読んでください。'); }
  if (vault.pcs.some(p => pcBox(p) === link.box)) return say('この PC とはもうつながっています。');
  const name = el('phone-name').value.trim().slice(0, 100) || 'スマホ';
  const current = generation;
  el('connect').inert = true;
  try {
    // この回だけの鍵の組を作り、公開鍵を名乗りと一緒に置く。PC はこの公開鍵に宛てて本当の箱を渡す
    const keys = await newPhoneKeys();
    const r = await write(link, 'phone.json', { v: 1, name, pub: keys.pub });
    if (current !== generation) return;
    if (r === 'conflict') return say('この QR ではもう別のスマホがつながっています。PC で断ってから、つなぎ直してください。');
    await change({ items: vault.items, pcs: [...vault.pcs, { pending: link, priv: keys.priv, name, pc: link.pc }] });
    say('PC の echo で「このスマホを認める」を押してください。');
  } catch (e) {
    if (current === generation) say(e instanceof Gone ? 'この QR は使えなくなっています。PC で QR を出し直してください。' : 'PC とつなげませんでした。電波を確認してください。');
  } finally { el('connect').inert = false; }
};
function fill(raw) {
  const item = parse(raw);
  el('secret').value = raw;
  el('site').value = item.site;
  el('user').value = item.user;
  say('');
}
el('secret').oninput = e => {
  if (/^otpauth:/i.test(e.target.value)) {
    try { fill(e.target.value); } catch { say('設定キーを確認してください。'); }
  }
};
el('image').onchange = async e => {
  const current = generation;
  el('secret').value = '';
  try {
    const text = await readQr(e.target.files[0]);
    if (current !== generation) return;
    fill(text);
  } catch { say('認証用の QR 画像を読み取れません。設定キーでも登録できます。'); }
};
el('register').onsubmit = e => {
  e.preventDefault();
  try {
    const item = parse(el('secret').value.trim());
    item.site = el('site').value.trim();
    item.user = el('user').value.trim();
    if (!item.site) return say('サービス名を入力してください。');
    if (vault.items.some(i => i.site === item.site && i.user === item.user)) return say('同じサービスと ID が登録済みです。');
    change({ items: [...vault.items, item], pcs: vault.pcs });
  } catch { say('設定キーが正しくありません。'); }
};
lock();
if (native) el('offline').hidden = true;
else Promise.resolve().then(() => navigator.serviceWorker.register('./sw.js')).then(() => navigator.serviceWorker.ready)
  .then(() => el('offline').textContent = 'オフラインで利用できます')
  .catch(() => el('offline').textContent = 'オフラインの準備に失敗しました');
