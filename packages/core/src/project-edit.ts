import { mailOAuth } from './mail-oauth';
import { t } from './i18n';
import fs from 'node:fs';
import { forgetSavedLogin, loginAutoPath } from './saved-login';
import { loginMetaPath } from './login-wall';
import { loadModel, writeScreen } from './model';
import { passkeysPath } from './passkeys';
import { Account, DEFAULT_ACCOUNT, Inbox } from './schema';
import type { Project } from './workspace';

/**
 * project.yaml のアカウント・受信口の書き換え。アプリの画面（アカウント・受信口）と CLI（accounts / inbox）が
 * 同じものを使う。ログイン状態の置き場（userData）は呼ぶ側が知っているので、消すときに渡してもらう
 */

export function addAccount(project: Project, input: { id: string; label: string; note?: string }): Account {
  const config = project.readProjectConfig();
  const account = Account.parse({ ...input, note: input.note?.trim() || undefined });
  if (account.id === DEFAULT_ACCOUNT) throw new Error(t('"{id}" は既定アカウントの予約語です', { id: DEFAULT_ACCOUNT }));
  if (config.accounts.some((a) => a.id === account.id)) throw new Error(t('アカウント "{id}" はすでにあります', { id: account.id }));
  project.writeConfig({ ...config, accounts: [...config.accounts, account] });
  return account;
}

export function updateAccount(project: Project, input: { id: string; label: string; note?: string }): Account {
  const config = project.readProjectConfig();
  const current = config.accounts.find((a) => a.id === input.id);
  // 既定のアカウントは accounts に無い。名前だけを defaultAccountLabel に持つ（accounts に足すと名前付きのアカウントとして扱われる）
  if (!current && input.id === DEFAULT_ACCOUNT) {
    const label = Account.shape.label.parse(input.label.trim());
    project.writeConfig({ ...config, defaultAccountLabel: label });
    return { id: DEFAULT_ACCOUNT, label };
  }
  if (!current) throw new Error(t('アカウントが見つかりません'));
  const account = Account.parse({ ...current, ...input, note: input.note?.trim() || undefined });
  project.writeConfig({ ...config, accounts: config.accounts.map((a) => (a.id === account.id ? account : a)) });
  return account;
}

/**
 * アカウントを消す。遷移図の画面・操作がそのアカウントを使っていても消せる（その参照を外す。
 * 外して空になったら「全員に開く」に戻る）。ログイン状態・パスキー・保存したログインも消す
 */
export function removeAccount(project: Project, accountId: string, sessionPath: string): void {
  if (!project.readProjectConfig().accounts.some((a) => a.id === accountId)) throw new Error(t('アカウントが見つかりません'));
  const { model } = loadModel(project);
  const without = (list: string[] | undefined) => {
    if (!list?.includes(accountId)) return list;
    const rest = list.filter((a) => a !== accountId);
    return rest.length ? rest : undefined;
  };
  for (const sc of model.screens) {
    if (!sc.accounts?.includes(accountId) && !sc.hands.some((h) => h.accounts?.includes(accountId))) continue;
    writeScreen(project, { ...sc, accounts: without(sc.accounts), hands: sc.hands.map((h) => (h.accounts?.includes(accountId) ? { ...h, accounts: without(h.accounts) } : h)) });
  }
  const config = project.readProjectConfig();
  if (!config.accounts.some((a) => a.id === accountId)) throw new Error(t('アカウントが見つかりません'));
  forgetSavedLogin(sessionPath);
  fs.rmSync(loginAutoPath(sessionPath), { force: true }); // 値を消せなければアカウントを残し、やり直せるようにする
  project.writeConfig({ ...config, accounts: config.accounts.filter((a) => a.id !== accountId) });
  fs.rmSync(sessionPath, { force: true });
  fs.rmSync(loginMetaPath(sessionPath), { force: true });
  fs.rmSync(passkeysPath(sessionPath), { force: true });
}

/** 受信口を足す・書き換える（was = 書き換える前の id。並びの位置は保つ） */
export function saveInbox(project: Project, raw: unknown, was?: string): Inbox {
  const inbox = Inbox.parse(raw);
  const config = project.readProjectConfig();
  const rest = (config.inboxes ?? []).filter((b) => b.id !== (was ?? inbox.id));
  if (rest.some((b) => b.id === inbox.id)) throw new Error(t('受信口「{id}」はすでにあります', { id: inbox.id }));
  const at = (config.inboxes ?? []).findIndex((b) => b.id === (was ?? inbox.id));
  const next = [...rest];
  next.splice(at < 0 ? next.length : at, 0, inbox);
  const previous = config.inboxes?.find((b) => b.id === (was ?? inbox.id));
  if ((previous?.kind === 'imap' || previous?.kind === 'gmail') && previous.oauth && JSON.stringify(previous) !== JSON.stringify(inbox)) mailOAuth.disconnect(previous, project.root);
  project.writeConfig({ ...config, inboxes: next });
  return inbox;
}

export function removeInbox(project: Project, id: string): void {
  const config = project.readProjectConfig();
  if (!(config.inboxes ?? []).some((b) => b.id === id)) throw new Error(t('受信口「{id}」がありません', { id }));
  const previous = config.inboxes?.find((b) => b.id === id);
  if ((previous?.kind === 'imap' || previous?.kind === 'gmail') && previous.oauth) mailOAuth.disconnect(previous, project.root);
  const next = (config.inboxes ?? []).filter((b) => b.id !== id);
  project.writeConfig({ ...config, inboxes: next.length ? next : undefined });
}

/** 受信口のパスワード・トークンの参照名（認証なしの mailpit と OAuth の受信口は持たない） */
export function inboxSecretName(inbox: Inbox): string | null {
  return inbox.kind === 'imap' || inbox.kind === 'mailpit' ? inbox.passwordFrom ?? null : inbox.kind === 'slack' ? inbox.tokenFrom : null;
}
