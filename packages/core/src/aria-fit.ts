import { t } from './i18n';

/**
 * 画面の読み取り（Playwright の ariaSnapshot）を、AI に渡す上限の字数に収める（#1096）。
 *
 * 先頭から切ると、開いたメニュー・ダイアログが落ちる。これらはページの末尾（body の最後）に描かれることが多く、
 * 開くと裏の画面に aria-hidden が付く。AI 向けの読み取り（mode: 'ai'）は隠れた裏も印つきで出すが、裏には ref が無く触れない。
 * 実際に、裏の画面だけで上限を使い切り、末尾のメニューが渡らず、AI が「見えているのに押せない」と言った。
 *
 * 上限を超えたときだけ縮める（収まる読み取りは 1 字も変えない）。前に開いたメニュー・ダイアログが無ければ、今までどおり行の切れ目で先頭から。
 * 前に開いたものがあれば、順に:
 * 1. 読み上げから隠れた部分（[aria-hidden] の中）を 1 行にまとめる（開いたものの裏。ref が無く触れない）
 * 2. まだ超えるなら、開いているメニュー・ダイアログ・選択肢の一覧を丸ごと残し、残りの予算にページの先頭から入るだけ入れる
 * 3. それでも超えるなら（開いたものが巨大）、開いたものを行の切れ目で先頭から切る
 */

const LINE = /^(\s*)- ([a-z]+)(?: "(?:[^"\\]|\\.)*")?(.*)$/;
/** 前に出て操作を受けるもの。開いている間だけ読み取りに出る */
const POPUP = new Set(['dialog', 'alertdialog', 'menu', 'listbox']);

const indentOf = (l: string) => l.length - l.trimStart().length;

/** i 行目の要素の中身が終わる行（次の、同じか浅い字下げの行） */
function subtreeEnd(lines: string[], i: number): number {
  const d = indentOf(lines[i]);
  let j = i + 1;
  while (j < lines.length && indentOf(lines[j]) > d) j++;
  return j;
}

const hiddenLine = (l: string) => LINE.exec(l)?.[3].includes('[aria-hidden]') ?? false;

/** 各行の親の行（字下げで決まる。一番外は -1） */
function parentsOf(lines: string[]): number[] {
  const parent: number[] = [];
  const stack: number[] = [];
  lines.forEach((l, i) => {
    const d = indentOf(l);
    while (stack.length > 0 && indentOf(lines[stack[stack.length - 1]]) >= d) stack.pop();
    parent.push(stack.length > 0 ? stack[stack.length - 1] : -1);
    stack.push(i);
  });
  return parent;
}

/**
 * i 行目の要素の裏が隠れているか: その要素か、その親のどれかと並ぶ（同じ親の子の）隠れた部分が、要素より大きい。
 * メニュー・ダイアログが開くと、ページの本体（裏）に aria-hidden が付き、開いたものはその隣に描かれる。
 * 飾りのアイコンなどに付く小さな aria-hidden では、裏が隠れているとは言わない
 */
function coveredAt(lines: string[], parent: number[], i: number, end: number): boolean {
  const size = end - i;
  for (let node = i; node !== -1; node = parent[node]) {
    const p = parent[node];
    for (let j = p + 1; j < lines.length && (p === -1 || indentOf(lines[j]) > indentOf(lines[p])); j++) {
      if (j === node || parent[j] !== p || !hiddenLine(lines[j])) continue;
      if (subtreeEnd(lines, j) - j > size) return true;
    }
  }
  return false;
}

/**
 * 前に開いているメニュー・ダイアログ・選択肢の一覧（入れ子は外側だけ、隠れた部分の中は見ない）の [始め, 終わり)。
 * dialog・alertdialog はあれば前に出ているもの。menu・listbox は、いつも出ている案内（左のメニューなど）にも使われるので、
 * 中に入力の焦点（[active]）があるか、裏が隠れている（開いたものが前にある印）ときだけ数える
 */
function popupRanges(lines: string[]): Array<[number, number]> {
  const parent = parentsOf(lines);
  const out: Array<[number, number]> = [];
  for (let i = 0; i < lines.length; ) {
    const m = LINE.exec(lines[i]);
    if (!m) {
      i++;
      continue;
    }
    const end = subtreeEnd(lines, i);
    if (m[3].includes('[aria-hidden]')) {
      i = end;
      continue;
    }
    const front =
      m[2] === 'dialog' ||
      m[2] === 'alertdialog' ||
      (POPUP.has(m[2]) && (lines.slice(i, end).some((l) => /\[active\]/.test(l)) || coveredAt(lines, parent, i, end)));
    if (front) {
      out.push([i, end]);
      i = end;
    } else i++;
  }
  return out;
}

/** 開いているメニュー・ダイアログ・選択肢の一覧の中にある要素の ref */
export function popupRefs(aria: string): Set<string> {
  const lines = aria.split('\n');
  const refs = new Set<string>();
  for (const [a, b] of popupRanges(lines)) {
    for (let i = a; i < b; i++) {
      const ref = /\[ref=([a-z0-9]+)\]/i.exec(lines[i])?.[1];
      if (ref) refs.add(ref);
    }
  }
  return refs;
}

/** 隠れた部分の中身を 1 行にまとめる。at[元の行] = まとめた後の行（まとめて消えた行は -1） */
function foldHidden(lines: string[]): { lines: string[]; at: number[] } {
  const out: string[] = [];
  const at: number[] = new Array(lines.length).fill(-1);
  for (let i = 0; i < lines.length; ) {
    const m = LINE.exec(lines[i]);
    if (!m || !m[3].includes('[aria-hidden]')) {
      at[i] = out.length;
      out.push(lines[i++]);
      continue;
    }
    const end = subtreeEnd(lines, i);
    at[i] = out.length;
    out.push(lines[i]);
    if (end - i > 1) out.push(`${' '.repeat(indentOf(lines[i]) + 2)}- ${t('…（読み上げから隠れた部分 {n} 行を省略）', { n: end - i - 1 })}`);
    i = end;
  }
  return { lines: out, at };
}

/** 行の切れ目で、budget 字に入るだけ先頭から（1 行目から入らなければ字で切る） */
function head(lines: string[], budget: number): string {
  let n = 0;
  // 1 行目の前には改行が無い
  let size = -1;
  while (n < lines.length && size + 1 + lines[n].length <= budget) size += 1 + lines[n++].length;
  return n > 0 ? lines.slice(0, n).join('\n') : (lines[0] ?? '').slice(0, Math.max(0, budget));
}

export type FitAria = {
  text: string;
  /** 何かを省いた（呼び手が「省略した」と添える） */
  omitted: boolean;
};

export function fitAria(aria: string, max: number): FitAria {
  if (aria.length <= max) return { text: aria, omitted: false };
  const orig = aria.split('\n');
  // 開いたものは、まとめる前の画面で見分ける（まとめると隣の大きな隠れた部分が小さくなり、見分けが変わる）
  const found = popupRanges(orig);
  // 前に開いたものが無ければ今までどおり（隠れた部分の文言も、読める所までは残す）
  if (found.length === 0) return { text: head(orig, max), omitted: true };
  const { lines, at } = foldHidden(orig);
  const folded = lines.join('\n');
  if (folded.length <= max) return { text: folded, omitted: true };

  // 開いたものの始めと、その次の行は隠れた部分の外なので、まとめた後の行を引ける（開いたものの中の隠れた部分は縮んでいる）
  const after = (b: number) => (b < orig.length ? at[b] : lines.length);
  const ranges = found.map(([a, b]): [number, number] => [at[a], after(b)]);
  const popups = ranges.map(([a, b]) => lines.slice(a, b).join('\n')).join('\n');

  const inPopup = new Set<number>();
  for (const [a, b] of ranges) for (let i = a; i < b; i++) inPopup.add(i);
  const rest = lines.filter((_, i) => !inPopup.has(i));
  const mark = `- ${t('…（ここまでで省略。以下は開いているメニュー・ダイアログ）')}`;
  const budget = max - popups.length - mark.length - 2;
  if (budget <= 0) return { text: head(popups.split('\n'), max), omitted: true };
  const before = head(rest, budget);
  return { text: `${before ? `${before}\n` : ''}${mark}\n${popups}`, omitted: true };
}
