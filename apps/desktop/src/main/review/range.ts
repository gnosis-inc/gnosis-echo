import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { t } from '../i18n.ts';
import { findProjectRepository } from './remote.ts';
import type { ReviewRange, ReviewRangeChange, ReviewRangeFile, ReviewRangeRef, ReviewRangeRefs, ReviewRepository } from './types.ts';

const execFileP = promisify(execFile);
export const MAX_RANGE_CHANGES = 2000;
const MAX_FILES = 3000;
const PATCH_PER_FILE = 10_000;
const PATCH_PER_CHANGE = 100_000;
const SHA = /^[a-f0-9]{40}$/;
const isSha = (s: unknown): s is string => typeof s === 'string' && SHA.test(s);

/** Only plain ref names: no options, ranges, reflog syntax or path tricks reach git. */
export function validateRangeRef(input: unknown): string {
  const name = typeof input === 'string' ? input.trim() : '';
  if (!name || name.length > 200 || !/^[A-Za-z0-9][\w./-]*$/.test(name) || name.includes('..') || name.includes('//') || name.endsWith('/') || name.endsWith('.') || name.endsWith('.lock')) {
    throw new Error(t('版はタグ名・ブランチ名・コミット SHA で指定してください'));
  }
  return name;
}

/** 読むだけの git。プロジェクトの設定にある外部の差分コマンド・textconv・フック・fsmonitor は動かさない（相手が用意したフォルダを読むので） */
export async function git(root: string, args: string[], okCodes: number[] = []): Promise<string> {
  const safe = ['diff', 'diff-tree', 'log', 'show'].includes(args[0] ?? '') ? [args[0], '--no-ext-diff', '--no-textconv', ...args.slice(1)] : args;
  try {
    const { stdout } = await execFileP('git', ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'diff.external=', '-C', root, ...safe], { timeout: 120_000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_EXTERNAL_DIFF: '' } });
    return stdout;
  } catch (e) {
    const err = e as { code?: unknown; stdout?: string };
    if (typeof err.code === 'number' && okCodes.includes(err.code)) return err.stdout ?? '';
    if (err.code === 'ENOENT') throw new Error(t('git が見つかりません'));
    throw new Error(t('このプロジェクトの git の履歴を読めませんでした'));
  }
}

/** 日付（YYYY-MM-DD）。同じ名前のタグ・ブランチがあればそちらを使う */
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
export function rangeDate(input: string): string | null {
  const m = DATE.exec(input);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getFullYear() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? input : null;
}
const nextDay = (date: string) => {
  const [y, m, d] = date.split('-').map(Number);
  const n = new Date(y, m - 1, d + 1);
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
};

/**
 * 日付の端: line（ブランチ）の first-parent をたどり、その時点の先端。from はその日の 0 時より前、to はその日の終わりまで。
 * from の日より前にコミットが無ければ、いちばん古いコミット（それ自体は範囲に入らない）
 */
async function resolveRangeDate(root: string, date: string, side: 'from' | 'to', line: string): Promise<ReviewRangeRef> {
  const before = `${side === 'from' ? date : nextDay(date)} 00:00:00`;
  let sha = (await git(root, ['rev-list', '-1', '--first-parent', `--before=${before}`, '--end-of-options', line])).trim();
  if (!sha && side === 'from') sha = (await git(root, ['rev-list', '--first-parent', '--max-parents=0', '--end-of-options', line])).trim().split('\n').pop() ?? '';
  if (!isSha(sha)) throw new Error(t('{date} より前のコミットがありません', { date }));
  return { input: date, sha, kind: 'date' };
}

/** 版か日付。日付は line（省略なら今のブランチ）の上で読む */
export async function resolveRangeEnd(root: string, input: unknown, side: 'from' | 'to', line = 'HEAD'): Promise<ReviewRangeRef> {
  const name = validateRangeRef(input);
  const date = rangeDate(name);
  if (date && !(await git(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${name}^{commit}`], [1])).trim()) return resolveRangeDate(root, date, side, validateRangeRef(line));
  return resolveRangeRef(root, name);
}

export async function resolveRangeRef(root: string, input: unknown): Promise<ReviewRangeRef> {
  const name = validateRangeRef(input);
  const sha = (await git(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${name}^{commit}`], [1])).trim();
  if (!isSha(sha)) throw new Error(t('版「{ref}」が見つかりません', { ref: name }));
  // validateRangeRef already rejects names starting with '-', and --symbolic-full-name echoes --end-of-options.
  const full = (await git(root, ['rev-parse', '--symbolic-full-name', name], [128])).trim();
  const kind = full.startsWith('refs/tags/') ? 'tag' : full.startsWith('refs/heads/') || full.startsWith('refs/remotes/') ? 'branch' : 'commit';
  return { input: name, sha, kind };
}

/** Tags and branches a person can pick from, newest first. */
export async function listRangeRefs(root: string): Promise<ReviewRangeRefs> {
  const lines = (await git(root, ['for-each-ref', '--sort=-creatordate', '--format=%(refname)', '--count=400', 'refs/tags', 'refs/heads', 'refs/remotes'])).split('\n').filter(Boolean);
  const tags: string[] = [], branches: string[] = [];
  for (const ref of lines) {
    if (ref.startsWith('refs/tags/')) tags.push(ref.slice('refs/tags/'.length));
    else if (ref.startsWith('refs/heads/')) branches.push(ref.slice('refs/heads/'.length));
    else if (ref.startsWith('refs/remotes/') && !ref.endsWith('/HEAD')) branches.push(ref.slice('refs/remotes/'.length));
  }
  return { tags: tags.slice(0, 200), branches: branches.slice(0, 200) };
}

export function parseNameStatus(output: string): ReviewRangeFile[] {
  const parts = output.split('\0');
  const files: ReviewRangeFile[] = [];
  for (let i = 0; i < parts.length && parts[i]; ) {
    const code = parts[i];
    if (/^[RC]/.test(code)) {
      files.push({ path: parts[i + 2], previous: parts[i + 1], status: code.startsWith('R') ? 'renamed' : 'copied' });
      i += 3;
    } else {
      files.push({ path: parts[i + 1], status: code === 'A' ? 'added' : code === 'D' ? 'removed' : 'modified' });
      i += 2;
    }
  }
  if (files.length > MAX_FILES) throw new Error(t('比較範囲の変更ファイルが多すぎます'));
  return files;
}

/** Split one `git diff` into per-file excerpts, capped like a PR's patches. Exotic (quoted) paths keep no excerpt. */
export function attachPatches(files: ReviewRangeFile[], diff: string): void {
  let remaining = PATCH_PER_CHANGE;
  const sections = diff.split(/^(?=diff --git )/m);
  for (const section of sections) {
    const header = /^diff --git a\/(.+?) b\/(.+)$/m.exec(section);
    if (!header) continue;
    const file = files.find((f) => f.path === header[2]);
    if (!file || remaining <= 0) continue;
    const body = section.slice(section.indexOf('\n') + 1);
    const patch = body.slice(0, Math.min(PATCH_PER_FILE, remaining));
    remaining -= patch.length;
    if (patch) file.patch = patch;
  }
}

const MERGE_REQUEST = /See merge request (?:[\w./-]+)?!(\d+)/;
export function parseChangeReference(provider: ReviewRepository['provider'] | undefined, subject: string, body: string): number | undefined {
  if (provider === 'github') {
    const merged = /^Merge pull request #(\d+) from /.exec(subject) ?? /\(#(\d+)\)\s*$/.exec(subject);
    return merged && Number.isSafeInteger(Number(merged[1])) ? Number(merged[1]) : undefined;
  }
  if (provider === 'gitlab') {
    const merged = MERGE_REQUEST.exec(`${subject}\n${body}`) ?? /\(!(\d+)\)\s*$/.exec(subject);
    return merged && Number.isSafeInteger(Number(merged[1])) ? Number(merged[1]) : undefined;
  }
  return undefined;
}
export const revertedSha = (text: string): string | undefined => /This reverts commit ([a-f0-9]{40})/.exec(text)?.[1];

/**
 * Read the changes between two versions from the project's git history. Nothing leaves the machine.
 * 版の代わりに日付（YYYY-MM-DD）も渡せる。日付は line のブランチ（省略なら今回の版がブランチならそれ、無ければ今のブランチ）の上で読む
 */
export async function readReviewRange(root: string, fromInput: unknown, toInput: unknown, line?: string): Promise<ReviewRange> {
  const to = await resolveRangeEnd(root, toInput, 'to', line ?? 'HEAD');
  const from = await resolveRangeEnd(root, fromInput, 'from', line ?? (to.kind === 'date' ? 'HEAD' : to.sha));
  if (from.kind === 'date' && to.kind === 'date' && from.input > to.input) throw new Error(t('期間の始めが終わりより後です'));
  // 決められなくても比較は続ける（PR / MR へのリンクが付かないだけ）
  const choice = await findProjectRepository(root);
  const repository = choice.kind === 'found' ? choice.repository : undefined;
  const ancestor = (await git(root, ['merge-base', from.sha, to.sha], [1])).trim();
  if (!isSha(ancestor)) throw new Error(t('前回と今回の版に共通の祖先がありません'));
  const log = await git(root, ['log', '--first-parent', `--max-count=${MAX_RANGE_CHANGES + 1}`, '--format=%H%x1f%P%x1f%cI%x1f%s%x1f%b%x1e', `${ancestor}..${to.sha}`]);
  const rows = log.split('\x1e').map((row) => row.replace(/^\n/, '')).filter((row) => row.trim());
  if (rows.length > MAX_RANGE_CHANGES) throw new Error(t('比較範囲が大きすぎます（{n} 件まで）', { n: MAX_RANGE_CHANGES }));
  const changes: ReviewRangeChange[] = [];
  const contains = new Map<string, string>();
  const reverts = new Map<string, string>();
  for (const row of rows) {
    const [sha, parents, at, subject, body] = row.split('\x1f');
    if (!isSha(sha) || !Number.isFinite(Date.parse(at))) throw new Error(t('このプロジェクトの git の履歴を読めませんでした'));
    const first = parents.split(' ').filter(Boolean)[0];
    const merge = parents.split(' ').filter(Boolean).length > 1;
    const diffArgs = first ? [first, sha] : ['--root', sha];
    const files = parseNameStatus(await git(root, first ? ['diff', '--name-status', '-M', '-z', ...diffArgs] : ['diff-tree', '--root', '--name-status', '-M', '-z', '-r', '--no-commit-id', sha]));
    if (files.length) attachPatches(files, await git(root, first ? ['diff', '-M', '--no-color', ...diffArgs] : ['diff-tree', '--root', '-p', '-M', '--no-color', '-r', '--no-commit-id', sha]));
    let text = `${subject}\n${body ?? ''}`;
    contains.set(sha, sha);
    if (merge && first) {
      // A merged MR carries its own commits; read them for revert notices and remember which change holds each commit.
      const inner = (await git(root, ['log', '--max-count=500', '--format=%H%x1f%B%x1e', `${first}..${sha}`])).split('\x1e');
      for (const item of inner) {
        const [innerSha, message] = item.replace(/^\n/, '').split('\x1f');
        if (!isSha(innerSha)) continue;
        contains.set(innerSha, sha);
        text += `\n${message ?? ''}`;
      }
    }
    const number = parseChangeReference(repository?.provider, subject, body ?? '');
    const pr = repository && number !== undefined ? { provider: repository.provider, number, url: `${repository.url}/${repository.provider === 'github' ? 'pull' : '-/merge_requests'}/${number}` } : undefined;
    const reverted = revertedSha(text);
    if (reverted) reverts.set(sha, reverted);
    changes.push({ sha, at, subject: subject.slice(0, 1000), merge, ...(pr ? { pr } : {}), parents: parents.split(' ').filter(isSha).slice(0, 16), files, empty: files.length === 0, ...(reverted ? { reverts: reverted } : {}) });
  }
  for (const [by, target] of reverts) {
    const holder = contains.get(target);
    const original = holder && changes.find((c) => c.sha === holder);
    if (original && original.sha !== by) original.revertedBy = by;
  }
  const files = from.sha === to.sha ? [] : parseNameStatus(await git(root, ['diff', '--name-status', '-M', '-z', ancestor, to.sha]));
  return { id: randomUUID(), at: new Date().toISOString(), ...(repository ? { repository } : {}), from, to, ancestor, changes, files };
}
