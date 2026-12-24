// PR の大きさを見えるようにする（止めはしない）。.github/workflows/pr-size.yml が PR ごとに動かす。
//
//   - PR 本文の末尾に、テストと本番の行数の表を貼る（<!-- echo:size --> 〜 <!-- /echo:size --> の間だけ書き換え、人が書いた本文は触らない）
//   - 足した行のうち、コメントだけの行と空行の数も出す（中身の無い行で大きく見えていないか）
//   - 大きさのラベル size/XS 〜 size/XL を付け替える（テストと本番の足し引きの合計で決める。ロックファイル・文書は数えない）
//
// fork からの PR でも安全なように、PR のコードは checkout も実行もしない。差分は API で読み、
// このスクリプトは main 側のものが動く（ワークフローは pull_request_target）。
//
//   node scripts/pr-size.mjs <PR 番号>            GITHUB_TOKEN（か GH_TOKEN）・GITHUB_REPOSITORY で動かす
//   node scripts/pr-size.mjs <PR 番号> --dry-run  書き込まずに表とラベルを出すだけ
import { fileURLToPath } from 'node:url';

const START = '<!-- echo:size -->';
const END = '<!-- /echo:size -->';

// 大きさの区切り（CONTRIBUTING.md の「目安 400 行」と合わせる）
export const SIZES = [
  ['XS', 10],
  ['S', 100],
  ['M', 400],
  ['L', 1000],
  ['XL', Infinity],
];

/** test: テスト、prod: 本番、other: 数えないもの（ロックファイル・文書・素材） */
export function kindOf(path) {
  if (/(^|\/)package-lock\.json$|(^|\/)go\.sum$/.test(path)) return 'other';
  if (/^(docs|design)\//.test(path) || /\.(md|png|jpe?g|gif|svg|ico|icns)$/i.test(path)) return 'other';
  // __ で囲まれたフォルダと test/ tests/ e2e/ はテスト。素の fixtures/ は本番でも使うので数えない
  if (/(^|\/)(__tests__|__fixtures__|__snapshots__|test|tests|e2e)\//.test(path)) return 'test';
  if (/\.(test|spec|e2e)\.[cm]?[jt]sx?$|_test\.go$/.test(path)) return 'test';
  return 'prod';
}

// コメントの書き方（拡張子・ファイル名ごと）。line は行コメント、block は [始まり, 終わり]
const C_LIKE = { line: ['//'], block: ['/*', '*/'] };
const HASH = { line: ['#'] };
const COMMENTS = [
  [/\.([cm]?[jt]sx?|go|css|scss|java|kt|swift|c|h|cc|cpp|rs)$/i, C_LIKE],
  [/\.(ya?ml|sh|bash|zsh|py|rb|toml|ps1)$|(^|\/)(Makefile|Dockerfile|\.gitignore|\.gitattributes|\.npmrc)$/, HASH],
  [/\.(html?|vue|svelte|xml)$/i, { block: ['<!--', '-->'] }],
];

/**
 * patch（GitHub の差分の文字列）の足した行のうち、コメントだけの行と空行を数える。
 * ブロックコメントは、差分に写っている前後の行（文脈）からも続きを追う（hunk ごとにやり直す）。patch が無ければ null。
 */
export function noiseOf(filename, patch) {
  if (patch == null) return null;
  const style = COMMENTS.find(([re]) => re.test(filename))?.[1] ?? {};
  let comment = 0;
  let blank = 0;
  let inBlock = false;
  for (const raw of patch.split('\n')) {
    if (raw.startsWith('@@')) {
      inBlock = false;
      continue;
    }
    if (raw.startsWith('-') || raw.startsWith('\\')) continue;
    const added = raw.startsWith('+');
    // JSX の {/* … */} は波かっこを外して見る
    const line = raw.slice(1).trim().replace(/^\{(?=\/\*)/, '').replace(/(\*\/)\}$/, '$1');
    let isComment = false;
    // ブロックが閉じた後ろに中身が続く行（`*/ run();`・`/* 説明 */ run();`）は中身として数える
    const restAfterClose = (from) => {
      const end = line.indexOf(style.block[1], from);
      if (end < 0) return null;
      const rest = line.slice(end + style.block[1].length).trim();
      return rest && !style.line?.some((m) => rest.startsWith(m)) ? rest : '';
    };
    if (inBlock) {
      const rest = restAfterClose(0);
      if (rest !== null) inBlock = false;
      isComment = !rest;
    } else if (style.line?.some((m) => line.startsWith(m))) {
      isComment = true;
    } else if (style.block && line.startsWith(style.block[0])) {
      const rest = restAfterClose(style.block[0].length);
      inBlock = rest === null;
      isComment = !rest;
    }
    if (!added) continue;
    if (!line) blank++;
    else if (isComment) comment++;
  }
  return { comment, blank };
}

/** files: [{ filename, additions, deletions, patch? }]（GitHub の pulls/{n}/files の形） */
export function summarize(files) {
  const row = () => ({ files: 0, added: 0, deleted: 0, comment: 0, blank: 0, unknown: 0 });
  const rows = { test: row(), prod: row(), other: row() };
  for (const f of files) {
    const r = rows[kindOf(f.filename)];
    r.files++;
    r.added += f.additions;
    r.deleted += f.deletions;
    const noise = f.additions ? noiseOf(f.filename, f.patch) : { comment: 0, blank: 0 };
    if (noise) {
      r.comment += noise.comment;
      r.blank += noise.blank;
    } else r.unknown++;
  }
  const counted = rows.test.added + rows.test.deleted + rows.prod.added + rows.prod.deleted;
  const size = SIZES.find(([, max]) => counted <= max)[0];
  return { rows, counted, size };
}

export function table({ rows, counted, size }) {
  const line = (label, r) =>
    `| ${label} | ${r.files} | +${r.added} | −${r.deleted} | ${r.added - r.deleted >= 0 ? '+' : '−'}${Math.abs(r.added - r.deleted)} | ${r.comment}${r.unknown ? '?' : ''} | ${r.blank}${r.unknown ? '?' : ''} |`;
  const comment = rows.test.comment + rows.prod.comment;
  const blank = rows.test.blank + rows.prod.blank;
  const unknown = rows.test.unknown + rows.prod.unknown + rows.other.unknown;
  return [
    START,
    `<!-- 自動で書き換わります。手で直さないでください / Generated; do not edit -->`,
    `**大きさ / Size: ${size}**（テスト＋本番の変更 ${counted} 行 / ${counted} lines changed in tests and code）`,
    '',
    `テスト＋本番で足した行のうち、コメントだけの行 ${comment}・空行 ${blank} / of the added lines, ${comment} comment-only and ${blank} blank`,
    '',
    '| | Files | Added | Deleted | Net | Comment | Blank |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    line('Test', rows.test),
    line('Prod', rows.prod),
    ...(rows.other.files ? [line('Other', rows.other)] : []),
    ...(unknown ? ['', `? 差分が大きく中身を数えられないファイルが ${unknown} 件あります / ${unknown} file(s) too large to inspect`] : []),
    END,
  ].join('\n');
}

/** 本文の印の間だけ差し替える。印が無ければ末尾に足す（一番上は人が書く概要）。印はその行だけで書かれているものに限る（本文中で印の話をしても取り違えない） */
const BLOCK = /^<!-- echo:size -->[ \t]*\r?$[\s\S]*?^<!-- \/echo:size -->[ \t]*\r?$/m;

export function withTable(body, block) {
  const text = body ?? '';
  if (BLOCK.test(text)) return text.replace(BLOCK, () => block);
  return text ? `${text.trimEnd()}\n\n${block}` : block;
}

async function main() {
  const number = Number(process.argv[2]);
  const dry = process.argv.includes('--dry-run');
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (!number || !repo || !token) {
    console.error('使い方: GITHUB_TOKEN=… GITHUB_REPOSITORY=owner/repo node scripts/pr-size.mjs <PR 番号> [--dry-run]');
    process.exit(2);
  }
  const api = async (path, init = {}) => {
    const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', ...init.headers },
    });
    if (!res.ok && res.status !== 422) throw new Error(`${init.method ?? 'GET'} ${path}: ${res.status} ${await res.text()}`);
    return res.status === 204 ? null : res.json();
  };

  const files = [];
  for (let page = 1; ; page++) {
    const got = await api(`/pulls/${number}/files?per_page=100&page=${page}`);
    files.push(...got);
    if (got.length < 100) break;
  }
  const summary = summarize(files);
  const block = table(summary);
  console.log(block);
  if (dry) return;

  const pr = await api(`/pulls/${number}`);
  const body = withTable(pr.body, block);
  if (body !== (pr.body ?? '')) await api(`/pulls/${number}`, { method: 'PATCH', body: JSON.stringify({ body }) });

  const want = `size/${summary.size}`;
  const have = pr.labels.map((l) => l.name);
  for (const name of have) if (name.startsWith('size/') && name !== want) await api(`/issues/${number}/labels/${encodeURIComponent(name)}`, { method: 'DELETE' });
  if (!have.includes(want)) {
    // 無ければ作る（有れば 422 が返るだけ）
    await api('/labels', { method: 'POST', body: JSON.stringify({ name: want, color: 'ededed', description: 'テスト＋本番の変更行数 / lines changed in tests and code' }) });
    await api(`/issues/${number}/labels`, { method: 'POST', body: JSON.stringify({ labels: [want] }) });
  }
}

if (import.meta.url && process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    // 見えるようにするだけなので、失敗しても PR は止めない
    console.log(`::warning::PR の大きさを書けませんでした: ${e.message}`);
  });
}
