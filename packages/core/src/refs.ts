/**
 * 参照（references）の解決。
 *
 * 3種類を同じ「参照」として扱う:
 * - local: この PC 上のフォルダ。そのまま読む
 * - git:   GitHub / GitLab 等のリポジトリ。~/.gnosis-echo/ref-cache に浅く clone して読む。
 *          認証はユーザー自身の git 設定（SSH / credential helper）に乗る —
 *          トークンをこのツールが預からないため
 * - web:   Notion などのページ。導線（URL を開く）として扱い、中身の取得はしない
 *
 * cache は PC ローカル（プロジェクト＝共有資産には入れない）。
 */
import { t } from './i18n';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Reference } from './schema';
import { connectionToken } from './connections';
import { syncGdrive, syncNotion } from './refs-remote';

const execFileP = promisify(execFile);

export type ReferenceService = 'local' | 'github' | 'gitlab' | 'git' | 'notion' | 'gdrive' | 'web';

/** 表示・挙動を決める種類。kind 未指定の url はホスト名から推定する。 */
export function referenceService(ref: Reference): ReferenceService {
  if (ref.path) return 'local';
  const url = ref.url ?? '';
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    /* URL 不正は schema で弾かれる。ここでは web 扱いに落とす */
  }
  const looksGit =
    ref.kind === 'git' ||
    (ref.kind === undefined &&
      (host === 'github.com' || host.includes('gitlab') || url.endsWith('.git')));
  if (looksGit) {
    if (host === 'github.com') return 'github';
    if (host.includes('gitlab')) return 'gitlab';
    return 'git';
  }
  if (host.endsWith('notion.so') || host.endsWith('notion.site')) return 'notion';
  if (host === 'drive.google.com' || host === 'docs.google.com') return 'gdrive';
  return 'web';
}

/** git として clone・検索できる参照か。 */
export function isGitReference(ref: Reference): boolean {
  const s = referenceService(ref);
  return s === 'github' || s === 'gitlab' || s === 'git';
}

export function refCacheDir(): string {
  return path.join(os.homedir(), '.gnosis-echo', 'ref-cache');
}

/** sync で中身をローカルに落とせる参照か（git clone か API 取得）。 */
export function isSyncableReference(ref: Reference): boolean {
  const s = referenceService(ref);
  return isGitReference(ref) || s === 'notion' || s === 'gdrive';
}

/**
 * 読みに行けるローカルの実体。local はその場所、git / notion / gdrive は cache の取得先。
 * web は読む実体を持たないので null。
 */
export function referenceLocalPath(ref: Reference, projectRoot: string): string | null {
  if (ref.path) {
    return path.isAbsolute(ref.path) ? ref.path : path.resolve(projectRoot, ref.path);
  }
  if (isSyncableReference(ref)) {
    const hash = crypto.createHash('sha1').update(ref.url!).digest('hex').slice(0, 16);
    return path.join(refCacheDir(), hash);
  }
  return null;
}

export type SyncResult = { action: 'cloned' | 'updated'; dir: string };

/**
 * 保存済みトークンを付けてよいホストか。**完全一致でのみ判定する。**
 *
 * project.yaml は人から受け取る資産なので、参照 URL は信頼できない入力。
 * 「ホスト名に gitlab を含む」のような緩い判定だと、`https://gitlab.evil.example/x.git`
 * を参照に書くだけで、clone 失敗後の再試行でこの PC のトークンがそのホストへ送られてしまう。
 * 自前ホストの GitLab は、プロジェクト側ではなく **この PC の環境変数**
 * `GNOSIS_ECHO_GITLAB_HOST`（例: gitlab.example.co.jp）で明示したものだけを信頼する。
 */
export function tokenServiceFor(url: string): 'github' | 'gitlab' | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:') return null; // 平文や ssh にトークンは載せない
  const host = u.hostname.toLowerCase();
  if (host === 'github.com') return 'github';
  const selfHosted = (process.env.GNOSIS_ECHO_GITLAB_HOST ?? '').trim().toLowerCase();
  if (host === 'gitlab.com' || (selfHosted !== '' && host === selfHosted)) return 'gitlab';
  return null;
}

/**
 * git 認証を環境変数で注入する（argv に出すとプロセス一覧からトークンが見えるため）。
 * GitHub は x-access-token、GitLab は oauth2 をユーザー名にした Basic 認証ヘッダを使う。
 * extraheader はその origin 宛てのリクエストにだけ付く。
 */
export function gitAuthEnv(url: string, service: 'github' | 'gitlab', token: string): Record<string, string> {
  const origin = new URL(url).origin;
  const user = service === 'github' ? 'x-access-token' : 'oauth2';
  const basic = Buffer.from(`${user}:${token}`).toString('base64');
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `http.${origin}/.extraheader`,
    GIT_CONFIG_VALUE_0: `Authorization: basic ${basic}`,
  };
}

/** clone を許す URL スキーム。ext:: や file: など、コマンド実行やローカル読み出しに化けるものは通さない。 */
const GIT_URL_PROTOCOLS = new Set(['https:', 'http:', 'ssh:']);

async function syncGit(ref: Reference, dir: string): Promise<SyncResult> {
  const protocol = new URL(ref.url!).protocol;
  if (!GIT_URL_PROTOCOLS.has(protocol)) {
    throw new Error(t('参照 "{id}" の URL スキーム（{protocol}）は取得できません。https / ssh の URL を指定してください', { id: ref.id, protocol }));
  }
  const baseEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  const run = (args: string[], extraEnv: Record<string, string> = {}) =>
    execFileP('git', args, { timeout: 120_000, env: { ...baseEnv, ...extraEnv } });
  const attempt = async (extraEnv: Record<string, string> = {}): Promise<SyncResult> => {
    if (fs.existsSync(path.join(dir, '.git'))) {
      await run(['-C', dir, 'pull', '--ff-only', '--depth', '1'], extraEnv);
      return { action: 'updated', dir };
    }
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    await run(['clone', '--depth', '1', '--', ref.url!, dir], extraEnv);
    return { action: 'cloned', dir };
  };
  try {
    // まずこの PC の git 設定（SSH 鍵 / credential helper）だけで試す
    return await attempt();
  } catch (first) {
    // 届かなければ、接続（キーチェーンのトークン / gh CLI）で認証を注入して再試行
    // トークンを付けるのは、完全一致で信頼できると判定したホストだけ
    const tokenService = tokenServiceFor(ref.url!);
    const conn = tokenService ? await connectionToken(tokenService) : null;
    if (tokenService && conn) {
      try {
        return await attempt(gitAuthEnv(ref.url!, tokenService, conn.token));
      } catch {
        /* 下の共通エラーへ */
      }
    }
    const stderr = (first as { stderr?: string }).stderr?.trim();
    throw new Error(
      t('参照 "{id}" の取得に失敗しました（{url}）。private リポジトリの場合、SSH 鍵・gh CLI のログイン・設定の「GitHub・GitLab」のトークンのいずれかで到達できる必要があります。', { id: ref.id, url: String(ref.url) }) +
        (stderr ? `\n${stderr.split('\n').slice(-3).join('\n')}` : ''),
    );
  }
}

/**
 * 参照を取得/更新する。git は浅い clone / pull、Notion・Google Drive は
 * API で中身をローカルキャッシュに落とす（以後 search / show で読める）。
 */
export async function syncReference(ref: Reference, projectRoot: string): Promise<SyncResult> {
  if (!isSyncableReference(ref)) {
    throw new Error(
      t('参照 "{id}" は取得できない種類です（{service}。Web ページはブラウザで開いてください）', { id: ref.id, service: referenceService(ref) }),
    );
  }
  const dir = referenceLocalPath(ref, projectRoot)!;
  if (isGitReference(ref)) return syncGit(ref, dir);
  const existed = fs.existsSync(dir);
  const service = referenceService(ref);
  if (service === 'notion') await syncNotion(ref.url!, dir);
  else await syncGdrive(ref.url!, dir);
  return { action: existed ? 'updated' : 'cloned', dir };
}
