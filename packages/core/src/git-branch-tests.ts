/**
 * ほかのブランチで足されたテスト（#1468）。テスト一覧の下に薄く出すため、今のフォルダに無いテストを読むだけ。
 *
 * 見るのは手元・リモートのブランチのうち、今のブランチ・追うブランチ以外で、最近コミットのあったもの（新しい順に上限まで）。
 * それぞれ今の版と分かれた所から足された `tests/*.yaml` を拾う（`HEAD...<ブランチ>`）。走らせはしない
 * （echo は追うブランチ 1 本で動く。マージ前のブランチは「PR の確認」で確かめる）。
 * git には遅れの確認と同じ守りを付ける（リポジトリの設定が手元のプログラムを動かす入口を切る）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import YAML from 'yaml';
import { GIT_GUARD, guardedGitEnv } from './git-catch-up';

const execFileP = promisify(execFile);

export type BranchTest = {
  /** テストの id（yaml の id。無ければファイル名） */
  id: string;
  title: string;
  purpose: string;
  /** そのテストを足したブランチ（`feature/x`・`origin/feature/x`）。新しく動いた順 */
  branches: string[];
};

type Head = { id?: unknown; title?: unknown; purpose?: unknown } | null;

/** テストの yaml の頭（id・題名・目的）。読めなければ null */
function parseHead(text: string | null): Head {
  try {
    const doc: unknown = text ? YAML.parse(text) : null;
    return doc && typeof doc === 'object' ? (doc as Head) : null;
  } catch {
    return null;
  }
}

async function out(cwd: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await execFileP('git', [...GIT_GUARD, '-C', cwd, ...args], { timeout: 15_000, env: guardedGitEnv(), maxBuffer: 16 * 1024 * 1024 });
    return stdout;
  } catch {
    return null;
  }
}

/**
 * 今のフォルダに無く、ほかのブランチで足されたテスト。git 管理外・コミットが無ければ空。
 * exclude: 見ないブランチ（追うブランチ `origin/main` など。そこで増えるテストは追いつけば入る）
 */
export async function otherBranchTests(
  projectRoot: string,
  opts: { exclude?: (string | null | undefined)[]; maxBranches?: number; sinceDays?: number; now?: number } = {},
): Promise<BranchTest[]> {
  const top = (await out(projectRoot, ['rev-parse', '--show-toplevel']))?.trim();
  if (!top) return [];
  const root = path.resolve(top);
  const prefix = ((await out(projectRoot, ['rev-parse', '--show-prefix'])) ?? '').trim();
  const head = (await out(root, ['rev-parse', '--verify', '-q', 'HEAD^{commit}']))?.trim();
  if (!head) return [];
  const branch = ((await out(root, ['symbolic-ref', '-q', '--short', 'HEAD'])) ?? '').trim();
  const remotes = ((await out(root, ['remote'])) ?? '').split(/\r?\n/).filter(Boolean);
  /** ブランチの名前からリモートを外したもの（手元の x と origin/x は同じブランチ） */
  const plain = (name: string) => {
    const r = remotes.find((x) => name.startsWith(`${x}/`));
    return r ? name.slice(r.length + 1) : name;
  };
  const skip = new Set([branch, ...(opts.exclude ?? []).filter((x): x is string => !!x).map(plain)].filter(Boolean));
  const since = (opts.now ?? Date.now()) / 1000 - (opts.sinceDays ?? 30) * 86_400;
  const refs = ((await out(root, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)%09%(refname:short)%09%(committerdate:unix)', 'refs/heads', 'refs/remotes'])) ?? '')
    .split(/\r?\n/)
    .map((l) => l.split('\t'))
    .filter(([ref, , at]) => ref && !ref.endsWith('/HEAD') && Number(at) >= since);
  const seen = new Set<string>();
  const picked: { ref: string; name: string }[] = [];
  for (const [ref, name] of refs) {
    const key = plain(name);
    if (skip.has(key) || seen.has(key)) continue;
    seen.add(key);
    picked.push({ ref, name });
    if (picked.length >= (opts.maxBranches ?? 30)) break;
  }
  const testsDir = `${prefix}tests/`;
  const found = new Map<string, BranchTest>();
  for (const { ref, name } of picked) {
    const list = await out(root, ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=A', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', `${head}...${ref}`, '--', testsDir]);
    if (!list) continue;
    for (const file of list.split('\0').filter(Boolean)) {
      const rel = file.slice(testsDir.length);
      if (!file.startsWith(testsDir) || rel.includes('/') || !/\.ya?ml$/.test(rel)) continue;
      if (fs.existsSync(path.join(root, file))) continue;
      const fileId = rel.replace(/\.ya?ml$/, '');
      const text = await out(root, ['show', `${ref}:${file}`]);
      const doc = parseHead(text);
      const id = typeof doc?.id === 'string' && doc.id ? doc.id : fileId;
      if (fs.existsSync(path.join(root, testsDir, `${id}.yaml`))) continue;
      const hit = found.get(id);
      if (hit) {
        if (!hit.branches.includes(name)) hit.branches.push(name);
        continue;
      }
      found.set(id, {
        id,
        title: typeof doc?.title === 'string' && doc.title ? doc.title : fileId,
        purpose: typeof doc?.purpose === 'string' ? doc.purpose : '',
        branches: [name],
      });
    }
  }
  return [...found.values()];
}
