import fs from 'node:fs';
import path from 'node:path';
import { ensureLocalIgnored, projectLocalDir } from './local-dir';
import { normalizeRule, type NetRule } from './net-rules';

/**
 * 通信の細工の置き場 `_local/net-rules.json`（手元だけ。git に入れない）。
 * プロジェクトの全セッションに当てる。開き直しても残る（外し忘れは枠の下の札で見える）
 */
export function netRulesPath(root: string): string {
  return path.join(projectLocalDir(root, ''), 'net-rules.json');
}

export function readNetRules(root: string): NetRule[] {
  const file = netRulesPath(root);
  if (!fs.existsSync(file)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    const list = Array.isArray(raw) ? raw : Array.isArray((raw as { rules?: unknown })?.rules) ? (raw as { rules: unknown[] }).rules : [];
    return list.map(normalizeRule).filter((r): r is NetRule => r !== null);
  } catch {
    return [];
  }
}

export function writeNetRules(root: string, rules: readonly NetRule[]): void {
  const file = netRulesPath(root);
  if (rules.length === 0) {
    fs.rmSync(file, { force: true });
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  ensureLocalIgnored(path.join(path.dirname(file), 'x'));
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ rules }, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}
