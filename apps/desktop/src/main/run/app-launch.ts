import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * 人が「起動してよい」と確かめたアプリの起動内容（プロジェクトの場所・cwd・args の組）。
 * 組が変わったら確かめ直す。起動するコードの中身までは見ない（同じ組のまま更新されても聞き直さない。確かめる画面にもそう書く）。userData に置く
 */
type LaunchTarget = { cwd: string; args: string[] };

const file = (userData: string) => path.join(userData, 'app-launch-confirmed.json');
const keyOf = (root: string, t: LaunchTarget) => crypto.createHash('sha256').update(JSON.stringify([root, t.cwd, t.args])).digest('hex');

function read(userData: string): string[] {
  try {
    const v: unknown = JSON.parse(fs.readFileSync(file(userData), 'utf8'));
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function appLaunchConfirmed(userData: string, root: string, target: LaunchTarget): boolean {
  return read(userData).includes(keyOf(root, target));
}

export function confirmAppLaunchSaved(userData: string, root: string, target: LaunchTarget): void {
  fs.writeFileSync(file(userData), JSON.stringify([...new Set([...read(userData), keyOf(root, target)])]), 'utf8');
}

/**
 * 人が「流してよい」と確かめた準備のコマンド（target.prepare）。起動内容とは別の置き場・別の印に残す
 * （同じ置き場だと、起動の確認で準備まで済んだ扱いにされうる）
 */
const prepareFile = (userData: string) => path.join(userData, 'app-prepare-confirmed.json');
const prepareKeyOf = (root: string, commands: string[]) => crypto.createHash('sha256').update(JSON.stringify(['prepare', root, commands])).digest('hex');

function readPrepare(userData: string): string[] {
  try {
    const v: unknown = JSON.parse(fs.readFileSync(prepareFile(userData), 'utf8'));
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function appPrepareConfirmed(userData: string, root: string, commands: string[]): boolean {
  return readPrepare(userData).includes(prepareKeyOf(root, commands));
}

export function confirmAppPrepareSaved(userData: string, root: string, commands: string[]): void {
  fs.writeFileSync(prepareFile(userData), JSON.stringify([...new Set([...readPrepare(userData), prepareKeyOf(root, commands)])]), 'utf8');
}
