import { createHash } from 'node:crypto';
import { Role, type Step } from './schema';
import { t, tc } from './i18n';

/**
 * 探検の結果の形（ランナーの --map が流す「画面の状態」と「そこへ至る操作」）。
 *
 * 節は URL ではなく画面の状態（URL + 画面の読み取りの指紋）。メニューやモーダルが開いた状態も別の節。
 * 保存はしない: main が受け取って共有の遷移図（model.ts / model-explore.ts）と手元の情報（model-local.ts）に書き込む。
 * 指紋・押してはいけない語・ほぼ同じ画面の判定はここに置き、探検と遷移図の両方が使う。
 */

/** 画面にある操作できる要素。AI が「押してみる」対象の候補。 */
export type SiteMapControl = {
  /** button / link / tab / menuitem など（ARIA の role か、無ければタグから） */
  role: string;
  /** アクセシブルネーム。アイコンだけで名前が無いものは空 */
  name: string;
  /** 名前が無い・重複するときの指定に使う CSS セレクタ（data-testid / id / aria-label / 位置） */
  selector: string;
  /** リンクなら同じサイト内の href（パス） */
  href?: string;
  /** メニューなどを開くボタン（aria-haspopup / aria-expanded） */
  opens?: boolean;
  /** 画面の写しの上での位置（ページ全体の写しの左上基準の px）。「どこを押したか」を写しに描く用 */
  box?: { x: number; y: number; w: number; h: number };
};

export type SiteMapState = {
  id: string;
  url: string;
  /** URL のパス（同じ画面の見分けに使う） */
  path: string;
  title: string;
  /** 開始画面からの深さ（0 = 開始画面） */
  depth: number;
  fingerprint: string;
  /** 指紋の素材（fingerprintSource の全体。遷移図の画面の signature になる） */
  signature?: string;
  /** 画面の読み取り（先頭だけ。AI に見せる用） */
  ariaExcerpt: string;
  /** 画面の写し（JPEG の base64）。無ければ省略 */
  shot?: string;
  controls: SiteMapControl[];
  /**
   * 開始画面からこの状態へ至る操作の列（URL で直接開ける状態は空。メニュー・モーダルが開いた状態は
   * 親の URL を開いてから、この操作を順に行う）
   */
  via: Array<{ fromId: string; control: SiteMapControl }>;
  /**
   * 開始画面からこの状態へ至るステップの列（仕事が見つけた画面）。入力や作成を含む行き方は「押した要素の列」では
   * 持てないので、仕事が実際に通した手をそのまま持つ。名前の echo-test-<符号>- は辿り直す仕事の符号に置き換えて使う
   */
  viaSteps?: Step[];
  /** どこで見つけた状態か（無ければ探検） */
  origin?: { by: 'explore' | 'job'; jobId?: string; at: string };
  /** 行き方を辿り直して通らなかった（地図が古いかもしれない） */
  broken?: { at: string; jobId?: string; error: string };
  /** その時のクッキー・ストレージ（開発用。値は資格情報を含みうる） */
  storage: {
    cookies: Array<{ name: string; value: string; domain: string; path: string; expires: number; httpOnly: boolean; secure: boolean }>;
    localStorage: Record<string, string>;
    sessionStorage: Record<string, string>;
  };
};

export type SiteMapEdge = {
  from: string;
  to: string;
  control: SiteMapControl;
};

export type SiteMap = {
  version: 1;
  baseUrl: string;
  /** 写しの大きさ（要素の位置はこの座標系） */
  viewport?: { width: number; height: number };
  accountId: string;
  exploredAt: string;
  durationMs: number;
  /** 上限（深さ・時間・件数）で途中までになったか */
  partial: boolean;
  maxDepth: number;
  states: SiteMapState[];
  edges: SiteMapEdge[];
  /** 押さなかった要素とその理由（副作用のありそうな語を含む等）。見通しの説明用 */
  skipped: Array<{ stateId: string; control: SiteMapControl; reason: string }>;
};

/** 探検で押してはいけない要素の語（サーバに変更を起こしうる操作）。名前にこれらを含むものは押さない。 */
export const UNSAFE_CONTROL_WORDS =
  /削除|消去|消す|送信|保存|登録|作成|追加|新規|実行|開始|購入|支払|決済|ログアウト|サインアウト|退会|解除|停止|中止|アップロード|投稿|公開|承認|却下|リセット|変更|更新|編集|招待|delete|remove|submit|save|create|add|new|run|start|buy|pay|checkout|logout|sign ?out|upload|post|publish|approve|reject|reset|update|edit|invite/i;

export function isUnsafeControl(c: Pick<SiteMapControl, 'name' | 'role' | 'opens'>): boolean {
  // メニューを開くだけのボタン（aria-haspopup）は、名前に「追加」等があっても押して中を見る（中の項目は別に判定する）
  if (c.opens) return false;
  return UNSAFE_CONTROL_WORDS.test(c.name);
}

/**
 * 画面の読み取りから指紋を作る素材: 役割と名前の行だけを残し、数字を潰して並べ替える。
 * 行末の「:」（子要素があるしるし。空の一覧と中身のある一覧で付いたり消えたりする）と属性（[level=1] 等）は落とす。
 */
export function fingerprintSource(pathname: string, aria: string): string {
  const lines = aria
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^- (button|link|tab|menuitem|menu|dialog|heading|textbox|combobox|checkbox|radio|switch|navigation|main|banner|list|table|img)\b/.test(l))
    .map((l) => l.replace(/\d+/g, '#').replace(/\[.*?\]/g, '').replace(/:\s*$/, '').trim());
  const uniq = Array.from(new Set(lines)).sort();
  return `${pathname}\n${uniq.join('\n')}`;
}

/**
 * 2 つの画面の読み取りが「ほぼ同じ画面」か。同じパスで、役割と名前の行の重なり（Jaccard）が閾値以上。
 * テナントやフォルダを選んだだけで中身の名前が少し変わる画面（選択中の名前・件数）を 1 つの箱に畳むため。
 */
export function similarScreens(a: { path: string; source: string }, b: { path: string; source: string }, threshold = 0.85): boolean {
  if (a.path !== b.path) return false;
  const set = (s: string) => new Set(s.split('\n').slice(1).filter(Boolean));
  const x = set(a.source);
  const y = set(b.source);
  // メニュー・ダイアログ・見出しが違えば別の画面（開いても背景が残るので、重なりだけでは見分けられない）
  const marks = (s: Set<string>) =>
    [...s].filter((l) => /^- (dialog|menu|menuitem|heading)\b/.test(l)).sort().join('\n');
  if (marks(x) !== marks(y)) return false;
  if (x.size === 0 && y.size === 0) return true;
  let inter = 0;
  for (const l of x) if (y.has(l)) inter++;
  const union = x.size + y.size - inter;
  return union > 0 && inter / union >= threshold;
}

/** 地図を AI に見せる文にする（文字数の上限内で、浅い画面から）。地図が空なら空文字。 */
export function siteMapToText(map: SiteMap, budget = 20_000): string {
  if (map.states.length === 0) return '';
  const byId = new Map(map.states.map((s) => [s.id, s]));
  const states = [...map.states].sort((a, b) => a.depth - b.depth);
  const label = (s: SiteMapState) => `S${states.indexOf(s) + 1}`;
  // 名前があるものは role+name で指定できるので selector は出さない。名前が無いものだけ selector
  const ctrl = (c: SiteMapControl) =>
    `${c.role}${c.name ? tc('after', '「{name}」', { name: c.name }) : t('（名前なし）selector={selector}', { selector: c.selector })}${c.opens ? t('（開く）') : ''}`;
  // 同じ役割・名前の要素（フォルダごとの「メニューを開く」など）は 1 つにまとめて件数を添える
  const dedupe = (cs: SiteMapControl[]) => {
    const seen = new Map<string, { c: SiteMapControl; n: number }>();
    for (const c of cs) {
      const key = c.name ? `${c.role}|${c.name}` : `${c.role}|${c.selector}`;
      const hit = seen.get(key);
      if (hit) hit.n++;
      else seen.set(key, { c, n: 1 });
    }
    return [...seen.values()].map(({ c, n }) => `${ctrl(c)}${n > 1 ? `×${n}` : ''}`);
  };
  const lines: string[] = [
    t('探検日時: {at}', { at: map.exploredAt }) + (map.partial ? t('（上限で途中まで）') : '') + t('。画面 {n}、遷移 {e}。', { n: map.states.length, e: map.edges.length }),
    t('「S1」が開始画面。「行き方」はその画面に至る操作。「要素」はその画面で押せるもの（名前の無いものは selector で指定する。（開く）はメニュー等を開くボタン）。'),
  ];
  for (const s of states) {
    const via =
      s.via.length === 0
        ? s.depth === 0
          ? t('開始画面')
          : t('URL を直接開く')
        : s.via.map((v) => t('{from} の {control} を押す', { from: label(byId.get(v.fromId) ?? s), control: ctrl(v.control) })).join(' → ');
    // 行き先ごとに 1 本（同じ画面へ行く辺が何本もあっても最初の 1 つ）
    const outs = new Map<string, SiteMapEdge>();
    for (const e of map.edges) if (e.from === s.id && e.to !== s.id && !outs.has(e.to)) outs.set(e.to, e);
    const head = `\n## ${label(s)}${tc('after', '「{name}」', { name: s.title || t('（無題）') })} ${s.path}\n${t('行き方: {route}', { route: via })}`;
    const goes = outs.size
      ? `\n${t('ここから行ける: {list}', { list: [...outs.values()]
          .slice(0, 20)
          .map((e) => `${ctrl(e.control)} → ${label(byId.get(e.to) ?? s)}`)
          .join(t('、')) })}`
      : '';
    const controls = dedupe(s.controls).slice(0, 30).join(t('、'));
    const block = `${head}${goes}\n${t('要素: {list}', { list: controls || t('（なし）') })}`;
    if (lines.join('\n').length + block.length > budget) {
      lines.push(`\n${t('…（残り {n} 画面は省略）', { n: states.length - states.indexOf(s) })}`);
      break;
    }
    lines.push(block);
  }
  return lines.join('\n');
}

/** 一覧表示用の要約（写し・ストレージ・読み取りを除く）。 */
export function siteMapSummary(map: SiteMap): {
  exploredAt: string;
  durationMs: number;
  partial: boolean;
  states: number;
  edges: number;
  skipped: number;
  accountId: string;
} {
  return {
    exploredAt: map.exploredAt,
    durationMs: map.durationMs,
    partial: map.partial,
    states: map.states.length,
    edges: map.edges.length,
    skipped: map.skipped.length,
    accountId: map.accountId,
  };
}

// ---- 仕事（AI のループ）から地図を引く・足す ----

/** 地図の状態に付ける短い呼び名（S + id の先頭 6 文字）。仕事の途中で状態が増えても変わらない */
export function stateLabel(s: Pick<SiteMapState, 'id'>): string {
  return `S${s.id.slice(0, 6)}`;
}

/** 呼び名か id から状態を引く */
export function findStateByLabel(map: SiteMap, label: string): SiteMapState | null {
  const key = label.trim().replace(/^S/i, '').toLowerCase();
  if (!key) return null;
  return map.states.find((s) => s.id.toLowerCase() === key) ?? map.states.find((s) => s.id.toLowerCase().startsWith(key)) ?? null;
}

function kindOf(s: SiteMapState): string {
  if (/^\s*- dialog\b/m.test(s.ariaExcerpt)) return tc('kind', 'ダイアログ');
  if (/^\s*- menu\b|^\s+- menuitem\b/m.test(s.ariaExcerpt) && s.via.length > 0) return tc('kind', 'メニュー');
  return tc('kind', '画面');
}

/** 地図の索引（1 状態 1 行）。仕事の最初のメッセージに載せる。中身は map_screen で開かせる */
export function siteMapIndex(map: SiteMap): string {
  if (map.states.length === 0) return '';
  const states = [...map.states].sort((a, b) => a.depth - b.depth);
  const lines = [
    t('探検日時: {at}', { at: map.exploredAt }) + (map.partial ? t('（途中まで）') : '') + t('。画面 {n}。1 行 1 画面: 呼び名・種類・深さ・パス・題', { n: map.states.length }),
  ];
  for (const s of states) {
    const flags = [s.origin?.by === 'job' ? t('仕事で発見') : '', s.broken ? t('行き方が通らなかった') : ''].filter(Boolean).join(t('・'));
    lines.push(`- ${stateLabel(s)} ${kindOf(s)} ${t('深さ{d}', { d: s.depth })} ${s.path} ${t('「{name}」', { name: s.title || t('（無題）') })}${flags ? t('（{flags}）', { flags }) : ''}`);
  }
  return lines.join('\n');
}

function controlText(c: SiteMapControl): string {
  return `${c.role}${c.name ? tc('after', '「{name}」', { name: c.name }) : t('（名前なし）selector={selector}', { selector: c.selector })}${c.opens ? t('（開く）') : ''}`;
}

/** 状態の行き方を人と AI が読める文にする */
export function describeVia(map: SiteMap, s: SiteMapState): string {
  if (s.viaSteps && s.viaSteps.length > 0) return s.viaSteps.map((st, i) => `${i + 1}. ${st.describe}`).join('\n');
  if (s.via.length === 0) return s.depth === 0 ? t('開始画面') : t('URL を直接開く（{path}）', { path: s.path });
  const byId = new Map(map.states.map((x) => [x.id, x]));
  return s.via
    .map((v, i) => `${i + 1}. ${t('{from} で {control} を押す', { from: stateLabel(byId.get(v.fromId) ?? s), control: controlText(v.control) })}`)
    .join('\n');
}

/** 画面名・要素名・パスで状態を探す。当たった状態と、当たった要素の行 */
export function findStates(map: SiteMap, query: string, limit = 10): string {
  const words = query
    .toLowerCase()
    .split(/[\s　、,]+/)
    .filter(Boolean);
  if (words.length === 0) return t('探す言葉が空です');
  const hits: Array<{ s: SiteMapState; score: number; lines: string[] }> = [];
  for (const s of map.states) {
    const lines: string[] = [];
    let score = 0;
    const head = `${s.title} ${s.path}`.toLowerCase();
    for (const w of words) if (head.includes(w)) score += 3;
    for (const c of s.controls) {
      const hay = `${c.role} ${c.name} ${c.href ?? ''}`.toLowerCase();
      if (words.some((w) => hay.includes(w))) {
        score += 1;
        if (lines.length < 5) lines.push(controlText(c));
      }
    }
    if (score > 0) hits.push({ s, score, lines });
  }
  if (hits.length === 0) return t('「{query}」に当たる画面は地図にありません（地図に無い画面なら map_explore で探検させるか、自分で画面を見て進む）', { query });
  hits.sort((a, b) => b.score - a.score || a.s.depth - b.s.depth);
  return hits
    .slice(0, limit)
    .map((h) => `- ${stateLabel(h.s)} ${t('「{name}」', { name: h.s.title })} ${h.s.path}${h.lines.length ? `\n  ${t('要素: {list}', { list: h.lines.join(t('、')) })}` : ''}`)
    .join('\n');
}

/** 状態の詳細（行き方・ここから行ける画面・要素・読み取りの抜粋） */
export function stateDetail(map: SiteMap, s: SiteMapState, excerpt = 3_000): string {
  const byId = new Map(map.states.map((x) => [x.id, x]));
  const outs = new Map<string, SiteMapEdge>();
  for (const e of map.edges) if (e.from === s.id && e.to !== s.id && !outs.has(e.to)) outs.set(e.to, e);
  const goes = [...outs.values()]
    .slice(0, 30)
    .map((e) => `- ${controlText(e.control)} → ${stateLabel(byId.get(e.to) ?? s)}${tc('after', '「{name}」', { name: byId.get(e.to)?.title ?? '' })}`);
  const seen = new Set<string>();
  const controls: string[] = [];
  for (const c of s.controls) {
    const k = c.name ? `${c.role}|${c.name}` : `${c.role}|${c.selector}`;
    if (seen.has(k)) continue;
    seen.add(k);
    controls.push(controlText(c));
  }
  return [
    `# ${stateLabel(s)}${tc('after', '「{name}」', { name: s.title || t('（無題）') })} ${s.path}${t('（{kind}）', { kind: [kindOf(s), t('深さ{d}', { d: s.depth }), s.origin?.by === 'job' ? t('仕事で発見') : ''].filter(Boolean).join(t('・')) })}`,
    s.broken ? t('注意: {at} にこの行き方が通らなかった（{error}）。地図が古いかもしれない', { at: s.broken.at, error: s.broken.error }) : '',
    `## ${t('行き方')}\n${describeVia(map, s)}`,
    `## ${t('ここから行ける画面')}\n${goes.join('\n') || t('（地図には無い）')}`,
    `## ${t('押せる要素')}\n${controls.slice(0, 60).join(t('、')) || t('（なし）')}`,
    `## ${t('画面の読み取り（抜粋）')}\n${s.ariaExcerpt.slice(0, excerpt)}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** AI 向けの読み取り（ref・位置などの付記つき）を、探検の読み取りと同じ形に戻す（指紋を比べるため） */
export function plainAria(aiAria: string): string {
  return aiAria.replace(/ \[(?:ref|box|cursor|active)(?:=[^\]]*)?\]/g, '');
}

/** いまの画面が地図のどの状態か。指紋が同じか、ほぼ同じ画面なら返す */
export function matchState(map: SiteMap, pathname: string, aria: string, fingerprint: (src: string) => string): SiteMapState | null {
  const src = fingerprintSource(pathname, aria);
  const fp = fingerprint(src);
  const exact = map.states.find((s) => s.fingerprint === fp);
  if (exact) return exact;
  const here = { path: pathname, source: src };
  // 地図に残っている読み取りは抜粋なので、少し緩めに見る
  for (const s of map.states) {
    if (s.path !== pathname) continue;
    if (similarScreens({ path: s.path, source: fingerprintSource(s.path, s.ariaExcerpt) }, here, 0.7)) return s;
  }
  return null;
}

/** 行き方の中の作ったものの名前（echo-test-<符号>-）を、辿り直す仕事の符号に置き換える */
export function retokenSteps(steps: Step[], token: string): Step[] {
  const re = /echo-test-[A-Za-z0-9]+-/g;
  return steps.map((st) => JSON.parse(JSON.stringify(st).replace(re, `echo-test-${token}-`)) as Step);
}

/** 行き方に作成・入力が含まれるか（辿り直すと何かが作られるかもしれない） */
export function viaChangesState(steps: Step[]): boolean {
  return steps.some(
    (st) =>
      st.action === 'fill' ||
      st.action === 'upload' ||
      st.action === 'select' ||
      st.action === 'drag' ||
      st.action === 'draw' ||
      ((st.action === 'click' || st.action === 'press') && isUnsafeControl({ name: `${'name' in st ? st.name ?? '' : ''} ${st.describe}`, role: '' })),
  );
}

/** 地図の要素を押す手にする（名前があれば完全一致の role+名前、無ければ selector） */
export function controlStep(c: SiteMapControl): Step {
  const label = c.name ? t('「{name}」', { name: c.name }) : t('名前の無いボタン');
  if (c.name && (Role.options as readonly string[]).includes(c.role)) {
    return { action: 'click', describe: t('{label}を押す', { label }), role: c.role as Role, name: c.name, exact: true };
  }
  return { action: 'click', describe: t('{label}を押す', { label }), selector: c.selector };
}

/**
 * 開始画面からその状態へ行く手の列。仕事が見つけた状態は持っている手の列、探検の状態は
 * 起点（開始画面か、仕事の手の列を持つ状態）の行き方に、押した要素を足したもの。
 */
export function routeSteps(map: SiteMap, s: SiteMapState): Step[] {
  if (s.viaSteps && s.viaSteps.length > 0) return s.viaSteps;
  if (s.via.length === 0) return [{ action: 'goto', describe: t('{name} を開く', { name: s.path }), path: s.path }];
  const byId = new Map(map.states.map((x) => [x.id, x]));
  const base = byId.get(s.via[0].fromId);
  const head: Step[] =
    base && base.viaSteps && base.viaSteps.length > 0 ? base.viaSteps : [{ action: 'goto', describe: t('{name} を開く', { name: base?.path ?? '/' }), path: base?.path ?? '/' }];
  return [...head, ...s.via.map((v) => controlStep(v.control))];
}

/** 地図の状態を足す（同じ指紋のものがあれば足さない）。足したら true */
export function addStateToMap(map: SiteMap, state: SiteMapState): boolean {
  if (map.states.some((x) => x.id === state.id || x.fingerprint === state.fingerprint)) return false;
  map.states.push(state);
  return true;
}

/** 指紋の素材から指紋を作る（探検と同じ作り方: sha1 の先頭 16 文字） */
export function screenFingerprint(source: string): string {
  return createHash('sha1').update(source).digest('hex').slice(0, 16);
}

/** 探検の時間の上限を過ぎても終わらないとき、途中までを返して自分で終わるまでの猶予（ランナーの見張り）。アプリはこの後に強制で止める */
export const MAP_GRACE_MS = 60_000;
