import { t } from './i18n';
import fs from 'node:fs';
import path from 'node:path';
import { projectLocalDir } from './local-dir';
import { inboxDestination } from './inbox';
import { rewriteSteps, stepUses, type FileUse } from './project-files';
import { deleteSecret, hasSecret, resolveSecret, secretNameProblem, secretOrigins, setSecret, setSecretOrigins, toOrigin, type SecretSource } from './secrets';
import type { Project } from './workspace';

/**
 * プロジェクトのシークレット（fill の valueFrom が指す参照名）。値は OS キーチェーン（secrets.ts）にだけ置く。
 * キーチェーンは名前を並べられないので、このプロジェクトで登録した名前を手元（_local/secret-names.json）に覚えておく。
 * 右タブ「テストの材料」がこれを一覧し、値を入れる・名前を変える（使っている手も書き換え）・消すをする。
 * アプリの中のブラウザでパスワード欄に打った値は captureSecret でキーチェーンに入り、手は参照名で残る。
 * 秘密ごとの「使えるページ」（origin）もキーチェーンに置く（secrets.ts）。打った値はそのページを自動で足す。
 */

/** 値の置き場（テストでは偽物を渡す。本物のキーチェーンを汚さないため） */
export type SecretStore = {
  get: (name: string) => string | null;
  set: (name: string, value: string) => void;
  remove: (name: string) => void;
  source: (name: string) => SecretSource | null;
  /** 使えるページ（値の置き場と同じ側） */
  origins: (name: string) => string[];
  setOrigins: (name: string, origins: string[]) => void;
};

export const keychainStore: SecretStore = {
  get: (name) => resolveSecret(name)?.value ?? null,
  set: setSecret,
  remove: (name) => void deleteSecret(name),
  source: hasSecret,
  origins: (name) => {
    const src = hasSecret(name);
    return src ? secretOrigins(name, src) : [];
  },
  setOrigins: setSecretOrigins,
};

/**
 * wants: 受信口（project.yaml）がこの秘密を送ろうとしている宛先のうち、使えるページに無いもの。
 * project.yaml は受け取ったものなので自動では足さず、人が見て足す（画面では値を入れるときに見せる）
 */
export type SecretRow = { name: string; source: SecretSource | null; origins: string[]; wants: string[]; uses: FileUse[] };

type Fill = { action: 'fill'; valueFrom: string };
type Request = { action: 'request'; headers?: Record<string, string | { valueFrom: string }> };
type SecretStep = Fill | Request;
const isSecretFill = (v: object): v is SecretStep => {
  const a = (v as { action?: unknown }).action;
  return (a === 'fill' && typeof (v as { valueFrom?: unknown }).valueFrom === 'string') || (a === 'request' && typeof (v as { headers?: unknown }).headers === 'object');
};
/** request の headers が秘密として参照している値（{ valueFrom } の形のもの） */
const headerRefs = (s: Request) => Object.values(s.headers ?? {}).filter((h): h is { valueFrom: string } => typeof h === 'object' && h !== null);
const namesOf = (s: SecretStep): string[] => (s.action === 'fill' ? [s.valueFrom] : headerRefs(s).map((h) => h.valueFrom));

const namesFile = (project: Project) => projectLocalDir(project.root, 'secret-names.json');

function readNames(project: Project): string[] {
  try {
    const v = JSON.parse(fs.readFileSync(namesFile(project), 'utf8'));
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !secretNameProblem(x)) : [];
  } catch {
    return [];
  }
}

/**
 * この PC でこのテスト先に登録した秘密の名前（_local/secret-names.json）。テストや project.yaml に書かれた参照名は入らない
 * （それらは受け取ったものなので、別の用途で登録した秘密を引き込ませない。CI の鍵の箱に入れるのはこれだけ）
 */
export function registeredSecretNames(project: Project): string[] {
  return readNames(project);
}

function writeNames(project: Project, names: string[]): void {
  const f = namesFile(project);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify([...new Set(names)].sort(), null, 2));
}

/** 参照名 → それを fill の valueFrom・request の headers で使っているもの */
export function secretUses(project: Project): Map<string, FileUse[]> {
  return stepUses(project, isSecretFill, namesOf);
}

/** 覚えている名前と、手が使っている名前。値は返さない */
export function listSecrets(project: Project, store: SecretStore = keychainStore): SecretRow[] {
  const uses = secretUses(project);
  // 受信口のパスワード・トークンの参照名も並べる（ここで値を入れる）
  const inboxWants = new Map<string, string[]>();
  try {
    for (const b of project.readConfig().inboxes ?? []) {
      const name = b.kind === 'imap' || b.kind === 'mailpit' ? b.passwordFrom : b.kind === 'slack' ? b.tokenFrom : null;
      const dest = inboxDestination(b);
      if (name) inboxWants.set(name, [...(inboxWants.get(name) ?? []), ...(dest ? [dest] : [])]);
    }
  } catch {
    // project.yaml が読めなければ受信口は無いものとして
  }
  const names = [...new Set([...readNames(project), ...uses.keys(), ...inboxWants.keys()])].sort();
  return names.map((name) => {
    const source = secretNameProblem(name) ? null : store.source(name);
    let origins: string[] = [];
    try {
      if (source) origins = store.origins(name);
    } catch {
      // 読めない 1 件で一覧ごと落とさない（消す・入れ直すができるように）
    }
    const wants = [...new Set(inboxWants.get(name) ?? [])].filter((d) => !origins.includes(d));
    return { name, source, origins, wants, uses: uses.get(name) ?? [] };
  });
}

/** 値を入れる（無ければ作る・あれば書き換える） */
export function registerSecret(project: Project, name: string, value: string, store: SecretStore = keychainStore): void {
  const problem = secretNameProblem(name);
  if (problem) throw new Error(problem);
  if (!value) throw new Error(t('値が空です'));
  store.set(name, value);
  writeNames(project, [...readNames(project), name]);
}

/** 使えるページを置き換える（URL でも origin でもよい。http / https 以外は捨てる）。キーチェーンの値だけ */
export function setSecretPages(name: string, pages: string[], store: SecretStore = keychainStore): string[] {
  const problem = secretNameProblem(name);
  if (problem) throw new Error(problem);
  if (store.source(name) !== 'keyring') throw new Error(t('キーチェーンに無いシークレットです: {name}', { name }));
  const origins = [...new Set(pages.map(toOrigin).filter((o): o is string => o !== null))];
  store.setOrigins(name, origins);
  return origins;
}

/** 値を消し、名前も忘れる（手が使っていれば「未登録」として一覧に残る） */
export function forgetSecret(project: Project, name: string, store: SecretStore = keychainStore): void {
  if (!secretNameProblem(name)) store.remove(name);
  writeNames(project, readNames(project).filter((n) => n !== name));
}

/** 名前を変え、使っている手の valueFrom も書き換える。値はキーチェーンの中で移す */
export function renameSecret(project: Project, from: string, to: string, store: SecretStore = keychainStore): void {
  const problem = secretNameProblem(to);
  if (problem) throw new Error(problem);
  if (from === to) return;
  if (store.source(to) || listSecrets(project, store).some((r) => r.name === to)) throw new Error(t('同じ名前のシークレットがあります: {name}', { name: to }));
  const value = secretNameProblem(from) ? null : store.get(from);
  const origins = value && store.source(from) === 'keyring' ? store.origins(from) : [];
  if (value) store.set(to, value);
  if (origins.length) store.setOrigins(to, origins);
  let removeFailed: unknown = null;
  try {
    if (store.source(from) === 'keyring') store.remove(from);
  } catch (e) {
    removeFailed = e;
  }
  rewriteSteps(project, isSecretFill, (s) => {
    const refs: { valueFrom: string }[] = s.action === 'fill' ? [s] : headerRefs(s);
    const hit = refs.filter((r) => r.valueFrom === from);
    for (const r of hit) r.valueFrom = to;
    return hit.length > 0;
  });
  // 古い値を消せなければ、古い名前も一覧に残して消し直せるようにする
  writeNames(project, [...readNames(project).filter((n) => removeFailed !== null || n !== from), to]);
  if (removeFailed) throw removeFailed;
}

/** 参照名に使える形に（英数字と _ . - 以外は - に。空なら secret） */
export function secretBaseName(text: string): string {
  const s = text.replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '');
  return s && !secretNameProblem(s) ? s : 'secret';
}

/**
 * 人が打った値をキーチェーンに入れ、参照名を返す。同じ値の名前が既にあればそれを使う。
 * 無ければ base（重なれば base-2 …）で作る。値はここ以外に書かない。
 * 打ったページ（pageUrl）は人が自分で値を入れた所なので、その秘密の使えるページに足す
 */
export function captureSecret(project: Project, base: string, value: string, pageUrl: string, store: SecretStore = keychainStore): string {
  const origin = toOrigin(pageUrl);
  const allow = (name: string) => {
    const cur = store.origins(name);
    if (origin && !cur.includes(origin)) store.setOrigins(name, [...cur, origin]);
  };
  const known = listSecrets(project, store);
  for (const r of known) {
    let same = false;
    try {
      same = r.source === 'keyring' && store.get(r.name) === value;
    } catch {
      // 別の秘密が読めないだけなら、今の値の取り込みは止めない
    }
    if (same) {
      allow(r.name);
      return r.name;
    }
  }
  const b = secretBaseName(base);
  const taken = (n: string) => known.some((r) => r.name === n) || store.source(n) !== null;
  let name = b;
  for (let i = 2; taken(name); i++) name = `${b}-${i}`;
  registerSecret(project, name, value, store);
  allow(name);
  return name;
}
