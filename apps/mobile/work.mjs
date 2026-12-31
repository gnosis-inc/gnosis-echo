// 変更の判断・落ちたテスト・CI の承認のカードの中身（#1440）。送る・片付けるは app.mjs の callCard
import { approve, canApprove } from './approve.mjs';

const OBSERVED = { expected: '期待どおり', different: '想定と異なる', blocked: '確認できなかった' };
const ACTION = { create: '作成', update: '変更', delete: '削除', replace: '作り直し' };
const day = at => new Date(at).toLocaleDateString([], { month: 'numeric', day: 'numeric' });

/** 文字だけを入れた要素（PC・相手のページから来た文を HTML として扱わない） */
function el(tag, text, className) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (className) e.className = className;
  return e;
}
/** 写真（JPEG の data URL だけ）。CSP が data: を許さないので blob にする。押すと画面いっぱいに見る */
function shot(value, caption) {
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+=*)$/.exec(value?.image ?? '');
  if (!m) return null;
  const figure = el('figure');
  const img = el('img');
  img.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(m[1]), c => c.charCodeAt(0))], { type: 'image/jpeg' }));
  img.alt = caption;
  const open = el('button', undefined, 'shot');
  open.type = 'button';
  open.append(img);
  open.onclick = () => {
    const zoom = el('dialog', undefined, 'zoom');
    zoom.append(img.cloneNode());
    zoom.onclick = () => zoom.close();
    zoom.onclose = () => zoom.remove();
    document.body.append(zoom);
    zoom.showModal();
  };
  figure.append(open, el('figcaption', caption));
  return figure;
}

/** 変更の判断: 要約・期待・AI が見たこと・変更前と変更後の画面・期待どおり／異なる */
export function changeCard(call, body, { button, field, send }) {
  const c = call.change ?? {};
  body.append(el('p', [c.label, c.title].filter(Boolean).join(' '), 'change'));
  if (c.summary) body.append(el('p', c.summary));
  const list = el('dl');
  for (const [k, v] of [['期待', c.expected], ['AI が見たこと', [OBSERVED[c.observed], call.text].filter(Boolean).join('。')]]) if (v) list.append(el('dt', k), el('dd', v));
  body.append(list);
  const before = shot(c.before, `変更前（${day(c.before?.at)} 撮影）`), after = shot(c.after, '変更後');
  const shots = el('div', undefined, 'shots');
  shots.append(...[before, after].filter(Boolean));
  if (before || after) body.append(shots);
  // 変わった画面を見られないときは判断させない
  if (!after) return body.append(el('p', '画面の写真を受け取れませんでした。PC の echo で見てください。'));
  const text = field('textarea', { placeholder: '気づいたこと（任意）', maxLength: 4000, rows: 2 });
  const answer = verdict => send({ verdict, ...(text.value.trim() ? { text: text.value.trim() } : {}) });
  button('期待どおり', () => answer('expected'));
  button('異なる', () => answer('different'));
}

/** 落ちたテスト: AI に直しを頼む（直すのは PC）か、片付ける */
export function failedCard(call, body, { button, send }) {
  button('AI に直しを頼む', () => send({ action: 'fix' }), true);
  button('頼まない', () => send({ action: 'dismiss' }));
}

/** CI の承認: 何が変わるかを見て、生体認証で承認する。署名するのは受け取った plan の文字列そのもの */
export function approvalCard(entry, call, body, { button, send, say }) {
  let plan;
  try { plan = JSON.parse(call.plan); } catch { return body.append(el('p', '承認する中身を読めません。PC の echo で承認してください。')); }
  body.append(el('p', [plan.ref, plan.job, String(plan.commit ?? '').slice(0, 7)].filter(Boolean).join(' ・ '), 'change'));
  const counts = el('p', undefined, 'counts');
  for (const key of ['delete', 'replace', 'create', 'update']) {
    if (plan.counts?.[key]) counts.append(el('span', `${ACTION[key]} ${plan.counts[key]}`, ['delete', 'replace'].includes(key) ? 'danger' : ''));
  }
  if (!counts.childElementCount) counts.append(el('span', '差分なし'));
  body.append(counts);
  const list = el('ul', undefined, 'plan');
  for (const c of plan.changes ?? []) {
    const li = el('li', undefined, ['delete', 'replace'].includes(c.action) ? 'danger' : '');
    li.append(el('b', ACTION[c.action] ?? c.action), ' ', el('code', c.address));
    list.append(li);
  }
  if (plan.more) list.append(el('li', `ほか ${plan.more} 件`));
  for (const name of plan.outputs ?? []) { const li = el('li'); li.append(el('b', 'output'), ' ', el('code', name)); list.append(li); }
  if (list.childElementCount) body.append(list);
  if (!canApprove()) return body.append(el('p', '承認は、スマホに入れた echo のアプリからできます。'));
  let destroy;
  if (plan.destroy) {
    const label = el('label', undefined, 'destroy');
    destroy = el('input');
    destroy.type = 'checkbox';
    label.append(destroy, ' 削除・作り直しを認める');
    body.append(label);
  }
  button('生体認証で承認', async () => {
    if (destroy && !destroy.checked) return say('削除・作り直しを含みます。認めるなら印を付けてください。');
    try { await send(await approve(entry, call, !!destroy?.checked)); }
    catch (e) {
      if (e?.code === 'CANCELLED') return;
      say(e?.code === 'CHANGED' ? '指紋・顔の登録が変わったため、PC の echo の 設定 → スマホ で「CI の承認をスマホで受ける」を入れ直してください。'
        : e?.code === 'UNAVAILABLE' ? 'この端末では生体認証を使えません。指紋・顔を登録してください。' : '承認できませんでした。もう一度お試しください。');
    }
  }, true);
}
