// ページの操作の確かめ（手順は 1 つ。手元のブラウザ・iOS・Android で同じ結果になること）。
// p: page.mjs の openPage が返すもの。[名前, 通ったか, 見えたもの] を並べて返す
export async function steps(p, site, frame, platform) {
  const out = [];
  const check = (name, ok, seen) => out.push([name, !!ok, ...(ok ? [] : [typeof seen === 'string' ? seen : JSON.stringify(seen)])]);
  let view;
  const look = async () => { view = await p.read(); return view.outline ?? ''; };
  const ref = name => view.outline.split('\n').find(l => l.includes(`"${name}" [ref=`))?.match(/\[ref=(\w+)\]/)?.[1] ?? 'none';
  const press = async name => { await look(); return p.tap(ref(name)); };
  const log = async () => (await look()).split('\n').filter(l => /text: /.test(l)).join('\n');

  // ログイン: 間違える → 直す → 入る
  let r = await p.open(site + '/login', frame);
  check('open', r.ok && r.title === 'ログイン', r);
  await look();
  check('read login', /textbox "メール"/.test(view.outline) && /checkbox "ログインを保つ" \[ref=\w+\]\n/.test(view.outline + '\n') && /button "ログイン"/.test(view.outline), view.outline);
  r = await p.tap(ref('ログイン'));
  check('bubble', r.ok && /textbox "メール" .*吹き出し: "[^"]+"/.test(await look()), [r, view.outline]);
  r = await p.type(ref('メール'), 'taro@example.com');
  check('bubble gone', !/吹き出し/.test(await look()), view.outline);
  check('type', r.ok && !r.note, r);
  r = await p.type(ref('合言葉'), 'chigau', { enter: true });
  await new Promise(ok => setTimeout(ok, 700));
  check('wrong password', /違います/.test(await look()), view.outline);
  check('secret hidden', /textbox "合言葉" \[ref=\w+\] （入力済み、password）/.test(view.outline) && !/chigau/.test(JSON.stringify([view, r])), view.outline);
  await p.type(ref('合言葉'), 'himitsu');
  r = await p.tap(ref('ログインを保つ'));
  check('hidden checkbox', r.ok && /ログインを保つ" \[ref=\w+\] （オン）/.test(await look()), [r, view.outline]);
  await p.tap(ref('ログイン'));
  await new Promise(ok => setTimeout(ok, 700));
  check('logged in', /ようこそ/.test(await look()) && /保つ: true/.test(view.outline), view);
  const shot = await p.shot();
  check('shot', shot.ok && shot.data.length > 2000 && shot.width > 300, { ...shot, data: shot.data?.length });

  // いろいろな部品
  r = await p.load(site + '/lab');
  check('load', r.ok && r.title === '試験の部品', r);
  r = await press('ふつうのボタン');
  const l = await log();
  check('press', /押した/.test(l), [r, l]);
  check(`trusted=${platform === 'android'}`, l.includes(`trusted=${platform === 'android'}`), l);
  r = await press('使えないボタン'); check('disabled', !r.ok && /押せない/.test(r.reason), r);
  await press('指だけのボタン'); check('touch only', /指を離した/.test(await log()) && !/指のあとの click/.test(view.outline), view.outline);
  r = await press('消す'); check('confirm no', r.dialogs?.[0]?.text === '本当に消しますか' && /答え: false/.test(await log()), [r, view.outline]);
  await p.answer(true); r = await press('消す'); check('confirm yes', /答え: true/.test(await log()), [r, view.outline]);
  await look(); r = await p.type(ref('色'), '青'); check('select', r.ok && !r.note && /色 青/.test(await log()), [r, view.outline]);
  await look(); r = await p.type(ref('日付'), '2026-12-31'); check('date', r.ok && /日付 2026-12-31/.test(await log()), [r, view.outline]);
  await look(); r = await p.type(ref('検索'), '猫', { enter: true }); check('enter', r.ok && /検索 猫/.test(await log()), [r, view.outline]);
  await look(); r = await p.type(ref('本文'), 'こんにちは'); check('editable', /本文 こんにちは/.test(await log()), [r, view.outline]);
  await look(); r = await p.type(ref('React 風'), 'abc'); check('reshaped value', r.ok && /「ABC」/.test(r.note ?? ''), r);
  r = await press('影の中'); check('shadow', /影を押した/.test(await log()), [r, view.outline]);
  await press('中のボタン'); check('same-site frame', /中を押した/.test(await look()), view.outline);
  check('other-site frame', /iframe "別のサイト" \[ref=\w+\] （別のサイトの埋め込み/.test(view.outline), view.outline);
  await press('確認を開く'); await look();
  r = await p.tap(ref('ふつうのボタン')); check('covered', !r.ok && /隠れて/.test(r.reason), r);
  await press('保存する'); check('dialog', /保存した/.test(await log()), view.outline);
  await press('写す'); check('clipboard', /写せた/.test(await log()), view.outline);
  await look(); const top = view.above; r = await p.scroll({ by: 'down' }); await look(); check('scroll', view.above > top, [r, view.above]);
  r = await press('いちばん下'); check('far', /下を押した/.test(await log()), [r, view.outline]);

  // 移る・止める
  r = await press('窓を開く'); check('window.open', r.ok && /保つ: popup/.test(await look()), [r, view.outline]);
  r = await p.back(); check('back', r.ok && r.title === '試験の部品', r);
  r = await press('別の窓で開く'); check('target=_blank', r.ok && /保つ: blank/.test(await look()), [r, view.outline]);
  await p.load(site + '/lab');
  r = await p.load('https://www.jcb.co.jp/'); check('blocked url', !r.ok && /開けません/.test(r.reason), r);
  r = await press('カードの会社'); check('blocked link', !r.ok && /開けません/.test(r.reason) && /試験の部品/.test(await look()), [r, view.outline]);
  r = await press('転送でカードの会社'); check('blocked redirect', !r.ok && /開けません/.test(r.reason), r);
  r = await p.load('http://127.0.0.1:1/'); check('load error', !r.ok && /開けませんでした/.test(r.reason), r);
  r = await p.load('mailto:a@example.com'); check('other scheme', !r.ok, r);
  return out;
}
