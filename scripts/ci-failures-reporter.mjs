// node --test の報告器。落ちたテストの名前とファイルを ECHO_CI_FAILURES のファイルに 1 行ずつ足す（#916）。
// scripts/ci.mjs が NODE_OPTIONS でいつもの spec と並べて付ける。画面には何も出さない（出すのは spec）。
// ECHO_CI_ROOT はテストで題材の置き場を根元にするためのもの（ふだんはリポジトリ）。
// 1 回の CI でワークスペースごとに何度も node --test が動くので、上書きせず足していく。
// 中のテストが落ちて「子が落ちた」で落ちる入れ物（describe）は数えない。リポジトリの外（一時フォルダの題材）も数えない。
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 報告の 1 件から、書き出す行（数えないものは null） */
export function failureLine(data, root = ROOT) {
  if (data?.details?.error?.failureType === 'subtestsFailed') return null;
  const abs = data?.file ? path.resolve(data.file) : '';
  const file = abs ? path.relative(root, abs).split(path.sep).join('/') : '';
  if (!file || file.startsWith('..') || path.isAbsolute(file)) return null;
  // ファイルごと落ちた（読み込めない等）ときは名前がファイルの絶対パスになるので、相対にそろえる
  const name = data.name && path.resolve(data.name) === abs ? file : String(data.name ?? '');
  return JSON.stringify({ name, file });
}

export default async function* reporter(source) {
  const out = process.env.ECHO_CI_FAILURES;
  for await (const ev of source) {
    if (!out || ev.type !== 'test:fail') continue;
    const line = failureLine(ev.data, process.env.ECHO_CI_ROOT || ROOT);
    if (line) appendFileSync(out, `${line}\n`);
  }
}
