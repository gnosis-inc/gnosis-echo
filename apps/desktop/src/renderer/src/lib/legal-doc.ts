/**
 * 利用規約・プライバシーポリシー（packages/core/legal/*.md）を、画面で描くための塊に分ける。
 * 本文で使う Markdown（見出し・段落・番号と点の箇条書きと 1 段の入れ子・表・行末 \ の改行）だけを読む。
 * innerHTML を使わず React の要素で描くため、HTML には変換しない。
 */

export type LegalItem = { text: string; children: LegalItem[] };

export type LegalBlock =
  | { kind: 'h1' | 'h2'; text: string }
  | { kind: 'p'; lines: string[] }
  | { kind: 'ol' | 'ul'; items: LegalItem[] }
  | { kind: 'table'; head: string[]; rows: string[][] };

export type LegalDoc = { title: string; version: string; blocks: LegalBlock[] };

const LIST = /^(\s*)(?:(\d+)\.|-)\s+(.*)$/;

export function parseLegalDoc(src: string): LegalDoc {
  src = src.replace(/\r\n/g, '\n');
  const fm = /^---\n([\s\S]*?)\n---\n?/.exec(src);
  const meta: Record<string, string> = {};
  if (fm) {
    for (const line of fm[1]!.split('\n')) {
      const i = line.indexOf(':');
      if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    src = src.slice(fm[0].length);
  }
  const blocks: LegalBlock[] = [];
  for (const chunk of src.split(/\n\s*\n/)) {
    const lines = chunk.split('\n').filter((l) => l.trim() !== '');
    if (lines.length === 0) continue;
    const first = lines[0]!;
    if (/^#\s/.test(first)) blocks.push({ kind: 'h1', text: first.replace(/^#\s+/, '') });
    else if (/^##\s/.test(first)) blocks.push({ kind: 'h2', text: first.replace(/^##\s+/, '') });
    else if (first.trimStart().startsWith('|')) blocks.push(table(lines));
    else if (LIST.test(first)) blocks.push(list(lines));
    else blocks.push({ kind: 'p', lines: lines.map((l) => l.replace(/\\$/, '').trim()) });
  }
  return { title: meta.title ?? '', version: meta.version ?? '', blocks };
}

function cells(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
}

function table(lines: string[]): LegalBlock {
  const [head, , ...rows] = lines;
  return { kind: 'table', head: cells(head!), rows: rows.map(cells) };
}

function list(lines: string[]): LegalBlock {
  const ordered = /^\s*\d+\./.test(lines[0]!);
  const items: LegalItem[] = [];
  for (const line of lines) {
    const m = LIST.exec(line);
    if (!m) {
      // 項目の続きの行
      const last = items.at(-1);
      if (last) (last.children.at(-1) ?? last).text += line.trim();
      continue;
    }
    const item = { text: m[3]!, children: [] };
    if (m[1]!.length >= 2 && items.length > 0) items.at(-1)!.children.push(item);
    else items.push(item);
  }
  return { kind: ordered ? 'ol' : 'ul', items };
}
