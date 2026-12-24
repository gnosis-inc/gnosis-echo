import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './runtime.mjs';
import { reviewContext } from './src/context.mjs';
// パスの終わり（空白と括弧はパスの中にありうるので含める。引用符・角かっこ・句読点・行末で切る）
const PATH_BODY = "[^\\n`'\"\\[\\]|、。，,「」『』]+";
// リポジトリの一番上にあるもの（/scripts/ のようなリポジトリの中の書き方は伏せない）
const TOP = new Set(readdirSync(ROOT));
const ABSOLUTE = new RegExp(
  [
    `file:\\/\\/${PATH_BODY}`, // file:// の URL
    `(?<![\\w.~>/:])\\/[^\\s/\\n\`'"、。]+\\/${PATH_BODY}`, // UNIX の絶対パス（どの場所でも。日本語の名前も）
    `(?<![\\w])[A-Za-z]:[\\\\/]${PATH_BODY}`, // Windows のドライブ（D:\ と D:/）
    `\\\\\\\\[^\\\\\\s]+\\\\${PATH_BODY}`, // UNC（\\server\share\…）
    `~\\/${PATH_BODY}`, // ホームからのパス（ホームの中のフォルダ名も出さない）
  ].join('|'),
  'g',
);

/** 伏せた後ろに、パスの外の閉じかっこや空白を戻す */
function hideOne(m) {
  if (m.startsWith('/') && TOP.has(m.split('/')[1])) return m; // リポジトリの中の書き方
  // パスの中には空白・日本語・括弧がありうるので、句読点・引用符・行末まで全部伏せる（後ろの文まで伏せることがあっても、名前を残さない方を取る）
  let tail = '';
  let body = m;
  for (;;) {
    if (/\s$/.test(body)) {
      tail = body.slice(-1) + tail;
      body = body.slice(0, -1);
    } else if (body.endsWith(')') && (body.match(/\(/g) ?? []).length < (body.match(/\)/g) ?? []).length) {
      tail = `)${tail}`;
      body = body.slice(0, -1);
    } else if (body.endsWith('）') && (body.match(/（/g) ?? []).length < (body.match(/）/g) ?? []).length) {
      tail = `）${tail}`;
      body = body.slice(0, -1);
    } else break;
  }
  return `<手元のパス>${tail}`;
}

/** 中の文字列ごとにパスを伏せる（JSON にしてから伏せると、引用符の前の \\ が消えて壊れることがある） */
export function hideDeep(value, tree) {
  if (typeof value === 'string') return hidePaths(value, tree);
  if (Array.isArray(value)) return value.map((v) => hideDeep(v, tree));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, hideDeep(v, tree)]));
  return value;
}

/** 共有するコメントに手元の絶対パスを出さない */
export function hidePaths(text, tree) {
  const tmp = os.tmpdir();
  return text
    .split(tree)
    .join('<作業フォルダ>')
    .split(reviewContext()?.root ?? ROOT)
    .join('<リポジトリ>')
    .split(tmp)
    .join('<一時フォルダ>')
    .split(os.homedir())
    .join('~')
    .replace(ABSOLUTE, hideOne);
}

/** AI に送る中身（タイトル・本文・差分）に秘密が無いか */
export function inputLeaks(pr) {
  return leaks([pr.title, pr.body, pr.diff].join('\n'));
}

/** gitleaks で秘密が混ざっていないか調べる（AI に送る前と、AI の結果を出す前） */
export function leaks(text) {
  // ブランチ側の .gitleaks.toml や環境変数の設定（除外の指定）を引き継がない: 空のフォルダで、設定の環境変数を消して、gitleaks の既定の規則で調べる
  const dir = mkdtempSync(path.join(os.tmpdir(), 'gnosis-echo-leaks-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GITLEAKS_')));
  try {
    // --ignore-gitleaks-allow: AI の出力に gitleaks:allow の印を書かれても素通りさせない
    execFileSync('gitleaks', ['stdin', '--no-banner', '--redact', '--ignore-gitleaks-allow'], { input: text, cwd: dir, env, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
    return false;
  } catch (e) {
    if (e.code === 'ENOENT') throw new Error('gitleaks が見つかりません（docs/development.md の導入手順）。秘密を調べずに PR へは書きません');
    if (e.status === 1) return true; // 見つかった
    throw new Error(`gitleaks が動きませんでした（終了コード ${e.status}）。秘密を調べずに出しはしません`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
