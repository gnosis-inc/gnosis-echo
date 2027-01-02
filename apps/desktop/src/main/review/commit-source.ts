import { attachPatches, git, parseChangeReference, parseNameStatus, validateRangeRef } from './range.ts';
import { findProjectRepository } from './remote.ts';
import { changeUrl, rangeChangeUrl } from './github.ts';
import { t } from '../i18n.ts';
import type { ReviewPr } from './types.ts';

const SHA = /^[a-f0-9]{40}$/;
/** 空の木（最初のコミットには親が無いので、これと比べる） */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
/** 取り込み先の候補（上から順に。origin/HEAD はリモートの既定のブランチ） */
const BASE_REFS = ['refs/remotes/origin/HEAD', 'origin/main', 'origin/master', 'origin/develop', 'main', 'master', 'develop'];
/** origin 以外の remote（upstream など）の既定のブランチも、origin の次に候補へ */
async function baseCandidates(root: string): Promise<string[]> {
  const remotes = (await git(root, ['remote'], [128])).split('\n').map((s) => s.trim()).filter((r) => r && r !== 'origin' && /^[\w.-]+$/.test(r));
  const others = remotes.flatMap((r) => [`refs/remotes/${r}/HEAD`, `${r}/main`, `${r}/master`, `${r}/develop`]);
  return [...BASE_REFS.slice(0, 4), ...others, ...BASE_REFS.slice(4)];
}

/**
 * コミットの題。GitHub・GitLab のマージコミットは件名が「Merge pull request #12 from …」「Merge branch 'x' into 'main'」で
 * 何の変更か分からないので、本文の 1 行目（PR / MR の題）に番号を添える（「題 (#12)」。スカッシュマージの件名と同じ形）
 */
export function commitTitle(subject: string, body: string): string {
  const s = subject.trim();
  const lines = body.split('\n').map((l) => l.trim()).filter(Boolean);
  const github = /^Merge pull request #(\d+) from \S+$/.exec(s);
  if (github && lines[0]) return `${lines[0]} (#${github[1]})`;
  if (/^Merge branch '[^']+' into '[^']+'$/.test(s)) {
    const mr = lines.map((l) => /^See merge request \S*!(\d+)$/.exec(l)).find(Boolean);
    const title = lines.find((l) => !/^See merge request /.test(l) && !/^(Co-authored-by|Signed-off-by|Approved-by|Reviewed-by):/i.test(l));
    if (title) return mr ? `${title} (!${mr[1]})` : title;
  }
  return s;
}

const rev = async (root: string, ref: string): Promise<string | null> => {
  const sha = (await git(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`], [1, 128])).trim();
  return SHA.test(sha) ? sha : null;
};

/**
 * 手元の git のコミット 1 つを、PR 確認と同じ形（ReviewPr）にする。開発中の自動起動（#758）が、コミットした瞬間に
 * PR 無しで AI の確認を始めるのに使う。何も端末の外へ出さない。
 *
 * 取り込み先（base）はリモートの既定のブランチなど。コミットがそのブランチの上にあるなら親と比べる。PR / MR を取り込んだマージコミットも親と比べる。
 * 共通祖先からそのコミットまでの差分を、PR と同じ上限（ファイル 3000・差分 1 ファイル 1 万字・全体 10 万字）で付ける。
 * own = そのコミット自身の差分だけ（親と比べる。まとめて見るとき、選んでいない前のコミットを混ぜない）。
 * url は echo-change:<sha>（PR / MR の URL と同じ所に渡せる。repo は空・number は 0）
 */
export async function readCommitReview(root: string, refInput: unknown, own = false): Promise<ReviewPr> {
  const ref = validateRangeRef(refInput);
  const sha = await rev(root, ref);
  if (!sha) throw new Error(t('版「{ref}」が見つかりません', { ref }));
  let base: string | null = null;
  for (const candidate of await baseCandidates(root)) {
    const found = await rev(root, candidate);
    if (found) { base = found; break; }
  }
  const parent = await rev(root, `${sha}^`);
  // 取り込み先がそのコミットそのもの・その先（コミットが既定のブランチに入っている）なら、親と比べる
  let ancestor = base && base !== sha ? (await git(root, ['merge-base', base, sha], [1])).trim() : '';
  if (!SHA.test(ancestor) || ancestor === sha) { ancestor = parent ?? EMPTY_TREE; base = parent ?? base ?? sha; }
  if (!base) base = ancestor;
  const [subject, body] = (await git(root, ['log', '-1', '--format=%s%x1f%b', sha])).split('\x1f');
  // 取り込んだ PR / MR の番号。GitLab の題の (#12) は Issue の番号なので、リポジトリの種類で読み分ける（決められなければ番号を付けない）
  const choice = await findProjectRepository(root);
  const provider = choice.kind === 'found' ? choice.repository.provider : undefined;
  const number = parseChangeReference(provider, (subject ?? '').trim(), body ?? '');
  // PR / MR を取り込んだマージコミットは、その PR / MR の分だけを見る。既定でないブランチ（develop など）では、既定のブランチとの差に
  // ほかの PR / MR が何十件も溜まっていて、「!12 の確認」に関係のない画面が並ぶ（#1683）
  if (own || (number && parent && await rev(root, `${sha}^2`))) { ancestor = parent ?? EMPTY_TREE; base = ancestor; }
  const files = parseNameStatus(await git(root, ['diff', '--name-status', '-M', '-z', ancestor, sha]));
  if (files.length) attachPatches(files, await git(root, ['diff', '-M', '--no-color', ancestor, sha]));
  const head = (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'], [128])).trim();
  const headSha = await rev(root, 'HEAD');
  const pointing = (await git(root, ['branch', '--points-at', sha, '--format=%(refname:short)'], [128])).split('\n').map((s) => s.trim()).filter(Boolean);
  const branch = headSha === sha && head && head !== 'HEAD' ? head : pointing[0] ?? '';
  return {
    url: changeUrl(sha), repo: '', number: 0,
    title: commitTitle(subject ?? '', body ?? '').slice(0, 1000) || sha.slice(0, 7),
    body: (body ?? '').trim().slice(0, 60_000),
    head: sha, base, ancestor, merged: false, state: 'open',
    change: { branch: branch.slice(0, 200), ...(number ? { ref: `${provider === 'gitlab' ? '!' : '#'}${number}` } : {}) },
    files,
  };
}

/** next が prev の続き（prev を含む）か。書き直し（amend・rebase）や、手元に無い版なら false */
export async function continuesCommit(root: string, prev: string, next: string): Promise<boolean> {
  if (!SHA.test(prev) || !SHA.test(next)) return false;
  try {
    return (await git(root, ['merge-base', prev, next], [1])).trim() === prev;
  } catch { return false; }
}

/** 開いていない間に進んだ分のコミット（#1688。新しい順・取り込み 1 つにつき 1 件）。from が to の祖先でなければ to だけ。known に入っているものは除く */
export async function commitsBetween(root: string, from: string, to: string, limit: number, known?: string): Promise<Array<{ sha: string; at: string; parent: string }>> {
  if (![from, to, ...(known ? [known] : [])].every((x) => SHA.test(x))) return [];
  const straight = (await git(root, ['merge-base', from, to], [1, 128])).trim() === from;
  const out = await git(root, ['log', '--first-parent', `--max-count=${straight ? limit : 1}`, '--format=%H %cI %P', to, ...(straight ? [`^${from}`] : []), ...(known ? [`^${known}`] : [])]);
  return out.split('\n').map((x) => x.trim().split(' ')).filter(([sha]) => SHA.test(sha ?? '')).map(([sha, at, parent]) => ({ sha: sha!, at: at ?? '', parent: parent ?? '' }));
}

/**
 * 比較範囲まるごとを PR 1 つの形（ReviewPr）にする。範囲の中の PR / MR を 1 つずつ確かめず、from と to の共通祖先から to までの
 * 差分を 1 つの変更として読む（上限は PR と同じ）。url は echo-range:<from>..<to>、head は to、base は from
 */
export async function readRangeReview(root: string, fromSha: string, toSha: string): Promise<ReviewPr> {
  if (!SHA.test(fromSha) || !SHA.test(toSha)) throw new Error(t('版「{ref}」が見つかりません', { ref: `${fromSha}..${toSha}` }));
  for (const sha of [fromSha, toSha]) if (!(await rev(root, sha))) throw new Error(t('版「{ref}」が見つかりません', { ref: sha.slice(0, 7) }));
  const ancestor = (await git(root, ['merge-base', fromSha, toSha], [1])).trim();
  if (!SHA.test(ancestor)) throw new Error(t('前回と今回の版に共通の祖先がありません'));
  const files = fromSha === toSha ? [] : parseNameStatus(await git(root, ['diff', '--name-status', '-M', '-z', ancestor, toSha]));
  if (files.length) attachPatches(files, await git(root, ['diff', '-M', '--no-color', ancestor, toSha]));
  // 範囲の中の変更の件名を本文にして、AI が「何がまとまっているか」を読めるようにする
  const subjects = (await git(root, ['log', '--first-parent', '--max-count=200', '--format=- %s', `${ancestor}..${toSha}`])).trim();
  return {
    url: rangeChangeUrl(fromSha, toSha), repo: '', number: 0,
    title: `${fromSha.slice(0, 7)} → ${toSha.slice(0, 7)}`,
    body: subjects.slice(0, 60_000),
    head: toSha, base: fromSha, ancestor, merged: false, state: 'open',
    change: { branch: '' },
    files,
  };
}
