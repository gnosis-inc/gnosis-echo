/**
 * スマホアプリ（Android）の画面の中身を、Web と同じ「役割と名前の行」と押せる要素に落とす（純粋）。
 * 入力は Appium（UiAutomator2）の getPageSource が返す XML（#1005）。
 *
 * Android では押せる要素（一覧の 1 行など）に名前が無く、文字は中の押せない子に載っていることが多い。
 * そのまま「役割＋名前」で探せるよう、押せる要素の名前は子孫の文字から合成する。
 * 出した行は fingerprintSource / similarScreens にそのまま渡せる（遷移図・探検を Web と同じ道に乗せる）。
 */
import type { SiteMapControl } from './site-map';

export type MobileNode = {
  /** クラスの最後の名前（Button / TextView / android.view.View なら View） */
  cls: string;
  /** パッケージ付きのクラス名（UiSelector の className に渡す） */
  className: string;
  /** 文字（入力欄なら打たれた値） */
  text: string;
  /** content-desc（アクセシビリティの説明。アイコンのボタンの名前になる） */
  desc: string;
  /** resource-id（パッケージ付きのまま） */
  id: string;
  clickable: boolean;
  checkable: boolean;
  checked: boolean;
  enabled: boolean;
  password: boolean;
  scrollable: boolean;
  heading: boolean;
  /** 画面の上での位置（px） */
  box?: { x: number; y: number; w: number; h: number };
  children: MobileNode[];
};

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : all;
    }
    return ENTITIES[e] ?? all;
  });
}

function parseBounds(s: string | undefined): MobileNode['box'] {
  const m = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(s ?? '');
  if (!m) return undefined;
  const [x1, y1, x2, y2] = m.slice(1).map(Number);
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/** getPageSource の XML を木に読む。見えていない要素（displayed="false"）とその子は落とす。読めなければ空の木 */
export function parseAndroidSource(xml: string): MobileNode {
  const root: MobileNode = { cls: 'hierarchy', className: 'hierarchy', text: '', desc: '', id: '', clickable: false, checkable: false, checked: false, enabled: true, password: false, scrollable: false, heading: false, children: [] };
  // 落とした要素の中は数えるだけ（閉じ tag で抜ける）
  const stack: Array<MobileNode | null> = [root];
  for (const m of xml.matchAll(/<(\/?)([\w.$-]+)((?:\s+[\w:-]+="[^"]*")*)\s*(\/?)>/g)) {
    const [, close, tag, rest, self] = m;
    if (tag === 'hierarchy' || tag === '?xml') continue;
    if (close) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const a: Record<string, string> = {};
    for (const x of rest.matchAll(/([\w:-]+)="([^"]*)"/g)) a[x[1]] = decode(x[2]);
    const parent = stack[stack.length - 1];
    const hidden = parent === null || a.displayed === 'false';
    const node: MobileNode | null = hidden
      ? null
      : {
          cls: (a.class || tag).split('.').pop() || tag,
          className: a.class || tag,
          text: a.text ?? '',
          desc: a['content-desc'] ?? '',
          id: a['resource-id'] ?? '',
          clickable: a.clickable === 'true' || a['long-clickable'] === 'true',
          checkable: a.checkable === 'true',
          checked: a.checked === 'true',
          enabled: a.enabled !== 'false',
          password: a.password === 'true',
          scrollable: a.scrollable === 'true',
          heading: a.heading === 'true',
          box: parseBounds(a.bounds),
          children: [],
        };
    if (node && parent) parent.children.push(node);
    if (!self) stack.push(node);
  }
  return root;
}

/** クラスから役割へ（ARIA の役割名にそろえる）。表に無いものは押せれば button、押せなければ役割なし */
const ROLE_BY_CLASS: Record<string, string> = {
  Button: 'button',
  ImageButton: 'button',
  FloatingActionButton: 'button',
  MaterialButton: 'button',
  EditText: 'textbox',
  AutoCompleteTextView: 'textbox',
  MultiAutoCompleteTextView: 'textbox',
  TextInputEditText: 'textbox',
  CheckBox: 'checkbox',
  CheckedTextView: 'checkbox',
  Switch: 'switch',
  SwitchCompat: 'switch',
  SwitchMaterial: 'switch',
  ToggleButton: 'switch',
  RadioButton: 'radio',
  SeekBar: 'slider',
  RatingBar: 'slider',
  Spinner: 'combobox',
  TabWidget: 'tablist',
  RecyclerView: 'list',
  ListView: 'list',
  GridView: 'list',
  ImageView: 'img',
};

/** 押せる・切り替えられる・打てる（操作の的になる）役割 */
const INTERACTIVE = new Set(['button', 'textbox', 'checkbox', 'switch', 'radio', 'slider', 'combobox', 'link', 'tab']);

/** 見出しは押せない・打てない要素にだけ付ける（見出しを兼ねるボタンや入力欄は操作の役割のまま。操作の候補から消さない） */
export function mobileRole(n: MobileNode): string | null {
  const byClass = ROLE_BY_CLASS[n.cls];
  if (byClass && byClass !== 'img' && byClass !== 'list') return byClass;
  if (n.checkable) return 'checkbox';
  if (n.clickable) return 'button';
  if (n.heading) return 'heading';
  return byClass ?? null;
}

const NAME_MAX = 80;

/** 文字が「値」の要素（入力欄・伏せ字の欄）。値は名前・行・探し方のどこにも出さない。password はクラスに関係なく見る */
function holdsValue(n: MobileNode): boolean {
  // 役割は見出しが先に勝つので、クラスでも見る（見出しの付いた入力欄の値も出さない）
  return n.password || ROLE_BY_CLASS[n.cls] === 'textbox' || mobileRole(n) === 'textbox';
}

/** 要素自身の文字（値の要素は空） */
function ownText(n: MobileNode): string {
  return holdsValue(n) ? '' : n.text.trim();
}

/** 名前の手がかり 1 つ。どの属性から来たかを持つ（探し方を属性に合わせる） */
type Clue = { by: 'desc' | 'text'; value: string; node: MobileNode };

/** 子孫の手がかり（押せる子孫の中は入れない。その子は自分の名前で別に出る）。名前の合成と探し方に使う */
function innerClues(n: MobileNode, out: Clue[] = []): Clue[] {
  for (const c of n.children) {
    const role = mobileRole(c);
    if (role && INTERACTIVE.has(role)) continue;
    if (c.desc.trim()) out.push({ by: 'desc', value: c.desc, node: c });
    else if (ownText(c)) out.push({ by: 'text', value: c.text, node: c });
    innerClues(c, out);
  }
  return out;
}

/** 要素の名前。説明 → 文字（値の要素は除く）→ 子孫の手がかりの順 */
export function mobileName(n: MobileNode): string {
  const role = mobileRole(n);
  if (n.desc.trim()) return clip(n.desc.trim());
  if (ownText(n)) return clip(ownText(n));
  if (role && INTERACTIVE.has(role)) return clip(Array.from(new Set(innerClues(n).map((c) => c.value.trim()))).join(' '));
  return '';
}

function clip(s: string): string {
  const one = s.replace(/\s+/g, ' ');
  return one.length > NAME_MAX ? `${one.slice(0, NAME_MAX - 1)}…` : one;
}

function quote(s: string): string {
  return JSON.stringify(s);
}

type Flat = { node: MobileNode; role: string | null; name: string };

/** 見えている要素を全部、木の順（UiSelector の instance と同じ数え方）で並べる */
function flatten(root: MobileNode): Flat[] {
  const out: Flat[] = [];
  const walk = (n: MobileNode) => {
    const role = mobileRole(n);
    out.push({ node: n, role, name: role ? mobileName(n) : '' });
    for (const c of n.children) walk(c);
  };
  for (const c of root.children) walk(c);
  return out;
}

/**
 * 画面の読み取り（Playwright の ariaSnapshot と同じ「- 役割 "名前"」の行）。
 * 押せる要素の中の文字は、その要素の名前に入ったので行に出さない（二重に数えない）。
 * 入力欄は値を出さない（伏せ字の欄の中身を AI や遷移図に渡さない）
 */
export function mobileAria(root: MobileNode): string {
  const lines: string[] = [];
  const walk = (n: MobileNode, depth: number, insideControl: boolean) => {
    const role = mobileRole(n);
    const interactive = !!role && INTERACTIVE.has(role);
    let next = depth;
    if (role && !(insideControl && !interactive)) {
      const name = mobileName(n);
      const text = role === 'img' || role === 'list' ? (name ? `- ${role} ${quote(name)}` : `- ${role}`) : `- ${role} ${quote(name)}`;
      const flags = [n.checkable ? `[checked=${n.checked}]` : '', n.enabled ? '' : '[disabled]'].filter(Boolean).join(' ');
      if (name || role === 'list' || interactive) lines.push(`${'  '.repeat(depth)}${text}${flags ? ` ${flags}` : ''}`);
      next = depth + 1;
    } else if (!role && !insideControl && (ownText(n) || n.desc.trim())) {
      // 役割の無い文字（TextView）。Web の地の文にあたる
      lines.push(`${'  '.repeat(depth)}- text ${quote(clip(n.desc.trim() || ownText(n)))}`);
    }
    for (const c of n.children) walk(c, next, insideControl || interactive);
  };
  for (const c of root.children) walk(c, 0, false);
  return lines.join('\n');
}

/** UiSelector の文字列の引数（" と \ を逃がす） */
function arg(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * 押せる要素の一覧（遷移図の controls・探検の候補）。selector は Appium の `android=` で始まる UiSelector。
 * 探し方は 設計 3.3 の順: resource-id → 説明 → 文字 → 子の手がかり（説明か文字か、来た属性で探す）。
 * 画面に 1 つだけの条件を先に選び、どれも重なるなら最初の条件に `.instance(n)`（その条件に合う要素の木の順の番号）を付ける。
 * 手がかりが何も無ければクラスと並び順。見えていない要素は数えていないので、隠れた同じ文字があると番号がずれうる（後の段で実機に当てて見る）。
 * 子の手がかりで探したときは子に当たり、押すと座標で親に届く（段 0 で確かめた）
 */
export function mobileControls(root: MobileNode): SiteMapControl[] {
  const all = flatten(root);
  // 条件ごとに、合う要素を木の順に並べる（UiSelector の instance と同じ数え方）
  const index = new Map<string, MobileNode[]>();
  const add = (key: string, n: MobileNode) => {
    const list = index.get(key);
    if (list) list.push(n);
    else index.set(key, [n]);
  };
  for (const { node: n } of all) {
    if (n.id) add(`resourceId(${arg(n.id)})`, n);
    if (n.desc) add(`description(${arg(n.desc)})`, n);
    // 値の要素の文字は探し方の候補にしないが、端末の text() は値の要素にも当たるので数えには入れる（重なり・番号を端末と合わせる）
    if (n.text) add(`text(${arg(n.text)})`, n);
    add(`className(${arg(n.className)})`, n);
  }
  const out: SiteMapControl[] = [];
  for (const f of all) {
    const n = f.node;
    if (!f.role || !INTERACTIVE.has(f.role) || !n.enabled) continue;
    const candidates: Array<{ key: string; target: MobileNode }> = [];
    if (n.id) candidates.push({ key: `resourceId(${arg(n.id)})`, target: n });
    if (n.desc) candidates.push({ key: `description(${arg(n.desc)})`, target: n });
    if (ownText(n)) candidates.push({ key: `text(${arg(n.text)})`, target: n });
    if (!holdsValue(n)) {
      for (const c of innerClues(n)) candidates.push({ key: c.by === 'desc' ? `description(${arg(c.value)})` : `text(${arg(c.value)})`, target: c.node });
    }
    // 手がかりが何も無いときだけクラスで探す（クラスが 1 つだけでも、同じクラスが 1 つ増えれば外れるので先には選ばない）
    if (candidates.length === 0) candidates.push({ key: `className(${arg(n.className)})`, target: n });
    const unique = candidates.find((c) => index.get(c.key)?.length === 1);
    let sel: string;
    if (unique) sel = unique.key;
    else {
      const first = candidates[0];
      sel = `${first.key}.instance(${Math.max(0, index.get(first.key)?.indexOf(first.target) ?? 0)})`;
    }
    out.push({ role: f.role, name: f.name, selector: `android=new UiSelector().${sel}`, ...(n.box ? { box: n.box } : {}) });
  }
  return out;
}
