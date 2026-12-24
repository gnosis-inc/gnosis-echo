import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { t } from '../i18n.ts';
import { realFileIn } from '@gnosis-echo/core';
import { CODE_FILE_NAME, DEFAULT_CODE_LIMITS, MAX_CODE_TIME_MS, type CodeFailReason, type CodeLimits, type CodeRunFile, type CodeWorkerOutput } from './code-limits.ts';

/**
 * 会話の AI が書いたコードを、隔離した箱（code-worker.ts）で動かし、作ったファイルを期限つきで置く。
 *
 * 置き場は echo の userData の code-runs/<id>/（テスト先のフォルダ = git には置かない）。24 時間たったら消す
 * （動かすたびと起動のときに掃除する）。失敗したら途中のファイルも消す。
 * 作ったファイルは「code-runs/<id>/<名前>」で指し、アプリの中のブラウザの upload で上げられる。
 * electron に依存しない（node:test で動かす）。
 */

/** 作ったファイルを残す時間 */
export const CODE_RUN_TTL_MS = 24 * 60 * 60_000;
/** files/ に写せる 1 ファイルの大きさ */
export const MAX_KEEP_BYTES = 20 * 1024 * 1024;

const RUN_ID = /^[0-9]{8}-[0-9]{6}-[0-9a-f]{6}$/;
export const CODE_REF_PREFIX = 'code-runs/';

export type CodeRunResult = {
  id: string;
  dir: string;
  ms: number;
  files: CodeRunFile[];
  log: string;
  logCut: boolean;
  error?: { reason: CodeFailReason; message: string };
};

export const codeRunsDir = (base: string): string => path.join(base, 'code-runs');

/** 期限を過ぎた実行の置き場を消す。消した数 */
export function sweepCodeRuns(base: string, now = Date.now(), ttlMs = CODE_RUN_TTL_MS): number {
  const root = codeRunsDir(base);
  let n = 0;
  let names: string[];
  try {
    names = fs.readdirSync(root);
  } catch {
    return 0;
  }
  for (const name of names) {
    const dir = path.join(root, name);
    try {
      const st = fs.statSync(dir);
      if (now - st.mtimeMs < ttlMs) continue;
      fs.rmSync(dir, { recursive: true, force: true });
      n++;
    } catch {
      // 消せないものは次の掃除で
    }
  }
  return n;
}

const pad = (v: number) => String(v).padStart(2, '0');
function newRunId(now: Date): string {
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}-${randomBytes(3).toString('hex')}`;
}

/** 配布版は out/main/code-worker.js、node:test は TS のまま */
function defaultWorkerPath(): string {
  const dir = typeof __dirname === 'string' ? __dirname : '';
  return path.join(dir, 'code-worker.js');
}

/** コードを箱で動かす。上限を超えた・コードが投げたら error に理由（作りかけのファイルは消す） */
export async function runCode(opts: { base: string; code: string; timeMs?: number; workerPath?: string; limits?: Partial<CodeLimits> }): Promise<CodeRunResult> {
  sweepCodeRuns(opts.base);
  const limits: CodeLimits = { ...DEFAULT_CODE_LIMITS, ...opts.limits };
  if (opts.timeMs) limits.timeMs = Math.max(1000, Math.min(MAX_CODE_TIME_MS, Math.round(opts.timeMs)));
  const id = newRunId(new Date());
  const dir = path.join(codeRunsDir(opts.base), id);
  fs.mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  const out = await new Promise<CodeWorkerOutput>((resolve) => {
    let done = false;
    const finish = (v: CodeWorkerOutput) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(v);
    };
    // 環境変数は渡さない（秘密が入っていることがある）
    const worker = new Worker(opts.workerPath ?? defaultWorkerPath(), { workerData: { code: opts.code, outDir: dir, limits }, env: {}, stdout: true, stderr: true });
    // 箱の中の見張りが効かなかったときの止め（長い組み込みの処理の中など）
    const timer = setTimeout(() => {
      void worker.terminate();
      finish({ files: [], log: '', logCut: false, error: { reason: 'timeout', message: `stopped after ${limits.timeMs} ms` } });
    }, limits.timeMs + 10_000);
    worker.once('message', (m: CodeWorkerOutput) => {
      finish(m);
      void worker.terminate();
    });
    worker.once('error', (e) => finish({ files: [], log: '', logCut: false, error: { reason: /memory/i.test(e.message) ? 'memory' : 'error', message: e.message } }));
    worker.once('exit', (code) => finish({ files: [], log: '', logCut: false, error: { reason: 'error', message: `worker exited (${code})` } }));
  });
  const ms = Date.now() - t0;
  if (out.error) {
    fs.rmSync(dir, { recursive: true, force: true });
    return { id, dir, ms, files: [], log: out.log, logCut: out.logCut, error: out.error };
  }
  return { id, dir, ms, files: out.files, log: out.log, logCut: out.logCut };
}

/** 失敗の理由を人と AI に見せる文に */
export function codeFailText(e: { reason: CodeFailReason; message: string }, limits: CodeLimits = DEFAULT_CODE_LIMITS, timeMs = limits.timeMs): string {
  switch (e.reason) {
    case 'timeout':
      return t('時間切れで止めました（{s} 秒まで）', { s: Math.round(timeMs / 1000) });
    case 'memory':
      return t('メモリの上限（{mb} MB）を超えたので止めました', { mb: Math.round(limits.memoryBytes / 1024 / 1024) });
    case 'output':
      return t('出力の上限（合計 {mb} MB）を超えたので止めました', { mb: Math.round(limits.outputBytes / 1024 / 1024) });
    case 'files':
      return t('ファイルの数の上限（{n} 個）を超えたので止めました', { n: limits.maxFiles });
    case 'name':
      return t('ファイル名が使えません（英数字と - _ . で、拡張子を付ける。例: users.csv）: {message}', { message: e.message });
    default:
      return t('コードがエラーで止まりました: {message}', { message: e.message });
  }
}

/** 作ったファイルの指し方 */
export const codeRef = (id: string, name: string): string => `${CODE_REF_PREFIX}${id}/${name}`;

/** code-runs の中のファイルの絶対パスなら「code-runs/<id>/<名前>」、そうでなければ null */
export function codeRefOfPath(base: string, abs: string): string | null {
  const rel = path.relative(codeRunsDir(base), abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const [id, name, ...rest] = rel.split(path.sep);
  return !rest.length && id && name && RUN_ID.test(id) && CODE_FILE_NAME.test(name) ? codeRef(id, name) : null;
}

/** 「code-runs/<id>/<名前>」を絶対パスに。形が違う・無い・期限切れなら null */
export function resolveCodeRef(base: string, ref: string, now = Date.now()): string | null {
  if (!ref.startsWith(CODE_REF_PREFIX)) return null;
  const [id, name, ...rest] = ref.slice(CODE_REF_PREFIX.length).split('/');
  if (rest.length || !id || !name || !RUN_ID.test(id) || !CODE_FILE_NAME.test(name)) return null;
  const abs = path.join(codeRunsDir(base), id, name);
  try {
    const st = fs.statSync(path.dirname(abs));
    if (now - st.mtimeMs >= CODE_RUN_TTL_MS) return null;
    return fs.statSync(abs).isFile() ? abs : null;
  } catch {
    return null;
  }
}

/** ファイルの先頭の数行（会話で中身を確かめる用） */
export function headLines(abs: string, n = 5, maxBytes = 4096): string {
  const fd = fs.openSync(abs, 'r');
  try {
    const buf = Buffer.alloc(maxBytes);
    const len = fs.readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, len).toString('utf8').split('\n').slice(0, n).join('\n');
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * テスト先の files/ の実体。files/ はテスト先の中身（信頼できない）なので、files/ 自体がリンクで
 * テスト先の外を指していたら null（作りに行く keep のため、まだ無ければ作る先のパスを返す）
 */
function filesDirIn(projectRoot: string): string | null {
  const root = fs.realpathSync(projectRoot);
  const dir = path.join(root, 'files');
  let st: fs.Stats;
  try {
    st = fs.lstatSync(dir);
  } catch {
    return dir;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) return null;
  return dir;
}

/** 作ったファイルをテスト先の files/ に写す（テストで使い続けるとき）。写した files/ からの相対パス */
export function keepCodeFile(projectRoot: string, abs: string, name: string): string {
  const size = fs.statSync(abs).size;
  if (size > MAX_KEEP_BYTES) throw new Error(t('{name} は大きすぎて files/ に写せません（{mb} MB まで）', { name, mb: MAX_KEEP_BYTES / 1024 / 1024 }));
  const filesDir = filesDirIn(projectRoot);
  if (!filesDir) throw new Error(t('files/ がテスト先の外を指しているので写せません'));
  const rel = name.startsWith('echo-') ? name : `echo-${name}`;
  const dest = path.join(filesDir, rel);
  // 切れたリンクも「ある」とみなす（リンクの先に作らない）
  let exists = true;
  try {
    fs.lstatSync(dest);
  } catch {
    exists = false;
  }
  if (exists) throw new Error(t('files/{path} はもうあります（もとからあるファイルは書き換えない）。別の名前で作る', { path: rel }));
  fs.mkdirSync(filesDir, { recursive: true });
  fs.copyFileSync(abs, dest, fs.constants.COPYFILE_EXCL);
  return rel;
}

/**
 * アプリの中のブラウザの upload で上げてよいファイルの実体。上げられるのは 2 か所だけ:
 * 会話の AI が作ったファイル（code-runs/<id>/<名前>）と、開いているテスト先の files/ の中（files/<相対パス>）。
 * files/ はテスト先の中身（信頼できない）なので、シンボリックリンクで外を指していないかも実体で確かめる。だめなら理由
 */
export function resolveUploadRef(ref: string, where: { codeBase: string; projectRoot: string | null }): { path: string } | { problem: string } {
  const r = ref.trim().replace(/\\/g, '/');
  if (r.startsWith(CODE_REF_PREFIX)) {
    const abs = resolveCodeRef(where.codeBase, r);
    return abs ? { path: abs } : { problem: t('{ref} はありません（作ってから 24 時間で消えます。run_code で作り直す）', { ref: r }) };
  }
  const rel = r.replace(/^files\//, '');
  if (!where.projectRoot) return { problem: t('テスト先を開いていないので files/ のファイルは上げられません') };
  const fail = { problem: t('上げられるのは code-runs/… か files/… のファイルだけです: {ref}', { ref: r }) };
  if (!rel || path.isAbsolute(rel) || /^[A-Za-z]:/.test(rel) || rel.split('/').some((x) => x === '..' || x === '')) return fail;
  // files/ 自体がリンクで外（/ など）を指していたら、その中も外なので上げない。判定はランナーの upload と同じ（core の realFileIn）
  const dir = filesDirIn(where.projectRoot);
  if (!dir) return fail;
  const real = realFileIn(dir, rel);
  if ('path' in real) return real;
  return real.problem === 'outside' ? fail : { problem: t('files/{path} はありません', { path: rel }) };
}
