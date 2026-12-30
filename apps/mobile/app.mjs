import { parse, code } from './otp.mjs';
import { openVault, saved } from './vault.mjs';
import { parseLink, newPhoneKeys, openGrant, read, readRaw, write, remove as removeBlob, clear, list, Gone } from './box.mjs';
import { SERVERS } from './config.mjs';

const el = id => document.getElementById(id);
const say = message => el('notice').textContent = message;
let vault, generation = 0, timer, pcTimer;
let updates = [];
function show(id) {
  say('');
  for (const view of ['unlock', 'home', 'register', 'connect']) el(view).hidden = id !== view;
  el('lock').hidden = id === 'unlock';
  el('register').reset();
  el('connect').reset();
  el('list').replaceChildren();
  el('pcs').replaceChildren();
  clearInterval(timer);
  clearInterval(pcTimer);
  generation++;
  if (id === 'home') {
    el('empty').hidden = vault.items.length + vault.pcs.length > 0;
    updates = vault.items.map(item => card(item, el('list')));
    timer = setInterval(() => updates.forEach(update => update()), 500);
    const current = generation;
    refreshPcs(current);
    // PC の呼び出しに早く気づけるよう、開いている間は 5 秒ごと（閉じたり隠したりするとロックして止まる）
    pcTimer = setInterval(() => refreshPcs(current), 5000);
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
      await refreshCalls(entry, view, current);
      if (current !== generation) return;
      if (sig === view.sig) continue;
      view.sig = sig;
      view.list.replaceChildren();
      updates = updates.filter(u => !view.updates.includes(u));
      view.updates = items.map(item => card(item, view.list, entry.pc));
      updates.push(...view.updates);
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
  return { section, state, list: section.querySelector('div'), calls: section.querySelector('ol'), updates: [], sig: '', keys: [], callSig: '', sent: new Set() };
}

// ---- PC からの呼び出し（#1439 の ④）: PC の echo が人を待っているものに、その場で答える ----
// 答えは answers/<id>.json に置くだけ。PC は今も待っていて期限の内の答えだけを受け、受けたら呼び出しを消す
const KIND = { question: 'AI の質問', consult: '相談', input: '入力を待っています', continue: '続けるか待っています', notice: 'お知らせ' };
async function refreshCalls(entry, view, current) {
  const items = (await list(entry, 'calls')).filter(i => i.name.endsWith('.json'));
  if (current !== generation) return;
  const sig = items.map(i => i.name + ':' + i.generation).join(',');
  // 変わったときだけ描き直す（書いている途中の答えを消さない）
  if (sig === view.callSig) return;
  const calls = [];
  for (const item of items) {
    try {
      const got = await read(entry, item.name);
      if (got?.value?.v === 1 && typeof got.value.id === 'string' && KIND[got.value.kind]) calls.push({ ...got.value, name: item.name, generation: item.generation });
    } catch { /* 開けない呼び出しは出さない */ }
  }
  if (current !== generation) return;
  view.callSig = sig;
  view.calls.replaceChildren(...calls.sort((a, b) => b.at - a.at).map(call => callCard(entry, call, view)));
}
function callCard(entry, call, view) {
  const li = document.createElement('li');
  li.innerHTML = '<small></small><h3></h3><p></p><div></div>';
  li.querySelector('small').textContent = KIND[call.kind] + (call.until ? '・' + new Date(call.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ' まで' : '');
  li.querySelector('h3').textContent = call.title || '';
  li.querySelector('p').textContent = call.text || '';
  const act = li.querySelector('div');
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
  show('unlock');
  el('unlock').reset();
  const exists = !!saved();
  el('again').hidden = el('warning').hidden = exists;
  el('intro').textContent = exists ? '合言葉でロックを解除' : 'この端末で始める';
  el('enter').textContent = exists ? '開く' : '始める';
}
el('lock').onclick = lock;
window.addEventListener('pagehide', lock);
document.addEventListener('visibilitychange', () => { if (document.hidden) lock(); });
window.addEventListener('storage', lock);
el('unlock').onsubmit = async e => {
  e.preventDefault();
  const password = el('password').value;
  if (!saved() && password !== el('confirm').value) return say('合言葉が一致しません。');
  const current = generation;
  el('enter').disabled = true;
  try {
    const result = await openVault(password);
    if (generation !== current) return;
    vault = result;
    el('unlock').reset();
    show('home');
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
function card(item, list, from) {
  const row = document.createElement('article');
  row.innerHTML = '<h2></h2><small></small><div><output></output><button>コピー</button></div><progress></progress><div><small></small><button>削除</button></div>';
  const [copy, remove] = row.querySelectorAll('button');
  row.querySelector('h2').textContent = item.site;
  row.querySelector('small').textContent = item.user;
  // PC から届いた鍵は PC の echo で消す（ここで消しても次に読むと戻る）
  if (from !== undefined) remove.remove();
  const output = row.querySelector('output');
  const meter = row.querySelector('progress');
  meter.max = item.period;
  remove.onclick = () => {
    if (window.confirm(item.site + ' ' + item.user + ' をこの端末から削除しますか？ 復旧方法を確認してください。')) {
      change({ items: vault.items.filter(i => i !== item), pcs: vault.pcs });
    }
  };
  let step;
  copy.onclick = async () => {
    if (step !== Math.floor(Date.now() / 1000 / item.period)) return say('更新後にもう一度押してください。');
    try {
      await navigator.clipboard.writeText(output.textContent.replace(' ', ''));
      if (row.isConnected) copy.textContent = 'コピー済';
      setTimeout(() => copy.textContent = 'コピー', 1500);
    } catch { say('コードを長押ししてコピーしてください。'); }
  };
  list.append(row);
  async function update() {
    const now = Date.now();
    const next = Math.floor(now / 1000 / item.period);
    const left = item.period - Math.floor(now / 1000) % item.period;
    meter.value = left;
    row.querySelector(':scope > div:last-child small').textContent = 'あと ' + left + ' 秒';
    if (next === step) return;
    output.textContent = '';
    copy.disabled = true;
    try {
      const value = await code(item, now);
      if (Math.floor(Date.now() / 1000 / item.period) !== next) return;
      output.textContent = value.slice(0, 3) + ' ' + value.slice(3);
      step = next;
      copy.disabled = false;
    } catch { say('コードを作れません。設定キーを確認してください。'); }
  }
  update();
  return update;
}

el('add').onclick = () => show('register');
el('cancel').onclick = () => show('home');
el('pair').onclick = () => {
  show('connect');
  el('phone-name').value = /iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad' : /Android/.test(navigator.userAgent) ? 'Android' : 'スマホ';
};
el('connect-cancel').onclick = () => show('home');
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
Promise.resolve().then(() => navigator.serviceWorker.register('./sw.js')).then(() => navigator.serviceWorker.ready)
  .then(() => el('offline').textContent = 'オフラインで利用できます')
  .catch(() => el('offline').textContent = 'オフラインの準備に失敗しました');
