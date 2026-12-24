import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import { DEFAULT_ACCOUNT, Step, type FlatStep } from './schema';
import { viaChangesState } from './site-map';
import { ensureLocalIgnored, projectLocalDir } from './local-dir';
import { gitEnv, repoIdentitySync } from './branches';
import { execFileSync } from 'node:child_process';
import type { Project } from './workspace';
import { DEVICE_IDS } from './device';
import { t, tc } from './i18n';
import { writeYamlKeeping } from './yaml-keep';

/**
 * 遷移図 = 対象サービスの画面と、画面のあいだの手（設計: Notion「地図と操作を 1 つにする（モデル）」）。
 *
 * - 画面: 遷移図の箱。URL と画面の読み取りで見分ける（メニューやダイアログが開いた状態も別の画面）
 * - 手: 画面から画面への線。移動（データを変えない）と操作（作る・上げる・消す等。値・後始末を持てる）
 * - 行き方: 開始画面からその画面までの移動の並び。持たずに、遷移図から毎回求める
 *
 * 置き場所は `model/screens/<画面 id>.yaml`（画面 1 つに、その画面から出る手を全部）。プロジェクトと一緒に共有する。
 * 画面の写し・クッキーは共有しない（`_local/model/`。ここでは扱わない）。
 */

const Id = z.string().regex(/^[A-Za-z0-9._-]+$/, t('id は英数字と . _ - のみ'));
const ValueName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, t('値の名前は英字・数字・_ のみ'));

/** 画面の押せる要素（見分けと、AI・人の見通し用） */
export const ModelControl = z.object({
  role: z.string(),
  name: z.string(),
  selector: z.string().optional(),
  /** リンクなら同じサイト内の href（パス） */
  href: z.string().optional(),
  /** メニューなどを開くボタン */
  opens: z.boolean().optional(),
});
export type ModelControl = z.infer<typeof ModelControl>;

/** 画面や手がどこから来たか（探検・仕事（AI のループ）・cases/ からの移し替え・人） */
export const ModelOrigin = z.object({
  by: z.enum(['explore', 'job', 'import', 'human']),
  at: z.string(),
  /** 移し替えなら元の操作（cases/ のノード）の id、仕事なら仕事の id */
  from: z.string().optional(),
  /** 移し替えで再生できなかった等の注記（人が読む） */
  note: z.string().optional(),
});
export type ModelOrigin = z.infer<typeof ModelOrigin>;

/**
 * 気づき（設計: Notion「気づきを遷移図に付ける」）。画面・手に付けて、遷移図を読めば一緒に読めるようにする。
 * 種類・効き方・状態は note と同じ（許可は人が確かめるまで AI に渡さない、危険操作は最初から渡す）
 */
export const ModelInsight = z.object({
  id: Id,
  /** danger = 押してはいけない / design = 作るときの気づき / run = 実行時の注意 / security = 通信から拾った受動の確認（net-findings） */
  kind: z.enum(['danger', 'design', 'run', 'security']),
  /** restrict = 制限 / info = 情報 / allow = 許可（AI が書いたものは人が確かめるまで効かない） */
  effect: z.enum(['restrict', 'info', 'allow']),
  /** 分かった事実を一行で（エラー文は本文の根拠に） */
  title: z.string().min(1),
  body: z.string().optional(),
  /** 画面の要素の話なら、その要素（役割と名前。名前の無い要素は selector） */
  target: z
    .object({ role: z.string().min(1), name: z.string().optional(), selector: z.string().min(1).optional() })
    .refine((target) => Boolean(target.name || target.selector), t('要素の名前か selector を指定してください'))
    .optional(),
  /** 権限で変わるものだけ。無ければ全アカウント */
  account: Id.optional(),
  /** unconfirmed = AI が書いた許可で、人が確かめていない / stale = 根拠が変わって古いかもしれない */
  status: z.enum(['active', 'unconfirmed', 'stale']).default('active'),
  /** by: ai = AI が書いた / human = 人が書いた / echo = echo が通信などから自動で付けた */
  source: z.object({ by: z.enum(['ai', 'human', 'echo']), from: z.string().optional() }),
  at: z.string(),
});
export type ModelInsight = z.infer<typeof ModelInsight>;

/** 端末の条件（無ければ全部の端末）。スマホだけ欄が閉じている、のように端末で作りが違う画面の手・目印に付ける */
const Devices = z.array(z.enum(DEVICE_IDS)).min(1);

/**
 * 画面の目印（#986）。「この画面に居る」と言える要素（役割＋名前）。テストの節は始まる前にこれで画面を確かめる。
 * 書かなければ echo が遷移図から選ぶ（screenMarks）。選び違いを直したいときだけ書く
 */
export const ScreenMark = z.object({
  role: z.string().min(1),
  name: z.string().min(1),
  devices: Devices.optional(),
});
export type ScreenMark = z.infer<typeof ScreenMark>;

export const ScreenKind = z.enum(['page', 'menu', 'dialog']);
export type ScreenKind = z.infer<typeof ScreenKind>;
export const SCREEN_KIND_LABEL: Record<ScreenKind, string> = { page: tc('kind', '画面'), menu: tc('kind', 'メニュー'), dialog: tc('kind', 'ダイアログ') };

export const ModelHand = z
  .object({
    id: Id,
    /** move = 移動（データを変えない）/ op = 操作（データを変える） */
    kind: z.enum(['move', 'op']),
    title: z.string().min(1),
    /** 行き先の画面。操作で分からなければ書かない（後ろは開始画面から辿り直す） */
    to: Id.optional(),
    steps: z.array(Step).min(1),
    /** 通れるアカウント。無ければ全員 */
    accounts: z.array(Id).optional(),
    /** 操作が作る値（名前 → 型紙。`{{token}}` は実行ごとの符号） */
    makes: z.record(ValueName, z.string().min(1)).optional(),
    /** 操作で作ったものを消す手 */
    cleanup: z.array(Step).optional(),
    /** 共有の状態を変えるので、他のテストと同時に走らせない */
    exclusive: z.boolean().optional(),
    /** 探検で辿り直して通らなかった（消さずに印を付ける） */
    stale: z.boolean().optional(),
    origin: ModelOrigin.optional(),
    /** この手についての気づき（戻れない・待ちが要る・押す前に要るもの等） */
    insights: z.array(ModelInsight).optional(),
    /** この手が変更し、戻すには別の操作が必要な状態。LLM・人が意味から付ける */
    changes: z.array(z.string().trim().min(1)).optional(),
    /** 通れる端末。無ければ全部の端末 */
    devices: Devices.optional(),
  })
  .superRefine((h, ctx) => {
    if (h.kind !== 'move') return;
    if (!h.to) ctx.addIssue({ code: 'custom', message: t('移動 {id}: 行き先（to）を書く', { id: h.id }) });
    if (h.makes || h.cleanup || h.exclusive) ctx.addIssue({ code: 'custom', message: t('移動 {id}: makes・cleanup・exclusive は操作だけが持つ', { id: h.id }) });
  });
export type ModelHand = z.infer<typeof ModelHand>;

export const ModelScreen = z.object({
  id: Id,
  title: z.string().min(1),
  /** URL のパス */
  path: z.string().min(1),
  /** 画面か、画面の上に開いたメニュー・ダイアログか（無ければ画面） */
  kind: ScreenKind.optional(),
  /** 開始画面（遷移図に 1 つ）。ここだけは URL を開いて入る */
  start: z.boolean().optional(),
  /** 見分けの素材（役割と名前の行。fingerprintSource の形） */
  signature: z.string().optional(),
  /** 届いたアカウント。無ければ全員 */
  accounts: z.array(Id).optional(),
  controls: z.array(ModelControl).optional(),
  /** この画面の目印。無ければ echo が選ぶ（screenMarks） */
  marks: z.array(ScreenMark).min(1).optional(),
  origin: ModelOrigin.optional(),
  /** この画面と、画面の要素についての気づき */
  insights: z.array(ModelInsight).optional(),
  /** この画面から出る手 */
  hands: z.array(ModelHand).default([]),
});
export type ModelScreen = z.infer<typeof ModelScreen>;

/**
 * 戻せない状態の戻し方。手の `changes` と同じ状態名で引く。その状態を変える手を使うテストは、最初にこの手で開始状態へ戻る。
 * 戻し方は対象ごとに違うので、当てずに、対象のコードを読むか人に聞いて残す。to は戻した後に居る画面（行き方はそこから辿る）
 */
export const StateReset = z.object({
  state: z.string().trim().min(1),
  steps: z.array(Step).min(1),
  to: Id.optional(),
  /** 使えるアカウント。無ければ全員（管理者しか開けない画面で戻すときなど） */
  accounts: z.array(Id).optional(),
});
export type StateReset = z.infer<typeof StateReset>;

export type Model = { screens: ModelScreen[]; resets?: StateReset[] };
export type ModelEntry = { ok: true; screen: ModelScreen; /** 手元のセキュリティの気づきを読めなかった */ securityUnread?: true } | { ok: false; file: string; error: string };

// ---- 読み書き ----

export function modelDir(project: Project): string {
  return path.join(project.root, 'model', 'screens');
}

function screenPath(project: Project, id: string): string {
  Id.parse(id);
  return path.join(modelDir(project), `${id}.yaml`);
}

export function readScreen(project: Project, id: string): ModelScreen {
  return withLocalSecurity(project, ModelScreen.parse(YAML.parse(fs.readFileSync(screenPath(project, id), 'utf8'))));
}

// セキュリティの気づきは共有する model/ から外し、手元だけで画面・手に重ねる。
function securityPath(project: Project, id: string): string {
  Id.parse(id);
  return path.join(projectLocalDir(project.root, 'security'), `${id}.json`);
}

function checkSecurityPath(file: string): void {
  const dir = path.dirname(file);
  const local = path.dirname(dir);
  for (const p of [local, dir, file, `${file}.tmp`, path.join(path.dirname(local), '.gitignore')]) {
    if (fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(t('セキュリティの気づきの保存先にリンクは使えません'));
  }
  // ふつうのファイルでなければ読まない（FIFO などで読み取りが終わらない）
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (st && !st.isFile()) throw new Error(t('セキュリティの気づきの保存先がふつうのファイルではありません'));
}

/** 書く前に、その場所が git で追跡されず実際に除外されているかを確かめる（追跡済み・!_local/ などで共有に混ざるなら書かない） */
function checkNotShared(file: string, projectDir: string): void {
  if (!repoIdentitySync(projectDir)) {
    if (outsideGit(projectDir)) return;
    throw new Error(t('セキュリティの気づきの保存先が git の除外になっていません'));
  }
  try {
    execFileSync('git', ['-C', projectDir, ...SAFE_GIT, 'check-ignore', '-q', '--', file], { env: gitEnv(), stdio: 'ignore', timeout: 5000 });
  } catch {
    throw new Error(t('セキュリティの気づきの保存先が git の除外になっていません'));
  }
}

// 信頼できないプロジェクトのリポジトリの設定で、コマンドを動かさない
const SAFE_GIT = ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false'];

/**
 * 手元の記録のうち git が追跡しているもの（_local/ を共有に入れたリポジトリなら他人が書いたもの）。確かめられなければ null。
 * 遷移図の読み込み・通信からの気づき 1 回で何度も読むので、同じフォルダの答えは少し覚えておく（main を止めない）
 */
const trackedCache = new Map<string, { at: number; tracked: Set<string> | null }>();
const TRACKED_TTL_MS = 2000;
/** git 管理外か（上のどこにも .git が無い）。git が無い・時間切れで repoIdentitySync が null のときと見分ける */
function outsideGit(dir: string): boolean {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return false;
    if (path.dirname(d) === d) return true;
  }
}

function trackedLocal(projectDir: string): Set<string> | null {
  const hit = trackedCache.get(projectDir);
  if (hit && Date.now() - hit.at < TRACKED_TTL_MS) return hit.tracked;
  let tracked: Set<string> | null;
  // 管理外なら追跡のしようがない。git の中なのに確かめられなければ null（読めない扱い）
  if (!repoIdentitySync(projectDir)) tracked = outsideGit(projectDir) ? new Set() : null;
  else {
    try {
      const out = execFileSync('git', ['-C', projectDir, ...SAFE_GIT, 'ls-files', '-z', '--', '_local/security', '_local/security-checked.json'], { encoding: 'utf8', env: gitEnv(), stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
      tracked = new Set(out.split('\0').filter(Boolean).map((f) => path.join(projectDir, f)));
    } catch {
      tracked = null;
    }
  }
  if (trackedCache.size > 50) trackedCache.clear();
  trackedCache.set(projectDir, { at: Date.now(), tracked });
  return tracked;
}

/** 読む・消す前に: 手元の記録が git で追跡されていれば触らない（書くときの checkNotShared と同じ線） */
function checkNotTracked(file: string): void {
  let local = path.dirname(file);
  while (path.basename(local) !== '_local' && path.dirname(local) !== local) local = path.dirname(local);
  const tracked = trackedLocal(path.dirname(local));
  if (!tracked || tracked.has(file)) throw new Error(t('セキュリティの気づきの記録が git で共有されています'));
}

const LocalSecurity = z.record(z.string(), z.array(ModelInsight));

function withLocalSecurity(project: Project, screen: ModelScreen, warn?: () => void): ModelScreen {
  const file = securityPath(project, screen.id);
  try {
    if (!fs.existsSync(file)) return screen;
    checkSecurityPath(file);
    checkNotTracked(file);
    const local = LocalSecurity.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
    for (const owner of [screen, ...screen.hands]) {
      const insights = (local[owner.id] ?? []).filter((i) => i.kind === 'security');
      if (insights.length) owner.insights = [...(owner.insights ?? []).filter((i) => i.kind !== 'security'), ...insights];
    }
  } catch {
    warn?.();
  }
  return screen;
}

// この PC で通信を見て受動の確認をした画面（画面 id → 確かめた時刻）。気づきが無い画面を「未確認」と見分ける
function securityCheckedPath(project: Project): string {
  const file = projectLocalDir(project.root, 'security-checked.json');
  for (const p of [path.dirname(file), file, `${file}.tmp`, path.join(path.dirname(path.dirname(file)), '.gitignore')]) {
    if (fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(t('セキュリティの気づきの保存先にリンクは使えません'));
  }
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (st && !st.isFile()) throw new Error(t('セキュリティの気づきの保存先がふつうのファイルではありません'));
  return file;
}

/** 読めない（壊れた・リンク・git で追跡されている）ときは {} を返して unread を呼ぶ（「気になる点なし」と取り違えないため） */
export function readSecurityChecked(project: Project, unread?: () => void): Record<string, string> {
  try {
    const file = securityCheckedPath(project);
    if (!fs.existsSync(file)) return {};
    checkNotTracked(file);
    return z.record(z.string(), z.string()).parse(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    unread?.();
    return {};
  }
}

function writeSecurityChecked(project: Project, next: Record<string, string>): void {
  const file = securityCheckedPath(project);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  ensureLocalIgnored(path.join(path.dirname(file), 'security'));
  checkNotShared(file, path.dirname(path.dirname(file)));
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(next), 'utf8');
  fs.renameSync(`${file}.tmp`, file);
}

export function markSecurityChecked(project: Project, ids: readonly string[], at: string = new Date().toISOString()): void {
  if (ids.length === 0) return;
  writeSecurityChecked(project, { ...readSecurityChecked(project), ...Object.fromEntries(ids.map((id) => [Id.parse(id), at])) });
}

/** 確かめた印を外す（気づきを保存できなかった画面を「気になる点なし」と出さない） */
export function unmarkSecurityChecked(project: Project, ids: readonly string[]): void {
  const cur = readSecurityChecked(project);
  if (!ids.some((id) => id in cur)) return;
  writeSecurityChecked(project, Object.fromEntries(Object.entries(cur).filter(([id]) => !ids.includes(id))));
}

/** 画面ごとの受動の確認（この PC）。count = 気づきの数、checkedAt = 通信を見て確かめた時刻、unread = 手元の記録を読めない */
export type SecurityStatus = { count: number; checkedAt: string | null; unread: boolean };

export function securityStatus(project: Project, loaded: { model: Model; securityUnread: readonly string[] }): Record<string, SecurityStatus> {
  let checkedUnread = false;
  const checked = readSecurityChecked(project, () => (checkedUnread = true));
  const unread = new Set(loaded.securityUnread);
  return Object.fromEntries(
    loaded.model.screens.map((s) => {
      const count = [s, ...s.hands].reduce((n, o) => n + (o.insights?.filter((i) => i.kind === 'security').length ?? 0), 0);
      // 確かめた印を読めないとき、気づきの無い画面は「気になる点なし」とも「未確認」とも言えない
      return [s.id, { count, checkedAt: checked[s.id] ?? null, unread: unread.has(s.id) || (checkedUnread && count === 0) }];
    }),
  );
}

/** 共有する画面と、手元に置く security の気づき（付け先の id ごと）に分ける */
function splitLocal(screen: ModelScreen): { shared: ModelScreen; local: Record<string, ModelInsight[]> } {
  const shared = ModelScreen.parse(screen);
  const local: Record<string, ModelInsight[]> = {};
  for (const owner of [shared, ...shared.hands]) {
    const security = owner.insights?.filter((i) => i.kind === 'security') ?? [];
    if (security.length) local[owner.id] = security;
    if (owner.insights) {
      owner.insights = owner.insights.filter((i) => i.kind !== 'security');
      if (!owner.insights.length) delete owner.insights;
    }
  }
  return { shared, local };
}

function writeLocalSecurity(project: Project, id: string, local: Record<string, ModelInsight[]>): void {
  const file = securityPath(project, id);
  if (Object.keys(local).length) {
    checkSecurityPath(file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    ensureLocalIgnored(path.dirname(file));
    checkNotShared(file, path.dirname(path.dirname(path.dirname(file))));
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(local), 'utf8');
    fs.renameSync(`${file}.tmp`, file);
  } else if (fs.existsSync(file)) {
    checkSecurityPath(file);
    // 読めなかった記録（追跡済み・壊れた）は重ねていないので、空になったのではない。消さずに残す
    try {
      checkNotTracked(file);
      LocalSecurity.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch {
      return;
    }
    fs.rmSync(file, { force: true });
  }
}

// ファイル操作の例外文は絶対パスを含むので、定型の理由に置き換える
function localProblem(id: string, e: unknown): string {
  return t('手元のセキュリティの気づきを保存できません（{id}）: {error}', { id, error: e instanceof Error && !(e as NodeJS.ErrnoException).code ? e.message : t('書き込めません') });
}

function writeShared(project: Project, screen: ModelScreen): void {
  fs.mkdirSync(modelDir(project), { recursive: true });
  // 人が書き足したコメント・並びを残し、変わったところだけ書き換える
  writeYamlKeeping(screenPath(project, screen.id), screen, (raw) => [ModelScreen.parse(raw), screen]);
  screenFileCache.delete(screenPath(project, screen.id));
}

/**
 * 画面を書く。セキュリティの気づきは手元（_local/security）に分ける。手元の分が書けなくても共有の model/ は書き、
 * その問題の文を返す（書けたら null。手元の前のファイルはそのまま残る）
 */
export function writeScreen(project: Project, screen: ModelScreen): string | null {
  const { shared, local } = splitLocal(screen);
  let problem: string | null = null;
  try {
    writeLocalSecurity(project, shared.id, local);
  } catch (e) {
    problem = localProblem(shared.id, e);
  }
  writeShared(project, shared);
  return problem;
}

/**
 * security の気づきを足す・直す・消すとき用。手元の分を全部書けてから共有の model/ を書く。
 * どこかで失敗したら、書いた手元・共有を元に戻して投げる（失敗と出たのに共有だけ変わる・移した気づきが消える、を起こさない）
 */
export function writeScreensLocalFirst(project: Project, screens: readonly ModelScreen[]): void {
  const parts = screens.map(splitLocal);
  const done: { file: string; text: string | null }[] = [];
  const snapshot = (file: string) => ({ file, text: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null });
  let id = '';
  let sharing = false;
  try {
    for (const { shared, local } of parts) {
      id = shared.id;
      // 手元は一時ファイルから置き換えるので、失敗した分は元のまま。戻すのは書けた分だけ。
      // 退避で読む前にリンク・ふつうのファイルかを確かめる（断る保存先を読まない）
      const file = securityPath(project, id);
      checkSecurityPath(file);
      const before = snapshot(file);
      writeLocalSecurity(project, id, local);
      done.push(before);
    }
    sharing = true;
    for (const { shared } of parts) {
      id = shared.id;
      done.push(snapshot(screenPath(project, id)));
      writeShared(project, shared);
    }
  } catch (e) {
    for (const b of done.reverse()) {
      try {
        if (b.text === null) fs.rmSync(b.file, { force: true });
        else fs.writeFileSync(b.file, b.text, 'utf8');
      } catch {
        /* 戻せなかった分は残る（次の読み込みで見える） */
      }
    }
    throw new Error(sharing ? t('遷移図の画面を保存できません（{id}）', { id }) : localProblem(id, e));
  }
}

export function deleteScreen(project: Project, id: string): void {
  fs.rmSync(screenPath(project, id), { force: true });
  screenFileCache.delete(screenPath(project, id));
  // 手元の気づきを消せなくても（リンク・権限）、共有の画面の削除は止めない
  try {
    const file = securityPath(project, id);
    if (!fs.existsSync(file)) return;
    checkSecurityPath(file);
    fs.rmSync(file, { force: true });
  } catch {
    /* 残ったファイルは画面が無いので読まれない */
  }
}

/**
 * 画面ファイルを読んで型に通した結果の覚え（ファイルのパス → 変更時刻・大きさと中身）。
 * タブの切り替え・ページの移動のたびに遷移図を読むので、変わっていないファイルの YAML を毎回読み直さない（画面が増えるほど本体が止まる）。
 * 渡すのは写し（呼ぶ側が書き換えても覚えが変わらない）。この PC だけの気づきは毎回重ねる（別のファイルなので）。
 * 時刻の刻みが粗いファイル置き場（ext4・SMB・exFAT）では、同じ刻みの中の同じ大きさの書き換えを見分けられないので、
 * 変えてから RECENT_MS 以内のファイルは覚えを使わない
 */
const screenFileCache = new Map<string, { stamp: string; screen: ModelScreen }>();
const RECENT_MS = 2000;

function readScreenFile(file: string): ModelScreen {
  const st = fs.statSync(file, { bigint: true });
  const stamp = `${st.mtimeNs}:${st.ctimeNs}:${st.size}:${st.ino}`;
  const changedAt = Number((st.mtimeNs > st.ctimeNs ? st.mtimeNs : st.ctimeNs) / 1_000_000n);
  const settled = Date.now() - changedAt > RECENT_MS;
  const hit = screenFileCache.get(file);
  if (settled && hit && hit.stamp === stamp) return structuredClone(hit.screen);
  const screen = ModelScreen.parse(YAML.parse(fs.readFileSync(file, 'utf8')));
  if (settled) screenFileCache.set(file, { stamp, screen });
  else screenFileCache.delete(file);
  return structuredClone(screen);
}

/** 一覧から消えた画面ファイルの覚えを捨てる（ブランチの切り替えで溜めない） */
function forgetMissingScreens(dir: string, present: readonly string[]): void {
  const keep = new Set(present.map((f) => path.join(dir, f)));
  for (const file of screenFileCache.keys()) if (path.dirname(file) === dir && !keep.has(file)) screenFileCache.delete(file);
}

/** 壊れたファイルは例外にせず error として返す（画面を落とさない） */
export function listScreens(project: Project): ModelEntry[] {
  const dir = modelDir(project);
  if (!fs.existsSync(dir)) return [];
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'))
    .sort();
  forgetMissingScreens(dir, files);
  return files.map((f) => {
    try {
      let unread = false;
      const screen = withLocalSecurity(project, readScreenFile(path.join(dir, f)), () => (unread = true));
      return { ok: true as const, screen, ...(unread ? { securityUnread: true as const } : {}) };
    } catch (e) {
      return { ok: false as const, file: f, error: e instanceof Error ? e.message : String(e) };
    }
  });
}

/**
 * 読めた画面だけの遷移図。読めなかったファイルと整合の問題は problems に並べる。
 * 手元のセキュリティの気づきを読めなかった画面は securityUnread（テストや実行を止める problems には入れない）
 */
export function loadModel(project: Project): { model: Model; problems: string[]; securityUnread: string[] } {
  const entries = listScreens(project);
  const problems = entries.filter((e): e is Extract<ModelEntry, { ok: false }> => !e.ok).map((e) => t('{file}: 読み込めません — {error}', { file: e.file, error: e.error }));
  const securityUnread = entries.flatMap((e) => (e.ok && e.securityUnread ? [e.screen.id] : []));
  const { resets, problems: resetProblems } = readResets(project);
  const model: Model = { screens: entries.filter((e): e is Extract<ModelEntry, { ok: true }> => e.ok).map((e) => e.screen), ...(resets.length > 0 ? { resets } : {}) };
  const accounts = new Set([DEFAULT_ACCOUNT, ...project.readConfig().accounts.map((a) => a.id)]);
  const badTo = resets.filter((r) => r.to && !model.screens.some((s) => s.id === r.to)).map((r) => t('戻し方「{state}」: 画面 {to} が遷移図にありません', { state: r.state, to: String(r.to) }));
  return { model, problems: [...problems, ...resetProblems, ...badTo, ...checkModel(model, accounts)], securityUnread };
}

/** この PC だけの気づき（security）を外した写し。実行計画など、外へ出たり残ったりするものに渡す */
export function withoutLocalInsights(model: Model): Model {
  const keep = <T extends { insights?: ModelInsight[] }>(o: T): T => {
    const insights = o.insights?.filter((i) => i.kind !== 'security');
    const { insights: _drop, ...rest } = o;
    return (insights?.length ? { ...rest, insights } : rest) as T;
  };
  return { ...model, screens: model.screens.map((s) => ({ ...keep(s), hands: s.hands.map(keep) })) };
}

/**
 * 同じ手かを比べる形。この PC だけの気づき（security）と空の insights を外し、項目の順を型の順にそろえる
 * （実行計画に残した手 = withoutLocalInsights を通したものと、読み直した手を同じ線で比べる）。型に合わなければ null
 */
export function handFingerprint(hand: unknown): string | null {
  const parsed = ModelHand.safeParse(hand);
  if (!parsed.success) return null;
  const { insights, ...rest } = parsed.data;
  const kept = insights?.filter((i) => i.kind !== 'security');
  return JSON.stringify(kept?.length ? { ...rest, insights: kept } : rest);
}

// ---- 戻し方（model/resets.yaml）----

function resetsPath(project: Project): string {
  return path.join(project.root, 'model', 'resets.yaml');
}

/** 壊れていれば読めた分と問題を返す（遷移図の読み込みを止めない） */
export function readResets(project: Project): { resets: StateReset[]; problems: string[] } {
  let raw: unknown;
  try {
    raw = YAML.parse(fs.readFileSync(resetsPath(project), 'utf8'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { resets: [], problems: [] };
    return { resets: [], problems: [t('{file}: 読み込めません — {error}', { file: 'resets.yaml', error: e instanceof Error ? e.message : String(e) })] };
  }
  const parsed = z.array(StateReset).safeParse(raw ?? []);
  if (!parsed.success) return { resets: [], problems: [t('{file}: 読み込めません — {error}', { file: 'resets.yaml', error: parsed.error.message })] };
  return { resets: parsed.data, problems: [] };
}

/** 書き直す前に読む。壊れていれば throw（読めた分だけで上書きして、ほかの戻し方を失わない） */
function readableResets(project: Project): StateReset[] {
  const { resets, problems } = readResets(project);
  if (problems.length > 0) throw new Error(problems.join('\n'));
  return resets;
}

/** 状態の戻し方を残す（同じ状態なら同じ位置で置き換え） */
export function setReset(project: Project, reset: StateReset): void {
  const parsed = StateReset.parse(reset);
  const all = readableResets(project);
  // 流す順はファイルの順なので、置き換えは同じ位置で
  const at = all.findIndex((r) => r.state === parsed.state);
  const next = at >= 0 ? all.map((r, i) => (i === at ? parsed : r)) : [...all, parsed];
  fs.mkdirSync(path.dirname(resetsPath(project)), { recursive: true });
  fs.writeFileSync(resetsPath(project), YAML.stringify(next), 'utf8');
}

/** 消したら true */
export function removeReset(project: Project, state: string): boolean {
  const all = readableResets(project);
  const rest = all.filter((r) => r.state !== state);
  if (rest.length === all.length) return false;
  fs.writeFileSync(resetsPath(project), YAML.stringify(rest), 'utf8');
  return true;
}

// ---- 手の読み書き（画面のファイルごと書く） ----

/** 画面に手を足して書く。id が既にあるものと重なれば例外 */
export function addHand(project: Project, screenId: string, hand: ModelHand): ModelScreen {
  const { model } = loadModel(project);
  const screen = findScreen(model, screenId);
  if (!screen) throw new Error(t('画面「{id}」が遷移図にありません', { id: screenId }));
  if (findHand(model, hand.id) || findScreen(model, hand.id)) throw new Error(t('id「{id}」は既に遷移図にあります', { id: hand.id }));
  screen.hands.push(ModelHand.parse(hand));
  writeScreen(project, screen);
  return screen;
}

/** 手を書き換える（手順・後始末・名前など）。無ければ例外 */
export function updateHand(project: Project, handId: string, patch: Partial<Omit<ModelHand, 'id'>>): { screen: ModelScreen; hand: ModelHand } {
  const { model } = loadModel(project);
  const hit = findHand(model, handId);
  if (!hit) throw new Error(t('手「{id}」が遷移図にありません', { id: handId }));
  const next = ModelHand.parse({ ...hit.hand, ...patch, id: handId });
  hit.screen.hands = hit.screen.hands.map((h) => (h.id === handId ? next : h));
  writeScreen(project, hit.screen);
  return { screen: hit.screen, hand: next };
}

/** 手を消す。無ければ何もしない。消した手を返す */
export function removeHand(project: Project, handId: string): { screen: ModelScreen; hand: ModelHand } | undefined {
  const { model } = loadModel(project);
  const hit = findHand(model, handId);
  if (!hit) return undefined;
  hit.screen.hands = hit.screen.hands.filter((h) => h.id !== handId);
  writeScreen(project, hit.screen);
  return hit;
}

/**
 * 手の種類。データを変える語（入力・作成など）を含まず、別の画面へ行き、作る値・後始末・排他が無ければ移動。それ以外は操作
 */
export function handKindOf(input: { steps: Step[]; from: string; to?: string; makes?: unknown; cleanup?: unknown[]; exclusive?: boolean }): ModelHand['kind'] {
  const changes = viaChangesState(input.steps) || (input.cleanup?.length ?? 0) > 0 || !!input.makes || !!input.exclusive;
  return !changes && input.to && input.to !== input.from ? 'move' : 'op';
}

/** 新しい画面・手の id（s-xxxxxx / h-xxxxxx） */
export function newModelId(kind: 'screen' | 'hand' | 'insight'): string {
  return `${kind === 'screen' ? 's' : kind === 'hand' ? 'h' : 'i'}-${crypto.randomBytes(3).toString('hex')}`;
}

// ---- 検査 ----

/** 開始画面が 1 つ・id が重ならない・行き先の画面がある・アカウントを知っている */
export function checkModel(model: Model, accounts?: Set<string>): string[] {
  const problems: string[] = [];
  if (model.screens.length === 0) return problems;
  const ids = new Set<string>();
  for (const s of model.screens) {
    if (ids.has(s.id)) problems.push(t('画面 {id}: id が重なっています', { id: s.id }));
    ids.add(s.id);
  }
  const starts = model.screens.filter((s) => s.start);
  if (starts.length !== 1) problems.push(t('開始画面（start: true）は遷移図に 1 つ（いま {n} 個）', { n: starts.length }));
  const handIds = new Set<string>();
  for (const s of model.screens) {
    for (const a of s.accounts ?? []) if (accounts && !accounts.has(a)) problems.push(t('画面 {id}: アカウント「{account}」が project.yaml にありません', { id: s.id, account: a }));
    for (const h of s.hands) {
      if (handIds.has(h.id) || ids.has(h.id)) problems.push(t('手 {id}: id が重なっています', { id: h.id }));
      handIds.add(h.id);
      if (h.to && !ids.has(h.to)) problems.push(t('手 {id}（画面 {screen}）: 行き先の画面「{to}」がありません', { id: h.id, screen: s.id, to: h.to }));
      for (const a of h.accounts ?? []) if (accounts && !accounts.has(a)) problems.push(t('手 {id}: アカウント「{account}」が project.yaml にありません', { id: h.id, account: a }));
    }
  }
  return problems;
}

// ---- 引く ----

/** 手の行き先の画面と、手を出す画面 */
export function handsTo(model: Model, screenId: string): Array<{ screen: ModelScreen; hand: ModelHand }> {
  const out: Array<{ screen: ModelScreen; hand: ModelHand }> = [];
  for (const screen of model.screens) for (const hand of screen.hands) if (hand.to === screenId) out.push({ screen, hand });
  return out;
}

export function startScreen(model: Model): ModelScreen | undefined {
  return model.screens.find((s) => s.start);
}

export function findScreen(model: Model, id: string): ModelScreen | undefined {
  return model.screens.find((s) => s.id === id);
}

/** 手と、その手が出る画面 */
export function findHand(model: Model, id: string): { screen: ModelScreen; hand: ModelHand } | undefined {
  for (const screen of model.screens) {
    const hand = screen.hands.find((h) => h.id === id);
    if (hand) return { screen, hand };
  }
  return undefined;
}

const allows = (list: string[] | undefined, account: string) => !list || list.length === 0 || list.includes(account);

/** 画面か手が、そのアカウントに開かれているか（accounts が無ければ全員） */
export function allowsAccount(list: string[] | undefined, account: string): boolean {
  return allows(list, account);
}

/**
 * 画面 from から画面 to までの、そのアカウントが通れる移動の最短の並び。
 * from が無い（まだブラウザを開いていない・いまの画面が分からない）か、from から届かなければ開始画面から辿り、
 * そのときは先頭に開始画面を開く手を置く。届かなければ null。
 * opts.ops なら操作の手（作る・入力する）も通る（仕事が見つけた画面へ行くとき。作ったものが残りうる）。
 * opts.device は節を開く端末。端末の条件（devices）がある手は、その端末のときだけ通る。
 */
export function routeTo(model: Model, from: string | undefined, to: string, account: string, opts: { ops?: boolean; avoidChanges?: string[]; device?: string } = {}): FlatStep[] | null {
  const start = startScreen(model);
  const avoid = new Set(opts.avoidChanges ?? []);
  const bfs = (origin: string, safe: boolean): ModelHand[] | null => {
    if (origin === to) return [];
    const prev = new Map<string, ModelHand>();
    const seen = new Set([origin]);
    const queue = [origin];
    while (queue.length > 0) {
      const at = queue.shift() as string;
      const screen = findScreen(model, at);
      if (!screen || !allows(screen.accounts, account)) continue;
      for (const h of screen.hands) {
        if (safe && h.changes?.some((state) => avoid.has(state))) continue;
        if ((h.kind !== 'move' && !opts.ops) || h.stale || !h.to || !allows(h.accounts, account) || seen.has(h.to)) continue;
        // 端末の条件がある手は、その端末と決まっているときだけ通る（実行の端末に任せた節では通らない）
        if (h.devices && !(opts.device && (h.devices as string[]).includes(opts.device))) continue;
        const next = findScreen(model, h.to);
        if (!next || !allows(next.accounts, account)) continue;
        seen.add(h.to);
        prev.set(h.to, h);
        if (h.to === to) {
          const path: ModelHand[] = [];
          for (let cur = to; cur !== origin; ) {
            const step = prev.get(cur) as ModelHand;
            path.unshift(step);
            cur = findHand(model, step.id)?.screen.id as string;
          }
          return path;
        }
        queue.push(h.to);
      }
    }
    return null;
  };
  const flat = (hands: ModelHand[]): FlatStep[] => hands.flatMap((h) => h.steps.map((step) => ({ step, sourceNode: h.id, sourceTitle: h.title })));
  // 別の開始経路を含めて、同じ状態を変えない行き方を先に探す。
  for (const safe of avoid.size ? [true, false] : [false]) {
    if (from && findScreen(model, from)) {
      const r = bfs(from, safe);
      if (r) return flat(r);
    }
    if (start && allows(start.accounts, account)) {
      const r = bfs(start.id, safe);
      if (r) return [{ step: { action: 'goto', path: start.path, describe: t('「{title}」を開く', { title: start.title }) }, sourceNode: start.id, sourceTitle: start.title }, ...flat(r)];
    }
  }
  return null;
}

/** 行き方で既に変えた状態を、使う手でもう一度変えてしまう。 */
export function routeChangeConflicts(model: Model, route: FlatStep[], changes: string[]): string[] {
  const states = new Set(changes);
  return [...new Set(route.flatMap((f) => findHand(model, f.sourceNode)?.hand.changes ?? []).filter((s) => states.has(s)))];
}

// ---- 目印（#986）----

/** 目印にする役割。名前で 1 つに決まりやすいもの */
const MARK_ROLES = new Set(['tab', 'textbox', 'searchbox', 'combobox', 'heading', 'navigation', 'dialog', 'menu', 'menuitem', 'button', 'link', 'checkbox', 'radio', 'switch']);
/** 画面の作りを表す役割（中身の行より先に選ぶ） */
const FRAME_ROLES = new Set(['tab', 'textbox', 'searchbox', 'combobox', 'heading', 'navigation', 'dialog', 'menu']);
/** 目印の数の上限（多いほど画面の小さな違いで「欠けた」になる） */
export const MAX_MARKS = 5;
/** 押す・入れる手（最初の手の相手は、その画面に載っている） */
const TOUCH_ACTIONS = new Set(['click', 'fill', 'select', 'check', 'uncheck', 'upload', 'hover', 'press', 'drag']);

type MarkRef = { role: string; name: string };
const markKey = (m: MarkRef) => `${m.role}\u0000${m.name}`;
/** 値・件数（数字は # に潰してある）・{{値}} の名前は、走らせるたびに変わるので目印にしない */
const steadyName = (name: string) => name.trim().length > 0 && !name.includes('#') && !/\d/.test(name) && !name.includes('{{');

/** 見分けの素材の行（`- role "name": 値`）から、役割と名前。値は捨てる */
function signatureRefs(signature: string | undefined): MarkRef[] {
  const out: MarkRef[] = [];
  for (const line of (signature ?? '').split('\n')) {
    const m = /^- ([a-z]+) "((?:[^"\\]|\\.)*)"/.exec(line.trim());
    if (m && MARK_ROLES.has(m[1]) && steadyName(m[2])) out.push({ role: m[1], name: m[2].replace(/\\(.)/g, '$1') });
  }
  return out;
}

function screenRefs(screen: ModelScreen): MarkRef[] {
  const controls = (screen.controls ?? []).filter((c) => MARK_ROLES.has(c.role) && steadyName(c.name)).map((c) => ({ role: c.role, name: c.name }));
  return [...signatureRefs(screen.signature), ...controls];
}

/**
 * 画面の目印（#986）。画面に marks があればそれ。無ければ遷移図から選ぶ:
 * その画面から出る手が最初に触る要素 → 同じパスの別の画面には無い要素（別の画面が無ければ、画面の作りの要素）の順に、MAX_MARKS 個まで。
 * 値・件数・{{値}} の入った名前は選ばない。exclude（確認の節が確かめる要素）は選ばない:
 * 目印に入れると、製品からその要素が消えた不具合が「始める前の状態を作れなかった」に化ける
 */
export function screenMarks(model: Model, screenId: string, opts: { exclude?: readonly MarkRef[] } = {}): ScreenMark[] {
  const screen = findScreen(model, screenId);
  if (!screen) return [];
  const excluded = new Set((opts.exclude ?? []).map(markKey));
  if (screen.marks) return screen.marks.filter((m) => !excluded.has(markKey(m)));
  const own = new Map(screenRefs(screen).map((m) => [markKey(m), m]));
  const out: ScreenMark[] = [];
  const picked = new Map<string, ScreenMark>();
  const take = (m: MarkRef, devices?: ModelHand['devices'], fromHand = false) => {
    const k = markKey(m);
    const had = picked.get(k);
    // 同じ要素を触る手が端末ごとにあれば、端末は合わせる。条件の無い手が 1 つでもあれば全部の端末
    if (had) {
      if (!fromHand) return;
      if (!had.devices) return;
      if (!devices) delete had.devices;
      else had.devices = [...new Set([...had.devices, ...devices])];
      return;
    }
    if (out.length >= MAX_MARKS || excluded.has(k) || !own.has(k)) return;
    const mark: ScreenMark = { role: m.role, name: m.name, ...(devices ? { devices: [...devices] } : {}) };
    picked.set(k, mark);
    out.push(mark);
  };
  // 端末の条件がある手（スマホだけ「欄を開く」等）が触る要素は、その端末だけの目印にする
  for (const h of screen.hands) {
    const first = h.steps[0] as { action: string; role?: unknown; name?: unknown } | undefined;
    if (h.stale || !first || !TOUCH_ACTIONS.has(first.action)) continue;
    if (typeof first.role === 'string' && typeof first.name === 'string' && steadyName(first.name)) take({ role: first.role, name: first.name }, h.devices, true);
  }
  const siblings = model.screens.filter((s) => s.id !== screen.id && s.path === screen.path);
  const theirs = new Set(siblings.flatMap((s) => screenRefs(s).map(markKey)));
  const rest = [...own.values()].filter((m) => siblings.length > 0 ? !theirs.has(markKey(m)) : FRAME_ROLES.has(m.role));
  // 画面の作りの要素を先に（一覧の行のボタンより変わりにくい）
  for (const m of [...rest.filter((m) => FRAME_ROLES.has(m.role)), ...rest.filter((m) => !FRAME_ROLES.has(m.role))]) take(m);
  return out;
}
