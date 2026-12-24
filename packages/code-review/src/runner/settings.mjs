// 受け手の設定と状態の置き場（~/.gnosis-echo/code-review/）。持ち主が書く。レビューされる枝・札からは読まない。
import crypto from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const runnerDir = (home = os.homedir()) => path.join(home, '.gnosis-echo', 'code-review');

const HOST = /^[a-z0-9]+(?:[.-][a-z0-9]+)*(?::[1-9][0-9]{0,4})?$/;
const PROJECT = /^[A-Za-z0-9_-]+(?:[./][A-Za-z0-9_-]+)*$/;

/**
 * runner.json の例:
 * { "server": "https://…", "workspace": "<id>", "repos": [{ "forge": "github", "host": "github.com", "project": "org/repo", "path": "/…/repo" }],
 *   "ai": ["claude"], "allowCodexForOthers": false, "minRemainingPercent": 30, "concurrency": 1, "schedule": null, "enabled": true, "merge": false }
 */
export function parseSettings(value) {
  const errors = [];
  const s = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const known = ['server', 'workspace', 'repos', 'ai', 'allowCodexForOthers', 'minRemainingPercent', 'concurrency', 'schedule', 'enabled', 'engines', 'merge'];
  for (const k of Object.keys(s)) if (!known.includes(k)) errors.push(`知らない設定: ${k}`);
  let server;
  try {
    server = new URL(s.server);
    if (server.protocol !== 'https:' && !(server.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(server.hostname))) errors.push('server は https の URL');
    if (server.username || server.password || server.search || server.hash) errors.push('server に資格情報・クエリを入れない');
  } catch {
    errors.push('server（中継所の URL）');
  }
  if (typeof s.workspace !== 'string' || !s.workspace.trim()) errors.push('workspace');
  const repos = Array.isArray(s.repos) ? s.repos : [];
  if (!repos.length) errors.push('repos（受ける repo と、その手元の clone の場所）');
  for (const r of repos) {
    if (!['github', 'gitlab'].includes(r?.forge) || !HOST.test(r?.host ?? '') || !PROJECT.test(r?.project ?? '') || typeof r?.path !== 'string' || !path.isAbsolute(r.path)) errors.push(`repos の項目: ${JSON.stringify({ forge: r?.forge, host: r?.host, project: r?.project })}`);
  }
  const ai = s.ai ?? ['claude'];
  if (!Array.isArray(ai) || !ai.length || ai.some((a) => !['claude', 'codex'].includes(a)) || new Set(ai).size !== ai.length) errors.push('ai（claude / codex）');
  // codex の読むだけの sandbox は作業フォルダの外も読める。他人の MR を回すのは、持ち主が明示したときだけ
  if (ai.includes?.('codex') && s.allowCodexForOthers !== true) errors.push('ai に codex を入れるなら allowCodexForOthers: true（codex は作業フォルダの外も読めます。他人の MR を回す前に隔離してください）');
  const min = s.minRemainingPercent ?? 30;
  if (typeof min !== 'number' || min < 0 || min > 100) errors.push('minRemainingPercent（0〜100）');
  // 使用量の記録は 1 本ずつ分けて数えるので、今は 1 本ずつ回す
  const concurrency = s.concurrency ?? 1;
  if (concurrency !== 1) errors.push('concurrency（今は 1 だけ）');
  if (errors.length) throw new Error(`受け手の設定（runner.json）を確かめてください:\n- ${errors.join('\n- ')}`);
  return {
    server: server.origin,
    workspace: s.workspace,
    repos: repos.map((r) => ({ forge: r.forge, host: r.host, project: r.project, path: r.path })),
    targets: repos.map((r) => ({ forge: r.forge, host: r.host, project: r.project })),
    ai,
    minRemainingPercent: min,
    concurrency,
    schedule: s.schedule ?? null,
    enabled: s.enabled !== false,
    engines: s.engines ?? {},
    merge: s.merge === true,
  };
}

export function loadSettings(dir = runnerDir()) {
  const file = path.join(dir, 'runner.json');
  if (!existsSync(file)) throw new Error(`受け手の設定がありません: ${file}（docs/code-review/runner.md）`);
  return parseSettings(JSON.parse(readFileSync(file, 'utf8')));
}

/** この Mac の受け手を区別する不透明な id（機械名や認証情報ではない）。一度作ったら変えない */
export function hostId(dir = runnerDir()) {
  const file = path.join(dir, 'host-id');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const id = `host-${crypto.randomUUID()}`;
  writeFileSync(file, `${id}\n`, { mode: 0o600 });
  return id;
}

/** 動いている受け手の状態（status で読む）。中身は札の id と時刻だけ */
export function writeStatus(dir, status) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(dir, 'status.json'), `${JSON.stringify(status)}\n`, { mode: 0o600 });
}

export function readStatus(dir = runnerDir()) {
  try {
    return JSON.parse(readFileSync(path.join(dir, 'status.json'), 'utf8'));
  } catch {
    return null;
  }
}
