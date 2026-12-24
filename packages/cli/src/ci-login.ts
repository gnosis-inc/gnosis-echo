import fs from 'node:fs';
import { accountEnvName, envLoginFor } from '@gnosis-echo/core';
import { t } from './i18n';

/**
 * `run --storage` の読み方（#1073）。`--storage <ファイル>` は 1 アカウントのテストだけ（今まで通り）、
 * `--storage <アカウント>=<ファイル>` はアカウントごと（繰り返せる）。両方は混ぜられない
 */
export type StorageFlags = { single?: string; byAccount: Record<string, string> };

export function parseStorageFlags(values: string[], exists: (file: string) => boolean = fs.existsSync): StorageFlags | { error: string } {
  // constructor・__proto__ のようなアカウント名でも、継承した値と取り違えない
  const out: StorageFlags = { byAccount: Object.create(null) as Record<string, string> };
  for (const v of values) {
    // そのままの名前のファイルがあれば今まで通りファイル（state=ci.json のような名前も）。無ければ、最初の = の前が
    // アカウントの id（project.yaml と同じ規則: 英数字と . _ -）として読めるときだけ分ける
    const m = exists(v) ? null : /^([A-Za-z0-9._-]+)=(.+)$/.exec(v);
    if (m) {
      if (Object.hasOwn(out.byAccount, m[1])) return { error: t('--storage のアカウント "{account}" が 2 回あります', { account: m[1] }) };
      out.byAccount[m[1]] = m[2];
    } else if (out.single !== undefined) return { error: t('--storage <ファイル> は 1 つだけ。アカウントごとなら --storage <アカウント>=<ファイル> を繰り返す') };
    else out.single = v;
  }
  if (out.single !== undefined && Object.keys(out.byAccount).length > 0) return { error: t('--storage <ファイル> と --storage <アカウント>=<ファイル> は一緒に使えません') };
  return out;
}

/**
 * 環境変数（GNOSIS_ECHO_ACCOUNT_<アカウント>_*）でログインできるアカウントか。
 * password = 走らせる前にフォームでログインする。clerk = --clerk でその場でサインインする（メールアドレスだけでよい）
 */
export function envLoginKind(account: string, clerk: boolean): 'password' | 'clerk' | null {
  const login = envLoginFor(account);
  if (!login) return null;
  if (clerk && login.username) return 'clerk';
  return login.password ? 'password' : null;
}

/** 環境変数でログインするのに、値を入れてよいページ（_ORIGIN）が無い。走らせてから毎回落ちる前に、使い方の誤りとして止める */
export function envLoginProblem(account: string, clerk: boolean): string | null {
  if (!envLoginKind(account, clerk) || (envLoginFor(account)?.origins.length ?? 0) > 0) return null;
  return t('アカウント "{account}" の値を入れてよいページがありません（{name} に https://… を書く）', { account, name: accountEnvName(account, 'ORIGIN') });
}
