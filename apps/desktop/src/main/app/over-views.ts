import { WebContentsView, type View, type BrowserWindow, type WebContents, type WebPreferences } from 'electron';
import { isOverWindow, overKindOf, scaleRect, stackOrder, type OverKind, type OverRect, type OverWindow } from './over-name';

/**
 * ページの上に重ねる echo の部品（会話の窓・ペット・実況の小窓 #1525、道具の窓 #1580、通知 #1547、Windows / Linux の ☰ のメニュー #1567）。
 *
 * ページ（WebContentsView）は元の窓の DOM より上に描かれるので、DOM のままでは上に出せない。前は重なる分だけページを
 * 切っていたが、会話を開くたびにページの幅が変わって中身が組み直された。ページの大きさは変えず、さらに上に透明な view を重ねる。
 *
 * 中身は元の窓の renderer が window.open した about:blank に、同じ JS のまま描く（右の欄の別窓と同じ作り。renderer の OverPage）。
 * 元の窓の preload（window.echo）を引き継ぐので、守り方も別窓と同じ: about:blank だけ開かせる・遷移させない・そこから窓を開かせない
 */
/** rect = 最後に届いた場所（元の窓の CSS px）。拡大率が変わったら当て直す */
type Entry = { win: BrowserWindow; view: WebContentsView; rect?: OverRect | null };
const entries = new Map<OverKind, Entry>();
/** 道具の窓の中身として、そのすぐ上に重ねる native の view（ページの開発者ツール） */
const toolContents = new Set<View>();
/** 会話の窓と道具の窓のうち、前にある方 */
let front: OverWindow = 'chat';

/** window.open の受け手。Chromium が作った中身をそのまま view に入れて、窓のいちばん上に重ねる（場所が来るまで隠す） */
export function openOverView(win: BrowserWindow, url: string, guest: WebContents, webPreferences?: WebPreferences): WebContents {
  const kind = overKindOf(url);
  if (!kind) throw new Error(`not an over view: ${url}`);
  // renderer を読み直した後などの残りは片付ける（同じ部品は 1 つ）
  drop(kind);
  // webContents は型に無いが、別窓の中身を引き継ぐときの渡し方（ブラウザのタブの別窓と同じ）
  const view = new WebContentsView({ webPreferences, webContents: guest } as ConstructorParameters<typeof WebContentsView>[0]);
  view.setBackgroundColor('#00000000');
  view.setVisible(false);
  const wc = view.webContents;
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  const entry: Entry = { win, view };
  entries.set(kind, entry);
  wc.once('destroyed', () => {
    if (entries.get(kind) === entry) entries.delete(kind);
    if (!win.isDestroyed()) win.contentView.removeChildView(view);
  });
  win.contentView.addChildView(view);
  // 後から作っても、決めた順に入れる（メニューを開いている間に初めて通知が出ても、メニューの上には来させない）
  restack(win);
  return wc;
}

/** 窓の 1 組（道具の窓は、中に重ねる開発者ツールも一緒に動かす）。下から順 */
function groupOf(kind: OverWindow, win: BrowserWindow): View[] {
  const e = entries.get(kind);
  const own = e && e.win === win ? [e.view] : [];
  return kind === 'tools' ? [...own, ...[...toolContents].filter((v) => win.contentView.children.includes(v))] : own;
}

/** 重ねた部品の、あるべき順（下から）: 操作の一覧 < 後ろの窓 < 前の窓 < ペット < 通知 < 実況の小窓 < メニュー。どれもページより上 */
function stackOf(win: BrowserWindow): View[] {
  const windows = [...groupOf(front === 'chat' ? 'tools' : 'chat', win), ...groupOf(front, win)];
  const single = (kind: OverKind): View[] => {
    const e = entries.get(kind);
    return e?.win === win ? [e.view] : [];
  };
  const rest = stackOrder(entries.keys()).filter((k) => !isOverWindow(k) && k !== 'ops');
  return [...single('ops'), ...windows, ...rest.flatMap(single)];
}

/**
 * 重なりの順をそろえる。上にあるべきものは動かさず、下にあるべきものをその下へ入れる
 * （押している最中の view を並べ替えると、押したことが届かないことがある）
 */
function restack(win: BrowserWindow): void {
  const order = stackOf(win);
  const at = (v: View) => win.contentView.children.indexOf(v);
  keepFocus(order, () => {
    for (let i = order.length - 2; i >= 0; i--) if (at(order[i]) > at(order[i + 1])) win.contentView.addChildView(order[i], at(order[i + 1]));
  });
}

/** 並べ替えても、その view にあったキーの焦点を失わない */
function keepFocus(views: View[], move: () => void): void {
  const focused = views.find((v): v is WebContentsView => v instanceof WebContentsView && !v.webContents.isDestroyed() && v.webContents.isFocused());
  move();
  focused?.webContents.focus();
}

/** 会話の窓・道具の窓を前に出す */
export function setOverFront(kind: OverWindow): void {
  front = kind;
  const win = (entries.get('chat') ?? entries.get('tools'))?.win;
  if (win && !win.isDestroyed()) restack(win);
}

/** 開発者ツールの view を、道具の窓のすぐ上に足す（ほかの重ねた部品より上に出さない） */
export function addToolContent(win: BrowserWindow, view: WebContentsView): void {
  toolContents.add(view);
  view.webContents.once('destroyed', () => toolContents.delete(view));
  // 中を押したら、道具の窓ごと前に出す
  view.webContents.on('focus', () => setOverFront('tools'));
  addUnderOverViews(win, view);
}

function drop(kind: OverKind): void {
  const e = entries.get(kind);
  if (!e) return;
  entries.delete(kind);
  if (!e.win.isDestroyed()) e.win.contentView.removeChildView(e.view);
  const wc = e.view.webContents as WebContents | undefined;
  if (wc && !wc.isDestroyed()) wc.close();
}

/** 全部片付ける（窓を閉じた・renderer を読み直した） */
export function dropOverViews(): void {
  for (const kind of [...entries.keys()]) drop(kind);
}

/** 重ねる場所（元の窓の CSS px）。null なら隠す。中の焦点は元の窓へ戻す */
export function setOverRect(kind: OverKind, rect: OverRect | null): void {
  const e = entries.get(kind);
  if (!e || e.win.isDestroyed()) return;
  e.rect = rect;
  const { view, win } = e;
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    const focused = view.webContents.isFocused();
    view.setVisible(false);
    if (focused) win.webContents.focus();
    return;
  }
  // 元の窓の拡大率に合わせる（⌘+ で画面を大きくしているとき）
  const zoom = win.webContents.getZoomFactor() || 1;
  if (view.webContents.getZoomFactor() !== zoom) view.webContents.setZoomFactor(zoom);
  view.setBounds(scaleRect(rect, zoom));
  view.setVisible(true);
}

/** 元の窓の拡大率が変わった: 重ねた部品の大きさと場所を合わせ直す */
export function rescaleOverViews(): void {
  for (const [kind, e] of entries) if (e.rect) setOverRect(kind, e.rect);
}

/** 重ねた部品にキーの焦点を移す（window.focus() では、窓の中の別の view には移らない） */
export function focusOver(kind: OverKind): void {
  const e = entries.get(kind);
  if (e && !e.view.webContents.isDestroyed()) e.view.webContents.focus();
}

/** ページなどの view を窓に足す。後から足した view が上に来るので、重ねた部品をいちばん上に戻す */
export function addUnderOverViews(win: BrowserWindow, view: WebContentsView): void {
  win.contentView.addChildView(view);
  // 会話に打っている間に AI がタブを開いても、入力の焦点を失わない
  const over = stackOf(win);
  keepFocus(over, () => over.forEach((v) => win.contentView.addChildView(v)));
}
