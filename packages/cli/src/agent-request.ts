import { execFileSync } from 'node:child_process';
import { redactSecretText } from '@gnosis-echo/core';
import { t } from './i18n';

/**
 * `agent send` の依頼を、echo の AI が推測せずに確かめられる形にする。
 *
 * - REQUEST_GUIDE / REQUEST_TEMPLATE: 頼む側の LLM（Claude Code など）が読む書き方（agent-context・help・docs）
 * - workContext: 頼んだ場所の git から、開発中の変更（ブランチ・最新のコミット・既定のブランチから変えたファイル）を
 *   依頼文に添える。echo の AI が「何を変えたから何を見ればよいか」を自分で決められるように（--no-context で添えない）
 * 曖昧な依頼のまま推測で違う所を確かめると、「違った」「確かめられなかった」が返って誰の得にもならない。
 * 添えたものは依頼文と同じく AI の接続先に届く（中身は送らない。ブランチ名・コミットの件名・ファイル名だけ）
 */

/** 依頼に書くこと（頼む側の LLM 向け。上から順に大事） */
export const REQUEST_GUIDE: string[] = [
  t('確かめたいこと: 何を変えたか・作ったかと、何を確かめたいか（1〜2 文）'),
  t('どこで: 画面の URL かパスと、そこへのたどり方（メニューの名前など）'),
  t('誰として: アカウント（accounts の id）と、要る権限'),
  t('前提とデータ: 先に要る状態と使う値。足りなければ作ってよいか（作るものの名前は echo-test- で始める）'),
  t('手順: 何をどの順でするか'),
  t('期待する結果: 何が見えれば・どう変われば期待どおりか。文言・件数・URL など画面で確かめられる形で。前後で変わるものは前の値も'),
  t('しないこと: 押さないもの・触らないデータ・外へ届く操作（送信・削除など）をしてよいか'),
];

/** 依頼の手本（agent send --file request.md） */
export const REQUEST_TEMPLATE = t(`確かめたいこと: 案件の一覧の絞り込みに「担当者」を足した。絞り込みが効くか
どこで: /items（ログイン後の左のメニュー「案件」）
誰として: admin
前提とデータ: 担当者が違う案件が 2 件以上ある。無ければ echo-test- で始まる名前で 2 件作ってよい
手順: 絞り込みを開き、担当者に「佐藤」を選ぶ。そのあと絞り込みを外す
期待する結果: 一覧が担当者「佐藤」の案件だけになり、上の件数の表示も同じ数に減る。外すと元の件数に戻る
しないこと: 既存の案件を消さない・メールを送らない`);

/** これより短い依頼には、書き方を stderr で知らせる（止めはしない） */
export const SHORT_REQUEST = 60;

/**
 * 頼んだ場所の git を読むだけ。リポジトリの設定が手元のプログラムを動かす入口（fsmonitor・外部 diff・フック）は切り、
 * 書き込み（index の更新）もしない
 */
// 属性は空の木から読む（作業フォルダの .gitattributes の filter.<名前>.clean / process で外のプログラムを動かさない）。
// --attr-source を知らない古い git は失敗し、何も添えない（安全な側に倒れる）
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const SAFE_GIT = [`--attr-source=${EMPTY_TREE}`, '-c', 'submodule.recurse=false', '-c', 'diff.ignoreSubmodules=all', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'diff.external=', '--no-optional-locks'];
/** 出力そのまま（status の行頭の空白は意味があるので削らない）。失敗は null */
const gitRaw = (cwd: string, args: string[]): string | null => {
  try {
    return execFileSync('git', [...SAFE_GIT, ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
      env: { ...process.env, GIT_EXTERNAL_DIFF: '', GIT_PAGER: 'cat', GIT_TERMINAL_PROMPT: '0' },
    });
  } catch {
    return null;
  }
};
const git = (cwd: string, args: string[]): string | null => gitRaw(cwd, args)?.trim() ?? null;

/**
 * 設定にある filter の clean / smudge / process を空にする -c（status が中身を比べるときに外のプログラムを動かさない）。
 * --attr-source は作業フォルダの .gitattributes しか止めず、.git/info/attributes の filter= は効いてしまうので、こちらで止める。
 * 設定を読めなければ null（status を読まない）
 */
function filterBlanks(cwd: string): string[] | null {
  const raw = gitRaw(cwd, ['config', '--name-only', '--get-regexp', '^filter\\.']);
  if (raw === null) {
    // 該当が無いと終了コード 1 で null になる。設定そのものが読めるかで分ける
    return gitRaw(cwd, ['config', '--list']) === null ? null : [];
  }
  const names = new Set<string>();
  for (const key of raw.split('\n')) {
    const m = /^filter\.(.+)\.[^.]+$/.exec(key.trim());
    if (m) names.add(m[1]!);
  }
  return [...names].flatMap((n) => ['-c', `filter.${n}.clean=`, '-c', `filter.${n}.smudge=`, '-c', `filter.${n}.process=`]);
}

/** status --porcelain -z の名前（NUL 区切りの「XY パス」。名前の変更・複製は次の欄が元の名前なので飛ばす） */
export function porcelainPaths(raw: string): string[] {
  const out: string[] = [];
  const parts = raw.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i]!;
    if (e.length < 4) continue;
    out.push(e.slice(3));
    if (/[RC]/.test(e.slice(0, 2))) i++;
  }
  return out;
}

/** 既定のブランチ（origin/HEAD → origin/main → origin/master → main → master のうち、あるもの） */
function defaultBranch(cwd: string): string | null {
  const head = git(cwd, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  if (head) return head;
  for (const b of ['origin/main', 'origin/master', 'main', 'master']) if (git(cwd, ['rev-parse', '--verify', '--quiet', b])) return b;
  return null;
}

/**
 * 頼んだ場所の git から、開発中の変更を依頼に添える文にする。git の外・読めなければ null。
 * パスはリポジトリからの相対だけ（手元の絶対パスは出さない）。ファイルは max 件まで
 */
export function workContext(cwd: string, max = 40): string | null {
  if (git(cwd, ['rev-parse', '--is-inside-work-tree']) !== 'true') return null;
  const branch = git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']) ?? '';
  const subject = git(cwd, ['log', '-1', '--format=%s']) ?? '';
  const base = defaultBranch(cwd);
  const mergeBase = base ? git(cwd, ['merge-base', base, 'HEAD']) : null;
  const ahead = mergeBase ? git(cwd, ['rev-list', '--count', `${mergeBase}..HEAD`]) : null;
  const files = new Set<string>();
  if (mergeBase) for (const f of (git(cwd, ['diff', '--no-ext-diff', '--no-textconv', '--name-only', `${mergeBase}..HEAD`]) ?? '').split('\n')) if (f) files.add(f);
  // 未コミット（足しただけのファイルも）
  const blanks = filterBlanks(cwd);
  // サブモジュールの中には入らない（その中の設定の filter は上の blanks では空にならない）
  if (blanks) for (const f of porcelainPaths(gitRaw(cwd, [...blanks, 'status', '--porcelain', '-z', '--untracked-files=all', '--ignore-submodules=all']) ?? '')) files.add(f);
  const list = [...files];
  const lines = [t('# 開発中の変更（gnosis-echo が依頼に添えた。頼んだ場所の git から）')];
  lines.push(
    base && ahead !== null
      ? t('ブランチ: {branch}（{base} から {n} コミット）', { branch, base: base.replace(/^origin\//, ''), n: ahead })
      : t('ブランチ: {branch}', { branch }),
  );
  if (subject) lines.push(t('最新のコミット: {subject}', { subject }));
  if (list.length === 0) lines.push(t('変えたファイル: なし'));
  else {
    lines.push(t('変えたファイル（{base}との差と未コミット、{n} 件）:', { base: base ? base.replace(/^origin\//, '') + ' ' : '', n: list.length }));
    for (const f of list.slice(0, max)) lines.push(`- ${f}`);
    if (list.length > max) lines.push(t('- ほか {n} 件', { n: list.length - max }));
  }
  // コミットの件名・ファイル名に紛れたトークン（JWT）は AI へ送らない
  return redactSecretText(lines.join('\n'));
}
