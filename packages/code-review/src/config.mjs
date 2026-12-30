import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

export const DEFAULT_CONFIG = Object.freeze({
  targetBranch: 'main', trustedSource: '.github/CODEOWNERS', labelPrefix: 'risk/', statusName: 'echo/review',
  maxDiff: 60_000, blockingJobPrefixes: [], pipelineWaitMs: 3_600_000, pipelinePollMs: 15_000,
  migrationDirs: [], sizeCommand: [], alwaysReviewers: ['security'], allowedAI: ['claude', 'codex'], requiredChecks: [], shareResults: false, forgeOutput: 'comment', screenChecks: [], testFiles: [], agentApps: [],
});
const strings = (value) => Array.isArray(value) && value.every((s) => typeof s === 'string' && s.trim() && !/[\r\n\0]/.test(s)) && new Set(value).size === value.length;
const relative = (s) => typeof s === 'string' && !path.isAbsolute(s) && !s.includes('\\') && !s.split('/').some((p) => !p || p === '.' || p === '..');
const branch = (s) => typeof s === 'string' && /^[\w][\w./-]*$/.test(s) && !s.includes('..') && !s.endsWith('/') && !s.endsWith('.lock') && !s.includes('//');

export function parseConfig(text = '') {
  const supplied = YAML.parse(text) ?? {};
  if (typeof supplied !== 'object' || Array.isArray(supplied)) throw new Error('config.yaml は設定名と値の対応で書いてください');
  for (const key of Object.keys(supplied)) if (!Object.hasOwn(DEFAULT_CONFIG, key)) throw new Error(`知らない設定: ${key}`);
  const config = { ...structuredClone(DEFAULT_CONFIG), ...supplied };
  const errors = [];
  if (!branch(config.targetBranch)) errors.push('targetBranch');
  if (!['trusted.txt', '.github/CODEOWNERS', 'CODEOWNERS', '.gitlab/CODEOWNERS'].includes(config.trustedSource)) errors.push('trustedSource');
  for (const key of ['labelPrefix', 'statusName']) if (typeof config[key] !== 'string' || !config[key].trim() || /[,\r\n\0]/.test(config[key])) errors.push(key);
  for (const [key, max] of [['maxDiff', 1_000_000], ['pipelineWaitMs', 86_400_000], ['pipelinePollMs', 60_000]]) if (!Number.isSafeInteger(config[key]) || config[key] < 1 || config[key] > max) errors.push(key);
  for (const key of ['blockingJobPrefixes', 'migrationDirs', 'sizeCommand', 'alwaysReviewers', 'allowedAI', 'requiredChecks']) if (!strings(config[key])) errors.push(key);
  if (Array.isArray(config.migrationDirs) && config.migrationDirs.some((p) => typeof p !== 'string' || !p.endsWith('/') || !relative(p.slice(0, -1)))) errors.push('migrationDirs');
  if (typeof config.shareResults !== 'boolean') errors.push('shareResults');
  // CI が回すテストのファイルの型（リポジトリからの相対。* は 1 段、** は何段でも）。画面で起こせない変わることの根拠は、これに合うテストだけ（#1134）
  if (!strings(config.testFiles) || config.testFiles.some((g) => !relative(g))) errors.push('testFiles');
  // エージェントが PR を出す GitHub App の名前（slug）。この App の PR は外の人扱いにしない
  if (!strings(config.agentApps) || config.agentApps.some((s) => !/^[a-z0-9][a-z0-9-]*$/.test(s))) errors.push('agentApps');
  // 画面での確かめ: 当たるファイルの場所（paths）と、確かめる echo のテストのプロジェクト（project）の組
  if (!Array.isArray(config.screenChecks) || config.screenChecks.some((r) => !r || typeof r !== 'object' || Object.keys(r).some((k) => !['paths', 'project'].includes(k)) || !strings(r.paths) || !r.paths.length || !relative(r.project))) errors.push('screenChecks');
  // status: PR にはコメントとラベルを書かず、status だけ。前回の判断と返事は共有の記録（shareResults）から読む
  if (!['comment', 'status'].includes(config.forgeOutput) || (config.forgeOutput === 'status' && config.shareResults !== true)) errors.push('forgeOutput');
  if (!Array.isArray(config.allowedAI) || !config.allowedAI.length || config.allowedAI.some((s) => !['claude', 'codex'].includes(s))) errors.push('allowedAI');
  if (errors.length) throw new Error(`config.yaml の値を確認してください: ${[...new Set(errors)].join(', ')}`);
  return config;
}

export function parseTrusted(text, source) {
  const lines = text.split(/\r?\n/).map((l) => l.split('#')[0].trim()).filter(Boolean);
  const names = source === 'trusted.txt' ? lines : lines.filter((l) => /^\*\s/.test(l)).at(-1)?.split(/\s+/).slice(1).map((n) => n.replace(/^@/, '')) ?? [];
  if (!names.length || names.some((n) => !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(n))) throw new Error('信頼する人はユーザー名を指定してください（trusted.txt は一行に一人、CODEOWNERS は * の行）');
  return [...new Set(names)];
}

export function checkDocs({ config, read, ids }) {
  const errors = [];
  if (!ids.length) errors.push('reviewers に担当がありません');
  for (const id of ids) {
    if (!/^[\w-]+$/.test(id)) errors.push(`担当名: ${id}`);
    const text = read(`docs/review/reviewers/${id}.md`);
    for (const heading of ['誰が・どんな場面で', 'うまくいった状態', 'ウチの決まり']) {
      if (!new RegExp(`^## ${heading}[^\\n]*$`, 'm').test(text)) errors.push(`${id}.md: ${heading}`);
    }
  }
  for (const id of config.alwaysReviewers) if (!ids.includes(id)) errors.push(`alwaysReviewers: ${id}`);
  const trustedPath = config.trustedSource === 'trusted.txt' ? 'docs/review/trusted.txt' : config.trustedSource;
  let trusted;
  try { trusted = parseTrusted(read(trustedPath), config.trustedSource); } catch (e) { errors.push(e.message); }
  if (errors.length) throw new Error(errors.join('\n'));
  return trusted;
}

export function checkLocalDocs(root) {
  const read = (file) => readFileSync(path.join(root, file), 'utf8');
  let text;
  try { text = read('docs/review/config.yaml'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const config = parseConfig(text);
  const ids = readdirSync(path.join(root, 'docs/review/reviewers')).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3));
  checkDocs({ config, read, ids });
  return { config, reviewers: ids };
}

/** Bootstrap from the remote default branch, then pin all policy files to the target commit. */
export function loadRepositoryConfig(root, remote, run = execFileSync) {
  const git = (...args) => run('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const fetch = (ref) => { git('-c', 'core.hooksPath=/dev/null', 'fetch', '-q', '--', remote, ref); return git('rev-parse', 'FETCH_HEAD'); };
  const readAt = (sha, file) => git('show', `${sha}:${file}`);
  const configAt = (sha) => {
    if (!git('ls-tree', '--name-only', sha, '--', 'docs/review/config.yaml')) return parseConfig();
    return parseConfig(readAt(sha, 'docs/review/config.yaml'));
  };
  const bootstrap = configAt(fetch('HEAD'));
  const policyHead = fetch(`refs/heads/${bootstrap.targetBranch}`);
  const config = configAt(policyHead);
  if (config.targetBranch !== bootstrap.targetBranch) throw new Error('既定のブランチと取り込み先で targetBranch が一致しません');
  const read = (file) => readAt(policyHead, file);
  const ids = git('ls-tree', '--name-only', `${policyHead}:docs/review/reviewers/`).split('\n').filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3));
  const trusted = checkDocs({ config, read, ids });
  return { config, policyHead, read, ids, trusted };
}
