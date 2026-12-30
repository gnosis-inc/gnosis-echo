import { useEffect, useState, type ReactNode } from 'react';
import type { BrowserState } from '../../main/browser/browser-host';
import { deviceLabel, isDevice } from '@gnosis-echo/core/device';
import { TabIcon } from './TabIcon.js';
import { t } from './lib/i18n.js';
import { cliGroupLabel, groupTabs } from './lib/tab-groups.js';
import { isAiTab, planSessionMove, planTabMove } from '../../main/browser/tab-order';

/**
 * ブラウザモードの左の欄: ブラウザ（Cookie を分けた 1 つのセッション。アカウント×端末・新しいブラウザ・共通のブラウザ）を節にして、
 * その下にタブを縦に並べる。タブをまとめる単位はブラウザで、アカウントはそのブラウザがログインしている先として名前に添える。
 * 見えるのは 1 つのセッションの 1 つのタブ。節の ＋ はそのセッションに新しいタブ、カーソルを寄せたテスト先のまとまりの下に出る「＋ タブ」は
 * そのテスト先の新しいセッション（何も持たない）か、開いているセッション・アカウントを選ぶ（#1540。画面の中のメニュー）。
 * 新しいセッションの節は名前を押すとその場で書ける。書いた名前でアカウントを足して、いまのログイン状態をそのアカウントとして保存する。
 * 既にあるアカウントの保存を置き換えるのは節の右クリック。新しいセッションはタブを全部閉じても、ログインしていれば
 * タブの無い節として残る（＋で前のログイン状態のまま開く。消すのは右クリックの「このアカウントを消す」）。
 * echo 共通のセッション（端末に 1 つ。どのプロジェクトでも使うメール等）は一番下に置き、右クリックでログイン状態を消せる。
 * 前に出しているテスト先だけを広げる: ほかのテスト先は、既定のブラウザ 1 つだけなら節の見出しを出さず、名前とタブだけにする（＋ は名前の横）。
 * 上はテスト先 ▸ セッション（会話）の木（tree）、その下がこのプロジェクトのセッション。
 * 右クリック（節・タブ・空いた所）で新しいタブ・新しいセッション、タブならお気に入りに。
 * お気に入りのタブは一覧に出さない（枠の頭の下の BookmarkBar が代わり）。タブがお気に入りだけの節は出さない。
 * 2 つ並べているときは左右のペインを続けて出す。
 * AI が裏で動かしているブラウザ（探検・仕事・確かめ・画面読み・移し替え・実行）は、そのアカウント×端末のセッションの節の
 * タブの下に並べる（ログインが切れて止まったら、同じ節のタブでログインし直せる）。その節がまだ無ければタブの無い節を作る。
 * アカウントを持たないもの（移し替え）は、それぞれ「新しいセッション」の節に置く。
 * 1 行 = 1 つ（種類・名前・いまの操作）。押すと本文に AI の画面と操作の列（AiBrowserPane）、終わった行は × で閉じる。
 * 会話の AI（「操作」）か CLI のエージェント（「CLI」）が見えているタブを操作している間は、そのタブの節に行（onStop あり）。止めるで次の手の前で止まる。
 * AI が立てたタブ（AI の仕事のタブとその別窓、CLI の browser open）は、節の中で AI ごとのタブグループにまとめる（Dia に倣う）。
 * グループの見出しが AI の行を兼ね（種類・名前・いまの操作・止める）、その下にタブを並べる。見出しの ▸ で畳める。
 * AI が終わって人のタブとして残ったタブもグループに残す。終わったグループは見出しの × で解く（タブは閉じずに人のタブに戻す）。
 * main はグループのタブを同じグループの後ろに挿すので、この並びは ⌘1〜・CLI の browser tabs の並び（n）と同じ。
 * PR の確認のタブは、2 枚以上なら節の一番下に「PR の確認」1 行にまとめる（はじめは畳み、見ているタブだけ見出しの下に出す）。並びも main が後ろに寄せる。
 * 人のタブはドラッグ＆ドロップで並べ替えられる（同じ節の中だけ。ログイン状態は節のものなので別の節へは移さない）。
 * 節のタブの無い所（グループの見出し・節の下の空き）に落とすと節の最後へ。
 * AI のタブ（AI が握っている・AI や CLI のグループの中）は動かさず、その位置が変わる移動もしない（tab-order.ts）。CLI の browser move も同じ決まり。
 * 決まりは main と同じ planTabMove。グループを見出しの × で解けば人のタブとして動かせる。
 * ブラウザ（節）も見出しをつかんで節ごと並べ替えられる（同じペインの中。共通のブラウザは一番下のまま。AI のタブの番号が変わる移動はしない = planSessionMove）。
 */
export type PaneId = 'a' | 'b';
/** aiOnly = タブが無く AI の行だけの節（アカウントを持たない AI の仕事の「新しいセッション」） */
type Session = { key: string; account: string; device: string; fresh?: number; login?: boolean; common?: boolean; root?: string; aiOnly?: boolean; tabs: BrowserState['tabs'] };
export type AiRow = {
  id: string;
  kind: string;
  title: string;
  running: boolean;
  waiting?: boolean;
  now: string;
  on: boolean;
  onStop?: () => void;
  /** 置くセッションの節の鍵（sessionKeyOf）。アカウントを持たないものは null */
  session: string | null;
  /** その AI のテスト先（節がまだ並んでいないとき、そのテスト先の下に置く） */
  root?: string;
  /** echo のタブで動いているならそのタブ（タブの行がこの行を兼ねる） */
  tabId?: string;
  /** 今操作しているブラウザの借り主（別窓も同じ） */
  lease?: string;
  account?: string;
  device: string;
};

/** セッションの節の鍵。タブ・AI の行を同じ節にまとめる（main の identityKey と同じ形。テスト先のセッションはテスト先のフォルダを頭に付ける） */
export function sessionKeyOf(t: { account: string; device: string; fresh?: number; common?: boolean; root?: string }): string {
  const base = t.fresh ? `new-${t.fresh}@${t.device}` : t.common ? `common:${t.account}@${t.device}` : `${t.account}@${t.device}`;
  return t.root && !t.common ? `${t.root}|${base}` : base;
}

/** 節を指すときに main へ渡すもの（アカウント・端末・番号・共通・テスト先） */
const identityOf = (s: Session) => ({ account: s.account, device: s.device, ...(s.fresh ? { fresh: s.fresh } : {}), ...(s.common ? { common: true } : {}), ...(s.root ? { root: s.root } : {}) });

/** セッションごとにまとめる */
function sessionsOf(state: BrowserState): Session[] {
  const out: Session[] = [];
  for (const t of state.tabs) {
    if (t.favorite) continue;
    const key = sessionKeyOf(t);
    let s = out.find((x) => x.key === key);
    if (!s) {
      s = { key, account: t.account, device: t.device, ...(t.fresh ? { fresh: t.fresh } : {}), ...(t.login ? { login: true } : {}), ...(t.common ? { common: true } : {}), ...(t.root && !t.common ? { root: t.root } : {}), tabs: [] };
      out.push(s);
    }
    s.tabs.push(t);
  }
  // 残した新しいアカウント（タブを全部閉じても、ログインしていれば残る）はタブの無い節で。＋で前のログイン状態のまま開く
  for (const k of state.kept ?? []) {
    const key = sessionKeyOf({ account: '', device: k.device, fresh: k.fresh, root: k.root });
    if (!out.some((x) => x.key === key)) out.push({ key, account: '', device: k.device, fresh: k.fresh, ...(k.root ? { root: k.root } : {}), tabs: [] });
  }
  return out;
}

/** 名前の無いブラウザの呼び名。ログイン情報を選んであれば、そのアカウントを添える */
export function freshBrowserName(n: number, account?: string): string {
  return account ? t('ブラウザ {n}・{account}', { n, account }) : t('ブラウザ {n}', { n });
}

function sessionName(s: Session, accountLabelOf: (id: string) => string): string {
  if (s.common) return t('共通のブラウザ');
  if (s.aiOnly) return t('新しいブラウザ');
  if (s.fresh) return freshBrowserName(s.fresh, s.login ? accountLabelOf(s.account) : undefined);
  return t('{account}のブラウザ', { account: accountLabelOf(s.account) });
}

export function BrowserSide({
  panes,
  accountLabelOf,
  onTab,
  onTabClose,
  onTabMove,
  onSessionMove,
  onTabNew,
  onNewTab,
  tabless,
  onSessionRegister,
  onSessionRename,
  canRenameAccount,
  accountLabels,
  nameRequest,
  onSideMenu,
  ai,
  onAi,
  onAiClose,
  onUngroup,
  targetHead,
  targetOrder,
  foot,
  favorites,
  flow,
  nav,
  pageOn,
  currentRoot,
}: {
  panes: Array<{ id: PaneId; state: BrowserState }>;
  accountLabelOf: (id: string) => string;
  onTab: (id: string, pane: PaneId) => void;
  onTabClose: (id: string, pane: PaneId) => void;
  /** タブを並べ替える（id を target の前、after なら後ろへ。target が null なら節の最後へ）。無ければドラッグできない */
  onTabMove?: (id: string, target: string | null, after: boolean, pane: PaneId) => void;
  /** ブラウザ（節）ごと並べ替える。節はそのタブで指す（tabId の節を target の節の前、after なら後ろへ。null なら最後へ）。無ければドラッグできない */
  onSessionMove?: (tabId: string, target: string | null, after: boolean, pane: PaneId) => void;
  onTabNew: (pane: PaneId, identity: { account: string; device: string; fresh?: number; common?: boolean; root?: string }) => void;
  /** テスト先のまとまりの「＋ タブ」。root が null ならテスト先がまだ無い（共通のブラウザを開く） */
  onNewTab: (root: string | null, at: { x: number; y: number }) => void;
  /** タブを持たないテスト先か（アプリが対象）。「＋ タブ」を出さない */
  tabless?: (root: string) => boolean;
  /** 新しいセッションに名前を付けた: その名前でアカウントを足して保存する */
  onSessionRegister: (fresh: number, device: string, label: string, pane: PaneId) => void;
  /** アカウントの節の名前を打ち直した: そのアカウントの名前を変える（一度付けた名前も変えられる） */
  onSessionRename?: (account: string, label: string, pane: PaneId) => void;
  /** そのアカウントの名前を変えられるか（テスト先の設定に無い既定のアカウントは変えられない） */
  canRenameAccount?: (account: string) => boolean;
  /** いまあるアカウントの名前（同じ名前は付けさせない。付くと「○○のブラウザ」が 2 つ並んで見分けられない） */
  accountLabels?: string[];
  /** 右クリックの「名前を変える」: その欄のこの節の名前を打ち込ませる（seq は同じ節を続けて頼んだときの見分け） */
  nameRequest?: { account: string; device: string; fresh?: number; pane: PaneId; seq: number } | null;
  /** 右クリック: 節・タブならそのセッション、空いた所なら null（新しいタブ・新しいセッション。共通の節ならログイン状態を消すも） */
  onSideMenu: (at: { x: number; y: number }, target: { account: string; device: string; fresh?: number; common?: boolean; root?: string; tabId?: string } | null, pane: PaneId, root?: string) => void;
  /** AI の行（kind = 種類の名前、now = いまの操作、on = 本文に出している）。session の節のタブの下に出す */
  ai?: AiRow[];
  onAi?: (id: string) => void;
  onAiClose?: (id: string) => void;
  /** AI のタブグループを解く（AI の行が無いグループ = CLI・行を閉じた後。行があれば onAiClose が解く） */
  onUngroup?: (group: string, pane: PaneId, session: string) => void;
  /**
   * テスト先のまとまりの見出し（名前・⋯）。どのテスト先も同じ形のまとまりで並べ、その下にブラウザとタブを置く（#1346 段 5）。
   * front = 前に出しているタブのテスト先（緑の枠）。plus = 節の見出しを省いたときの ＋
   */
  targetHead?: (root: string, front: boolean, plus: ReactNode) => ReactNode;
  /** テスト先の並び（設定の「テスト先」と同じ順）。まとまりはこの順で並べ、前に出したタブで動かさない */
  targetOrder?: string[];
  /** 欄の一番下に残すもの（サインインの丸。テスト先が無ければテスト先を足す）。タブの並びだけが流れる */
  foot?: ReactNode;
  /** 欄の一番上に留めるもの（登録したテスト先のアイコン #1433）。タブの並びと一緒に流さない */
  favorites?: ReactNode;
  /** いま開いているテスト先の中身の一番上の段「変更の流れ」（リリース候補・PR・コミット）。その下がタブ・アカウント */
  flow?: ReactNode;
  /** いま開いているテスト先の中身の先頭に置く、本文に開くもの（遷移図・テスト） */
  nav?: ReactNode;
  /** 本文にページが見えているか。見えていなければタブを選んでいる見た目にしない */
  pageOn?: boolean;
  /** 前に出しているタブのテスト先のフォルダ（遷移図・会話・右の欄はこのテスト先のもの）。テスト先の無い節はこのまとまりに出す */
  currentRoot?: string | null;
}) {
  const split = panes.length > 1;
  // 名前を書いている節（どの欄の key か。左右の欄に同じ節があっても片方だけ）と、書きかけの名前
  const [naming, setNaming] = useState<{ key: string; pane: PaneId; text: string } | null>(null);
  const namingOf = (s: Session, pane: PaneId) => (naming?.key === s.key && naming.pane === pane ? naming : null);
  // ドラッグしているタブ（どの節か）と、落とす先（そのタブの前か後ろか。id が null なら節の最後）
  const [dragging, setDragging] = useState<{ id: string; pane: PaneId; session: string } | null>(null);
  const [dropAt, setDropAt] = useState<{ id: string | null; after: boolean } | null>(null);
  // ドラッグしているブラウザ（節）と、落とす先（その節の前か後ろか）
  const [movingSession, setMovingSession] = useState<{ key: string; pane: PaneId } | null>(null);
  const [sessionDrop, setSessionDrop] = useState<{ key: string; after: boolean } | null>(null);
  const endDrag = () => {
    setDragging(null);
    setDropAt(null);
    setMovingSession(null);
    setSessionDrop(null);
  };
  // 畳んだ AI のタブグループ（節の鍵 + グループ）
  const [folded, setFolded] = useState<Set<string>>(() => new Set());
  // 開いた「PR の確認」のまとまり（節の鍵。数が多いので、はじめは畳んでおく）
  const [reviewsOpen, setReviewsOpen] = useState<Set<string>>(() => new Set());
  const toggleReviews = (key: string) =>
    setReviewsOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const toggleFold = (key: string) =>
    setFolded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  // 節の名前（長ければ省く）と端末（省かない。同じアカウントを端末違いで開いたときに見分ける）
  const headName = (s: Session) => (
    <>
      <span className="bside-session-label">{sessionName(s, accountLabelOf)}</span>
      {/* ふつうは PC なので、違う端末のときだけ出す */}
      {s.device !== 'pc' && (
        <>
          <span className="bside-sep">·</span>
          <span className="bside-session-device">{isDevice(s.device) ? deviceLabel(s.device) : s.device}</span>
        </>
      )}
    </>
  );
  // 名前を変えられる節: 新しいブラウザ（付けた名前でアカウントを作る）と、名前を変えられるアカウントのブラウザ
  const renamable = (s: Session) => !s.common && !s.aiOnly && (!!s.fresh || (!!onSessionRename && !!s.account && (canRenameAccount?.(s.account) ?? false)));
  const startNaming = (s: Session, pane: PaneId) => setNaming({ key: s.key, pane, text: s.fresh ? '' : accountLabelOf(s.account) });
  // 書きかけの名前が、ほかのアカウントの名前と重なっているか（自分の今の名前はよい）
  const nameTaken = (s: Session, text: string) => text !== (s.fresh ? '' : accountLabelOf(s.account)) && (accountLabels ?? []).includes(text);
  // Enter で確定。空・同じ名前なら何もしない。重なっていれば確定させず、欄に印を出したまま
  const commitName = (s: Session, pane: PaneId, leaving = false) => {
    const text = namingOf(s, pane)?.text.trim() ?? '';
    if (text && nameTaken(s, text) && !leaving) return;
    setNaming(null);
    if (!text || nameTaken(s, text)) return;
    if (s.fresh) onSessionRegister(s.fresh, s.device, text, pane);
    else if (text !== accountLabelOf(s.account)) onSessionRename?.(s.account, text, pane);
  };
  // 右クリックの「名前を変える」が来たら、その欄のその節の名前を打ち込む状態にする
  useEffect(() => {
    if (!nameRequest) return;
    const key = sessionKeyOf({ ...nameRequest, ...(currentRoot ? { root: currentRoot } : {}) });
    const at = panes.find((p) => p.id === nameRequest.pane) ?? panes[0];
    const s = at && sessionsOf(at.state).find((x) => x.key === key);
    if (at && s && renamable(s)) startNaming(s, at.id);
    // 節の一覧が変わっても、頼まれたとき 1 回だけ
  }, [nameRequest?.seq]);
  const commons = panes.flatMap((p) => sessionsOf(p.state).filter((s) => s.common).map((s) => ({ s, pane: p.id })));
  // AI の行は、その節が最初に出るところに置く。どのペインにも節が無ければ、左のペインの終わりにタブの無い節を作る
  const shown = new Set(panes.flatMap((p) => sessionsOf(p.state).map((s) => s.key)));
  const aiRows = ai ?? [];
  // 本文に AI の画面を出している間は、タブを選んでいる見た目にしない（見えているタブの操作の行はタブそのもの）
  const aiOn = aiRows.some((x) => x.on && !x.onStop) || pageOn === false;
  const aiPlaced = new Set<string>();
  const orphans: Session[] = [];
  for (const x of aiRows) {
    if (x.session && shown.has(x.session)) continue;
    const key = x.session ?? `ai-new:${x.id}`;
    if (orphans.some((o) => o.key === key)) continue;
    orphans.push({ key, account: x.account ?? '', device: x.device, ...(x.root ? { root: x.root } : {}), ...(x.session ? {} : { aiOnly: true }), tabs: [] });
  }
  // echo のタブで動いている AI はタブの行に出す（別の行にしない）
  const tabIds = new Set(panes.flatMap((p) => p.state.tabs.map((t) => t.id)));
  // タブグループを持つ AI はグループの見出しが行を兼ねる（別の行にしない）
  const groupIds = new Set(panes.flatMap((p) => p.state.tabs.flatMap((t) => (t.favorite || !t.aiGroup ? [] : [t.aiGroup]))));
  const aiOfTab = (tabId: string, ai?: string) => aiRows.find((x) => x.tabId === tabId || (ai && x.id === ai));
  const aiOf = (s: Session) => {
    if (aiPlaced.has(s.key)) return [];
    aiPlaced.add(s.key);
    return aiRows.filter((x) => (x.session ?? `ai-new:${x.id}`) === s.key && !(x.tabId && tabIds.has(x.tabId)) && !groupIds.has(x.id));
  };
  const aiRow = (x: AiRow) => (
    <li key={x.id} className="bside-ai-item">
      <div className={`bside-tab ${x.on ? 'on' : ''}`}>
        <button type="button" role="tab" aria-selected={x.on} className="bside-tab-name" title={x.title} onClick={() => onAi?.(x.id)}>
          {(x.running || x.waiting) && <i className={`sdot ${x.waiting ? 'wait' : 'run'}`} />}
          <span className="bside-ai-kind">{x.kind}</span>
          <span className="bside-tab-title">{x.title}</span>
        </button>
        {x.running && x.onStop && (
          <button type="button" className="link bside-ai-stop" onClick={x.onStop}>
            {t('止める')}
          </button>
        )}
        {!x.running && !x.onStop && (
          <button type="button" className="bside-tab-close" aria-label={t('閉じる')} onClick={() => onAiClose?.(x.id)}>
            <svg width="10" height="10" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 3 L11 11 M11 3 L3 11" /></svg>
          </button>
        )}
      </div>
      {(x.running || x.onStop) && x.now && <span className="bside-ai-sub">{x.now}</span>}
    </li>
  );
  type Tab = BrowserState['tabs'][number];
  // 並べ替えを確かめる並び = main と同じ、その節のタブ全部（一覧に出さないお気に入りの常駐タブも含む。AI のグループのままのこともある）
  const allTabsOf = (s: Session, pane: PaneId) => panes.find((p) => p.id === pane)?.state.tabs.filter((t) => sessionKeyOf(t) === s.key) ?? s.tabs;
  // ブラウザ（節）の並べ替えを確かめる: main と同じ、そのペインのタブ全部から組んだ節の並びで
  // （一覧に出さないお気に入りだけの節も含める。共通のブラウザは位置を変えない）
  const planSession = (pane: PaneId, key: string, target: string, after: boolean) => {
    const p = panes.find((x) => x.id === pane);
    if (!p) return null;
    const list: Array<{ key: string; common: boolean; tabs: Tab[] }> = [];
    for (const tab of p.state.tabs) {
      const k = sessionKeyOf(tab);
      let s = list.find((x) => x.key === k);
      if (!s) list.push((s = { key: k, common: !!tab.common, tabs: [] }));
      s.tabs.push(tab);
    }
    return planSessionMove(list, key, target, after, (x) => x.common);
  };
  // タブ 1 行。inGroup = AI のタブグループの中（種類は見出しに出すので行には出さない）
  const tabItem = (tab: Tab, s: Session, pane: PaneId, inGroup: boolean) => {
    const x = aiOfTab(tab.id, tab.ai);
    // グループの中では、点は AI がいま操作しているタブだけ（いまの操作は見出しの下に 1 回）
    const aiNow = x && (x.tabId === tab.id || (!inGroup && x.lease && x.lease === tab.aiLease));
    // AI のタブは動かさない（その前後に落とせるかは planTabMove が番号で決める）
    const movable = !!onTabMove && !isAiTab(tab);
    // 同じ節（同じペイン）からのドラッグだけ落とせる
    const sameSession = !!dragging && dragging.pane === pane && dragging.session === s.key;
    const canDrop = sameSession && dragging.id !== tab.id;
    const mark = dropAt?.id === tab.id && canDrop ? (dropAt.after ? 'drop-after' : 'drop-before') : '';
    const row = (
      <div
        key={tab.id}
        className={`bside-tab ${tab.active && !aiOn ? 'on' : ''} ${dragging?.id === tab.id ? 'dragging' : ''} ${mark}`}
        draggable={movable}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('application/x-gnosis-echo-tab', tab.id);
          setDragging({ id: tab.id, pane, session: s.key });
        }}
        onDragEnd={endDrag}
        onDragOver={(e) => {
          // 同じ節のタブの上は、そのタブの前後か落とせないか（節の最後へ、にはしない）
          if (sameSession) e.stopPropagation();
          if (!canDrop || !dragging) {
            if (sameSession && dropAt) setDropAt(null);
            return;
          }
          const r = e.currentTarget.getBoundingClientRect();
          const after = e.clientY > r.top + r.height / 2;
          // main と同じ決まりで、動かせない位置（AI のタブの番号が変わる）には落とさせない
          if (!planTabMove(allTabsOf(s, pane), dragging.id, tab.id, after)) {
            if (dropAt) setDropAt(null);
            return;
          }
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          if (dropAt?.id !== tab.id || dropAt.after !== after) setDropAt({ id: tab.id, after });
        }}
        onDragLeave={(e) => {
          if (dropAt?.id === tab.id && !e.currentTarget.contains(e.relatedTarget as Node | null)) setDropAt(null);
        }}
        onDrop={(e) => {
          if (!canDrop || !dragging) return;
          e.stopPropagation();
          const r = e.currentTarget.getBoundingClientRect();
          const after = e.clientY > r.top + r.height / 2;
          if (!planTabMove(allTabsOf(s, pane), dragging.id, tab.id, after)) return endDrag();
          e.preventDefault();
          onTabMove?.(dragging.id, tab.id, after, pane);
          endDrag();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onSideMenu({ x: e.clientX, y: e.clientY }, { ...identityOf(s), tabId: tab.id }, pane);
        }}
        // ふつうのブラウザと同じく、ホイールクリック（中ボタン）でタブを閉じる。
        // 押した時点で既定の動き（自動スクロール）を止め、離した時点で閉じる
        onMouseDown={(e) => {
          if (e.button === 1) e.preventDefault();
        }}
        onAuxClick={(e) => {
          if (e.button !== 1) return;
          e.preventDefault();
          e.stopPropagation();
          onTabClose(tab.id, pane);
        }}
      >
        <button type="button" role="tab" aria-selected={tab.active && !aiOn} className="bside-tab-name" title={tab.url} onClick={() => onTab(tab.id, pane)}>
          {/* 印とアイコンは同じ幅の枠に入れる（読み込みのたびに題が左右に動かない） */}
          <span className="bside-tab-mark">
            {x && aiNow && (x.running || x.waiting) ? <i className={`sdot ${x.waiting ? 'wait' : 'run'}`} /> : !x && tab.loading ? <i className="sdot run" /> : <TabIcon tab={tab} />}
          </span>
          {x && !inGroup && <span className="bside-ai-kind">{x.kind}</span>}
          {/* PR 用のタブ（#732）: どのタブで PR を確かめているか分かるように番号を出す */}
          {tab.review && <span className="bside-review-mark" title={[t('PR の確認'), tab.review.title].filter(Boolean).join(' · ')}>{tab.review.label}</span>}
          <span className="bside-tab-title">{tab.title || tab.url || '…'}</span>
        </button>
        <button type="button" className="bside-tab-close" aria-label={t('タブを閉じる')} onClick={() => onTabClose(tab.id, pane)}>
          <svg width="10" height="10" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 3 L11 11 M11 3 L3 11" /></svg>
        </button>
      </div>
    );
    // AI が今操作しているタブだけ、下にいまの操作を 1 行（同じ仕事の別のアカウントのタブには出さない）
    return (
      <li key={tab.id} className={x && !inGroup ? 'bside-ai-item' : 'bside-tab-item'}>
        {row}
        {!inGroup && x?.running && aiNow && x.now && <span className="bside-ai-sub">{x.now}</span>}
      </li>
    );
  };
  // AI のタブグループ（見出し = AI の行、その下にタブ）
  const groupItem = (id: string, tabs: Tab[], s: Session, pane: PaneId) => {
    const x = aiRows.find((r) => r.id === id);
    const key = `${s.key}|${id}`;
    const open = !folded.has(key);
    const kind = x?.kind ?? cliGroupLabel(id) ?? 'AI';
    // AI がまだタブを握っている（tab.ai）間も動いている扱い（AI の行を渡していない欄でも × を出さない）
    const busy = (!!x && (x.running || !!x.waiting)) || tabs.some((tab) => tab.ai);
    const hasActive = tabs.some((tab) => tab.active) && !aiOn;
    return (
      <li key={`group:${id}`} className="bside-group">
        <div className={`bside-tab bside-group-head ${x?.on || (!open && hasActive) ? 'on' : ''}`}>
          <button type="button" className="bside-group-fold" aria-expanded={open} aria-label={open ? t('グループを畳む') : t('グループを開く')} onClick={() => toggleFold(key)}>
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d={open ? 'M2 3.5 L5 6.5 L8 3.5' : 'M3.5 2 L6.5 5 L3.5 8'} /></svg>
          </button>
          <button
            type="button"
            className="bside-tab-name"
            title={x?.title ?? kind}
            aria-current={x?.on || undefined}
            onClick={() => (x ? onAi?.(x.id) : toggleFold(key))}
          >
            {busy && <i className={`sdot ${x?.waiting ? 'wait' : 'run'}`} />}
            <span className="bside-group-kind">{kind}</span>
            {x && x.title !== kind && <span className="bside-tab-title">{x.title}</span>}
            {!open && <span className="bside-group-count">{tabs.length}</span>}
          </button>
          {x?.running && x.onStop && (
            <button type="button" className="link bside-ai-stop" onClick={x.onStop}>
              {t('止める')}
            </button>
          )}
          {!busy && (
            <button
              type="button"
              className="bside-tab-close"
              aria-label={t('グループを解く')}
              onClick={() => (x ? onAiClose?.(x.id) : onUngroup?.(id, pane, s.key))}
            >
              <svg width="10" height="10" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 3 L11 11 M11 3 L3 11" /></svg>
            </button>
          )}
        </div>
        {busy && x?.now && <span className="bside-ai-sub">{x.now}</span>}
        {open && <ul className="bside-group-tabs" role="tablist">{tabs.map((tab) => tabItem(tab, s, pane, true))}</ul>}
      </li>
    );
  };
  // PR の確認のタブのまとまり（見出しに枚数。畳んでいても、見ているタブと、AI が動いている・人を待っている印は見せる）
  const reviewsItem = (tabs: Tab[], s: Session, pane: PaneId) => {
    const key = `${pane}|${s.key}`;
    const open = reviewsOpen.has(key);
    const rows = tabs.map((tab) => aiOfTab(tab.id, tab.ai));
    const dot = rows.some((x) => x?.waiting) ? 'wait' : rows.some((x) => x?.running) ? 'run' : null;
    const visible = open ? tabs : tabs.filter((tab) => tab.active);
    return (
      <li key="reviews" className="bside-group bside-reviews">
        <div className="bside-tab bside-group-head">
          <button type="button" className="bside-reviews-toggle" aria-expanded={open} onClick={() => toggleReviews(key)}>
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d={open ? 'M2 3.5 L5 6.5 L8 3.5' : 'M3.5 2 L6.5 5 L3.5 8'} /></svg>
            {dot && <i className={`sdot ${dot}`} />}
            <span className="bside-review-mark">{t('PR の確認')}</span>
            <span className="bside-group-count">{tabs.length}</span>
          </button>
        </div>
        {visible.length > 0 && <ul className="bside-group-tabs" role="tablist">{visible.map((tab) => tabItem(tab, s, pane, false))}</ul>}
      </li>
    );
  };
  const plusButton = (s: Session, pane: PaneId) => (
    <button type="button" className="bside-plus" title={t('このブラウザで新しいタブ')} aria-label={t('このブラウザで新しいタブ')} onClick={() => onTabNew(pane, identityOf(s))}>
      <svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true"><path d="M7 2 L7 12 M2 7 L12 7" /></svg>
    </button>
  );
  /**
   * 節の見出しを省けるテスト先の、そのたった 1 つの節（省けなければ null）。前に出していないテスト先で、名前を付けていない既定のブラウザが 1 つだけのとき。
   * アカウントや端末を分けたもの・2 つ以上あるものは、どのブラウザのタブか分からなくなるので見出しを残す
   */
  const bareOf = (root: string): { s: Session; pane: PaneId } | null => {
    if (root === currentRoot || split) return null;
    const list = panes.flatMap((p) => sessionsOf(p.state).filter((s) => !s.common && s.root === root).map((s) => ({ s, pane: p.id })));
    const only = list.length === 1 ? list[0]! : null;
    return only && only.s.account === 'default' && !only.s.fresh && only.s.device === 'pc' && !namingOf(only.s, only.pane) ? only : null;
  };
  // 節 1 つ（見出し＋タブ）。共通のセッションは線の上、ほかは下の一覧
  const session = (s: Session, pane: PaneId, bare = false) => {
    const rows = aiOf(s);
    const items = groupTabs(s.tabs);
    // 節の点にはタブグループの AI も数える
    const busyRows = [...rows, ...aiRows.filter((x) => s.tabs.some((tab) => tab.aiGroup === x.id))];
    // 選択中のタブを持つアカウントは、節ごと緑の枠で囲む
    const selected = s.tabs.some((tab) => tab.active);
    // タブの無い所に落とすと節の最後へ
    const canDropEnd = !!dragging && dragging.pane === pane && dragging.session === s.key && !!planTabMove(allTabsOf(s, pane), dragging.id, null);
    // ブラウザ（節）ごと動かせるか・この節の前後に落とせるか（共通のブラウザ・AI だけの節は動かさない）
    const sessionMovable = !!onSessionMove && !s.common && !s.aiOnly && s.tabs.length > 0 && !namingOf(s, pane);
    // 打ち込んでいる名前がほかのアカウントと重なっているか。赤枠だけでは何が悪いか分からない（読み上げも「無効」としか伝わらない）ので、
    // 理由の文を欄の下に出し、aria-describedby で欄と結びつける
    const taken = !!namingOf(s, pane) && nameTaken(s, namingOf(s, pane)?.text.trim() ?? '');
    const errorId = `bside-name-error-${pane}-${s.key.replace(/[^\w-]/g, '_')}`;
    const sessionTarget = !!movingSession && movingSession.pane === pane && movingSession.key !== s.key && !s.common && !s.aiOnly && s.tabs.length > 0;
    const sessionAfter = (e: React.DragEvent) => {
      const r = e.currentTarget.getBoundingClientRect();
      return e.clientY > r.top + r.height / 2;
    };
    const sessionMark = sessionTarget && sessionDrop?.key === s.key ? (sessionDrop.after ? 'drop-after' : 'drop-before') : '';
    return (
    <section
      key={s.key}
      className={`bside-session ${s.common ? 'common' : ''} ${selected ? 'on' : ''} ${canDropEnd && dropAt?.id === null ? 'drop-end' : ''} ${movingSession?.key === s.key && movingSession.pane === pane ? 'dragging' : ''} ${sessionMark}`}
      data-pane={pane}
      onDragOver={(e) => {
        if (movingSession) {
          if (!sessionTarget) return;
          const after = sessionAfter(e);
          if (!planSession(pane, movingSession.key, s.key, after)) {
            if (sessionDrop) setSessionDrop(null);
            return;
          }
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          if (sessionDrop?.key !== s.key || sessionDrop.after !== after) setSessionDrop({ key: s.key, after });
          return;
        }
        if (!canDropEnd) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (dropAt?.id !== null) setDropAt({ id: null, after: true });
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        if (canDropEnd && dropAt?.id === null) setDropAt(null);
        if (sessionDrop?.key === s.key) setSessionDrop(null);
      }}
      onDrop={(e) => {
        if (movingSession) {
          if (!sessionTarget) return;
          const after = sessionAfter(e);
          const paneState = panes.find((p) => p.id === pane)?.state;
          const from = paneState && sessionsOf(paneState).find((x) => x.key === movingSession.key)?.tabs[0];
          const to = s.tabs[0];
          if (from && to && planSession(pane, movingSession.key, s.key, after)) {
            e.preventDefault();
            onSessionMove?.(from.id, to.id, after, pane);
          }
          endDrag();
          return;
        }
        if (!canDropEnd || !dragging) return;
        e.preventDefault();
        onTabMove?.(dragging.id, null, true, pane);
        endDrag();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (s.aiOnly) return;
        onSideMenu({ x: e.clientX, y: e.clientY }, identityOf(s), pane);
      }}
    >
      {!bare && <div
        className="bside-session-head"
        draggable={sessionMovable}
        onDragStart={(e) => {
          if (!sessionMovable) return;
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('application/x-gnosis-echo-session', s.key);
          setMovingSession({ key: s.key, pane });
        }}
        onDragEnd={endDrag}
      >
        <i className={`sdot ${busyRows.some((x) => x.waiting) ? 'wait' : selected ? 'ok' : busyRows.some((x) => x.running) ? 'run' : ''}`} />
        {namingOf(s, pane) ? (
          <input
            className={`bside-session-input ${taken ? 'taken' : ''}`}
            autoFocus
            value={namingOf(s, pane)?.text ?? ''}
            placeholder={t('アカウントの名前')}
            aria-label={t('アカウントの名前')}
            aria-invalid={taken}
            aria-describedby={taken ? errorId : undefined}
            onChange={(e) => setNaming({ key: s.key, pane, text: e.target.value })}
            onFocus={(e) => e.currentTarget.select()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) commitName(s, pane);
              if (e.key === 'Escape') setNaming(null);
            }}
            onBlur={() => commitName(s, pane, true)}
          />
        ) : renamable(s) ? (
          // title は長い名前の全体を読むために名前のまま。操作は aria-label と右クリックで伝える
          <button
            type="button"
            className="bside-session-name bside-session-rename"
            title={s.fresh ? t('名前を付けてアカウントとして保存') : sessionName(s, accountLabelOf)}
            aria-label={s.fresh ? t('名前を付けてアカウントとして保存') : t('{name}の名前を変える', { name: sessionName(s, accountLabelOf) })}
            onClick={() => startNaming(s, pane)}
          >
            {headName(s)}
          </button>
        ) : (
          <span className="bside-session-name" title={sessionName(s, accountLabelOf)}>
            {headName(s)}
          </span>
        )}
        {!s.aiOnly && plusButton(s, pane)}
      </div>}
      {taken && (
        <p id={errorId} className="bside-session-error" role="alert">
          {t('同じ名前のアカウントがあります')}
        </p>
      )}
      <ul className="bside-tabs" role="tablist" data-tutorial="popup">
        {items.map((item) => (item.kind === 'tab' ? tabItem(item.tab, s, pane, false) : item.kind === 'group' ? groupItem(item.id, item.tabs, s, pane) : null))}
        {rows.map(aiRow)}
        {/* PR の確認は AI の行よりも下（いつも一番下） */}
        {items.map((item) => (item.kind === 'reviews' ? reviewsItem(item.tabs, s, pane) : null))}
      </ul>
    </section>
    );
  };
  // 欄の上: 変更の流れ。本文に開くもの（遷移図・テスト …）はテスト先の見出しに置き、テスト先がまだ無いときだけここに出す
  const top = (hasGroups: boolean) => (
    <>
      {flow}
      {nav && !hasGroups && <nav className="bside-nav" aria-label={t('本文に開くもの')}>{nav}</nav>}
    </>
  );
  // そのテスト先（null = テスト先がまだ無い）のブラウザ。並べているときは左・右に分ける。
  // 前に出しているテスト先は、空の右も見出しを出す（右に開く入口）
  const sessionsIn = (root: string | null, bare = false) => {
    const front = root === (currentRoot ?? null);
    return panes.map((p) => {
      const list = sessionsOf(p.state).filter((s) => !s.common && (root === null || (s.root ? s.root === root : front)));
      // タブの無い AI の節は、その AI のテスト先の下に置く（テスト先を持たないものは前に出しているテスト先）
      const extra = p.id === panes[0]?.id ? orphans.filter((o) => root === null || (o.root ? o.root === root : front)) : [];
      if (!front && list.length === 0 && extra.length === 0) return null;
      return (
        <div
          key={p.id}
          className="bside-pane"
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            // 空いた所の右クリック: そのまとまりのテスト先のブラウザを開く（前に出しているテスト先でなければ、先に替える）
            onSideMenu({ x: e.clientX, y: e.clientY }, null, p.id, root ?? undefined);
          }}
        >
          {split && <div className="bside-pane-head">{p.id === 'a' ? t('左') : t('右')}</div>}
          {list.map((s) => session(s, p.id, bare))}
          {extra.map((s) => session(s, p.id))}
        </div>
      );
    });
  };
  // ブラウザのあるテスト先と、前に出しているタブのテスト先。並びは設定の「テスト先」の順（知らないものは後ろ）
  const roots = new Set<string>(currentRoot ? [currentRoot] : []);
  for (const p of panes) for (const s of sessionsOf(p.state)) if (!s.common && s.root) roots.add(s.root);
  for (const o of orphans) if (o.root && currentRoot) roots.add(o.root);
  const order = targetOrder ?? [];
  const rank = (r: string) => (order.indexOf(r) < 0 ? order.length : order.indexOf(r));
  const groups = [...roots].sort((x, y) => rank(x) - rank(y));
  // テスト先のまとまりの一番下の「＋ タブ」。カーソルを寄せたまとまりにだけ見せる（場所は空けておき、下の行を動かさない）
  const newTab = (root: string | null) => (
    <button
      type="button"
      className="bside-new"
      aria-haspopup={root ? 'menu' : undefined}
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        onNewTab(root, { x: r.left, y: r.bottom - 1 });
      }}
    >
      <svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true"><path d="M7 2 L7 12 M2 7 L12 7" /></svg>
      {t('タブ')}
    </button>
  );
  return (
    <nav className="bside" aria-label={t('ブラウザとタブ')}>
      {favorites}
      {/* 上に「変更の流れ・本文に開くもの」、その下にテスト先ごとのまとまり（どれも同じ形。＋ タブ はまとまりの下）、共通のブラウザ（テスト先をまたぐもの） */}
      <div
        className="bside-list"
        onContextMenu={(e) => {
          e.preventDefault();
          onSideMenu({ x: e.clientX, y: e.clientY }, null, panes[0]?.id ?? 'a');
        }}
      >
        {top(groups.length > 0)}
        {groups.length === 0
          ? <>{sessionsIn(null)}{commons.length === 0 && newTab(null)}</>
          : groups.map((root) => {
              const front = root === currentRoot;
              const bare = bareOf(root);
              return (
                <div key={root} className={`bside-target ${front ? 'on' : ''}`} role="group" aria-current={front ? 'true' : undefined}>
                  {targetHead?.(root, front, bare && plusButton(bare.s, bare.pane))}
                  {sessionsIn(root, !!bare)}
                  {!tabless?.(root) && newTab(root)}
                </div>
              );
            })}
        {commons.length > 0 && <div className="bside-commons">{commons.map(({ s, pane }) => session(s, pane))}</div>}
      </div>
      {foot && <div className="bside-foot">{foot}</div>}
    </nav>
  );
}
