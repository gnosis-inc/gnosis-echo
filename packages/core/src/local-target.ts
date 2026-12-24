import { t } from './i18n';
import fs from 'node:fs';
import path from 'node:path';
import { ensureLocalIgnored, projectLocalDir } from './local-dir';

/**
 * 手元だけの対象 URL の上書き（ブランチ = worktree ごと）。
 *
 * プロジェクトの `project.yaml` の baseUrl はリポジトリで共有する本番・共通環境の URL。
 * ブランチごとのプレビュー環境や手元で立てたサーバーに当てたいときは、ここに置いた URL が優先される
 * （`Project.readConfig()` が差し替える。実行・探検・アプリの中のブラウザ・CLI みんな同じ）。
 *
 * 置き場は `_local/targets.json`。`_local` はブランチをまたいで同じ場所（local-dir.ts）なので、
 * 鍵はプロジェクトのフォルダ（worktree ごとに違う）。worktree を消せば鍵が宙に浮くだけで害はない。
 */
export type LocalTargets = Record<string, { baseUrl: string; savedAt: string }>;

export function localTargetsPath(root: string): string {
  const dir = projectLocalDir(root, '');
  return path.join(dir, 'targets.json');
}

function keyOf(root: string): string {
  try {
    return fs.realpathSync.native(root);
  } catch {
    return path.resolve(root);
  }
}

export function readLocalTargets(root: string): LocalTargets {
  const file = localTargetsPath(root);
  if (!fs.existsSync(file)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object') return {};
    const out: LocalTargets = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (v && typeof v === 'object' && typeof (v as { baseUrl?: unknown }).baseUrl === 'string') {
        out[k] = { baseUrl: (v as { baseUrl: string }).baseUrl, savedAt: String((v as { savedAt?: unknown }).savedAt ?? '') };
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** このプロジェクト（このブランチ）の上書き URL。無ければ null */
export function readLocalTarget(root: string): string | null {
  const t = readLocalTargets(root)[keyOf(root)];
  return t && /^https?:\/\/.+/.test(t.baseUrl) ? t.baseUrl : null;
}

/** 上書き URL を置く（null で消す） */
export function writeLocalTarget(root: string, baseUrl: string | null): void {
  const file = localTargetsPath(root);
  const all = readLocalTargets(root);
  const key = keyOf(root);
  if (baseUrl && baseUrl.trim()) {
    const url = baseUrl.trim().replace(/\/+$/, '');
    if (!/^https?:\/\/.+/.test(url)) throw new Error(t('URL は http(s):// から書いてください'));
    all[key] = { baseUrl: url, savedAt: new Date().toISOString() };
  } else {
    delete all[key];
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  ensureLocalIgnored(path.join(path.dirname(file), 'x'));
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}
