/** プロトコルの版。互換の無い変更で上げる。デスクトップは今の版と 1 つ前の版に対応する */
export const PROTOCOL_VERSION = 1;

/** サーバーが自分の版と対応機能を申告する場所。認証は要らない */
export const DISCOVERY_PATH = '/.well-known/gnosis-echo';

/**
 * 機能。サーバーは対応しているものだけを申告し、デスクトップは申告された機能だけを画面に出す。
 * 自前のサーバーは一部だけ作っても使える。
 *   blobs:   サインインしたユーザーごとの箱にバイト列を世代つきで出し入れする（設定・共通のセッションの共有）。大きさと件数に上限（GET /v1/usage）
 *   workspaces: サインインしたユーザーが所属するワークスペース（チーム）の一覧
 *   workspace-blobs: ワークスペースごとの箱（実行記録と証拠の共有）。追記だけ・消せるのは書いた本人か管理者・消した跡・使った量
 *   code-review: ワークスペース内のレビューの札・受け手・貸し出し（本文は送らない）
 *   webhook: CI などの外から、決まったテストをサーバーで始める（実行トークン。v0.4 のサーバー実行の入口）
 *   vault-tokens: CI などアプリの無いところが、CI の鍵の箱（blobs の vault/ci/<box>/ の下。暗号化したまま）を読むだけのトークン
 *   mobile:  vault-tokens の scope: 'mobile'（スマホの箱 mobile/<box>/ だけを読み書きするトークン）と、スマホの画面の置き場からの CORS
 *   mail:    ワークスペースの契約で、サーバーが配るテスト用の受信箱（echo-mail）を読む（mail.ts）
 *   ai:      ワークスペースの契約で、サーバーが用意する AI を使う（利用者は API キーを持たない。ai.md）
 *   billing: ワークスペースのプランを見る・支払いの画面（Stripe の Checkout・Customer Portal）の URL をもらう（gnosis のサーバーだけ。自前のサーバーは申告しなくてよい）
 *   credits: ワークスペースのクレジット（使った分だけサーバー費用がかかる機能をまかなう残り）の残りと内訳を見る。クレジットでまかなわないサーバーは申告しない
 */
export const FEATURES = ['blobs', 'workspaces', 'workspace-blobs', 'webhook', 'code-review', 'mail', 'mail-connectors', 'vault-tokens', 'mobile', 'ai', 'billing', 'credits'] as const;
export type Feature = (typeof FEATURES)[number];

export type Discovery = {
  protocol: number;
  features: string[];
  /** サインインの発行元（OIDC）。省けばデスクトップの設定のものを使う */
  auth?: { issuer: string; clientId: string };
};

/** エラーの本文は { error: <コード> }。状態コードとの組み合わせは README の表 */
export const ERROR_CODES = [
  'unauthorized', // 401 トークンが無い・確かめられない
  'not_found', // 404
  'bad_name', // 400 名前の規則に合わない
  'bad_request', // 400 本文の形が違う（webhook の依頼など。何が違うかは detail に）
  'precondition_required', // 428 書き換え・削除に世代が無い
  'conflict', // 412 世代が合わない（別の端末が先に書いた。読み直してまとめてから書き直す）
  'too_large', // 413
  'method_not_allowed', // 405
  'rate_limited', // 429 実行トークンの 1 時間あたりの回数を超えた（Retry-After に秒）
  'not_available', // 403 この利用者には使えない（プランなど。理由はサーバーが決め、デスクトップは決まった扱いで出す）
  'over_quota', // 403 箱の上限（大きさ・件数）を超える書き込み。消して空ければ書ける（not_available とは別）
  'forbidden', // 403 権限が無い（管理者だけ・書いた本人だけ・追記だけ）。理由は detail に（FORBIDDEN_DETAILS）
  'internal', // 500
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];
export type ErrorBody = { error: ErrorCode | string; detail?: string };

/** GET /v1/me */
export type Me = { sub: string };

/**
 * GET /v1/blobs?prefix= の 1 件。name は箱の中での名前、generation は 10 進の数字の文字列（'0' は「まだ無い」）。
 * by は書いた人の sub（ワークスペースの箱だけ。サーバーが付けるので偽れない）
 */
export type BlobEntry = { name: string; generation: string; size: number; updated: string; by?: string };
/**
 * 一覧は名前の順に、サーバーが決めた件数まで（gnosis のサーバーは 1000 件）。
 * 続きがあれば next（そのページの最後の名前）が付くので、after=<next> で続きを読む。next が無ければそこまでで全部
 */
export type BlobList = { items: BlobEntry[]; next?: string };

/** GET /v1/usage。ユーザーの箱の大きさ（バイト）と件数、その上限（0 は「上限なし」）。超える PUT は 403 over_quota */
export type UserUsage = { bytes: number; limit: number; objects: number; maxObjects: number };

/** PUT /v1/blobs/<name> の結果。ETag にも同じ世代が "<世代>" で付く */
export type PutResult = { generation: string };

// ---- workspaces / workspace-blobs（チームで結果を共有する箱）----
//
// ワークスペースはサインインの発行元の組織（Clerk なら Organization）。所属していないワークスペースは、有っても無くても何でも 404。
// 箱の出し入れ・名前の規則・世代・一覧の続きは blobs と同じ。違うのは次のところ:
//   - 追記だけ: PUT は If-None-Match: * だけ。If-Match は 403 forbidden / detail: append_only（記録を後から書き換えさせない）
//   - 書くたびに契約を確かめる: 無い・切れたら 403 not_available / detail: no_contract。読む・一覧・消すは契約が無くてもできる
//   - 容量を超える PUT は 403 over_quota
//   - DELETE は書いた本人（一覧の by）か管理者（role: admin）だけ。ほかは 403 forbidden / detail: not_writer。消した跡が残る
//   - DELETE の ?reason= は deleted（既定）か quota（容量を空けるためにアプリが消す）。ほかは 400 bad_request
//   - 期限で消すのは runs/<runId>/evidence/ の下だけ（サーバーが消し、跡の reason は expired・deletedBy は ""）

/** GET /v1/workspaces の 1 件。id は発行元の組織の id。role は admin か member（発行元の独自の役はサーバーがどちらかに寄せる） */
export type Workspace = { id: string; name: string; role: 'admin' | 'member' | string };
export type WorkspaceList = { items: Workspace[] };

/**
 * GET /v1/workspaces/<id>/usage。bytes・objects は使った量、limit は容量（バイト。0 は「上限なし」）。
 * contract は active（契約あり）/ none（契約が無い・切れた。書けない）/ not_required（契約を見ないサーバー。セルフホストで DB を置かないときなど）。
 * plan は契約のプラン、evidenceDays は証拠（runs/<runId>/evidence/ の下）を残す日数（0 か無ければ消さない）
 */
export type WorkspaceUsage = {
  bytes: number;
  limit: number;
  objects: number;
  contract: WorkspaceContract;
  plan?: string;
  evidenceDays?: number;
};
export const WORKSPACE_CONTRACTS = ['active', 'none', 'not_required'] as const;
export type WorkspaceContract = (typeof WORKSPACE_CONTRACTS)[number];

/**
 * 403 forbidden の detail。append_only: ワークスペースの箱を書き換えようとした・not_writer: 書いた本人でも管理者でもないのに消そうとした・
 * not_admin: 管理者だけの口（billing の checkout など）
 */
export const FORBIDDEN_DETAILS = ['append_only', 'not_writer', 'not_admin'] as const;
/** 403 not_available の detail のうち、ワークスペースの契約が無い・切れたとき */
export const NO_CONTRACT = 'no_contract';
/** 403 not_available の detail のうち、ワークスペースのクレジットの残りが無いとき（足されるまで。どの機能でも同じ） */
export const NO_CREDITS = 'no_credits';

/**
 * 消した理由。deleted: 人が消した（DELETE の既定）・quota: 容量を空けるためにアプリが消した（DELETE ?reason=quota）・
 * expired: 証拠を残す日数を過ぎたのでサーバーが消した（deletedBy は ""）
 */
export const DELETE_REASONS = ['deleted', 'quota', 'expired'] as const;
export type DeleteReason = (typeof DELETE_REASONS)[number];
/** DELETE の ?reason= に渡せるもの（expired はサーバーだけが付ける） */
export const DELETE_REQUEST_REASONS = ['deleted', 'quota'] as const;

/**
 * GET /v1/workspaces/<id>/deletions?prefix=&after= の 1 件（消した跡）。古い順にサーバーが決めた件数まで（gnosis のサーバーは 1000 件）。
 * seq は 20 桁の 10 進の文字列（文字の順 = 並び）。続きは after=<next>。by は書いた人、deletedBy は消した人
 */
export type BoxDeletion = { seq: string; name: string; size: number; by: string; deletedBy: string; deletedAt: string; reason: DeleteReason };
export type BoxDeletionList = { items: BoxDeletion[]; next?: string };
/** 消した跡の seq の形 */
export const DELETION_SEQ = /^[0-9]{20}$/;

/** 期限で消える証拠の置き場（runs/<runId>/evidence/ の下）か。run.json・records/・files/ は期限で消えない */
export function isEvidenceName(name: string): boolean {
  return /^runs\/[^/]+\/evidence\//.test(name);
}

/** 箱の中の名前を URL の path に。workspace を渡せばそのワークスペースの箱 */
export function blobPath(name: string, workspace?: string): string {
  const encoded = name.split('/').map(encodeURIComponent).join('/');
  return `${boxRoot(workspace)}/${encoded}`;
}

/** 一覧の URL（prefix と、続きの after）。workspace を渡せばそのワークスペースの箱 */
export function blobListPath(prefix: string, o: { workspace?: string; after?: string } = {}): string {
  const q = new URLSearchParams({ prefix });
  if (o.after) q.set('after', o.after);
  return `${boxRoot(o.workspace)}?${q}`;
}

function boxRoot(workspace?: string): string {
  return workspace === undefined ? '/v1/blobs' : `/v1/workspaces/${encodeURIComponent(workspace)}/blobs`;
}

/** 名前の 1 段。a-z A-Z 0-9 _ - で始まり、. を含めてよい。100 文字まで */
const SEGMENT = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}$/;
export const MAX_NAME_LENGTH = 512;
export const MAX_NAME_DEPTH = 8;

/** 名前は / 区切りで 8 段・512 文字まで。. で始まる段（.. を含む）と .__gen で終わる段は使えない */
export function validName(name: string): boolean {
  if (!name || name.length > MAX_NAME_LENGTH) return false;
  const parts = name.split('/');
  return parts.length <= MAX_NAME_DEPTH && parts.every((p) => SEGMENT.test(p) && !p.endsWith('.__gen'));
}

// ---- vault-tokens（アプリの無いところから共有の秘密を読む）----
//
// CI はアプリもサインインの画面も持たない。アプリは CI の鍵ごとに「箱」（blobs の vault/ci/<box>/ の下）を作り、
// テスト先ごとに選んだ秘密だけを、その箱だけの鍵で暗号化して置く（サーバーは中を読めない）。
// サーバーは、その箱を読むだけのトークンを出す。トークンでできるのは、作った人の箱の vault/ci/<box>/ の下の GET（一覧と中身）だけ。
// 書き込み・削除・ほかの場所（ほかの箱・共有の本体を含む）・/v1/me・ワークスペースには使えない（401）。
// 箱を開く鍵はデスクトップが作って人に渡し、サーバーには送らない。

/** 共有を読むトークンの先頭。サインインのトークン・実行トークンと見分け、秘密の検査が見つけられるように決めておく */
export const VAULT_TOKEN_PREFIX = 'echo_vault_';
/** CI の鍵ごとの箱の置き場（vault/ci/<box>/） */
export const VAULT_CI_PREFIX = 'vault/ci/';
/**
 * スマホの箱の置き場（mobile/<box>/）。PC がスマホをつなぐとき箱を 1 つ作り、その箱だけを読み書きするトークン（scope: 'mobile'）を
 * QR でスマホへ渡す。中身は PC とスマホだけが持つ箱の鍵で暗号化してあり、サーバーは読めない（README の vault-tokens）。
 * スマホの画面は別のサイトに置くので、mobile を申告するサーバーは、決めた置き場（gnosis は https://gnosis-echo.com）からの
 * mobile のトークンの要求に CORS で応える（Authorization・Content-Type・If-Match・If-None-Match を許し、ETag を見せる）。
 * サインインのトークンの要求には CORS を出さない
 */
export const VAULT_MOBILE_PREFIX = 'mobile/';
/** 1 人が持てるトークンの数の上限（ci と mobile を合わせて）。サーバーはこれより多く受けなくてよい（作るときに 403 not_available） */
export const MAX_VAULT_TOKENS = 20;

/** トークンでできること。ci = vault/ci/<box>/ を読むだけ（既定）、mobile = mobile/<box>/ の読み書き（mobile を申告したサーバーだけ） */
export type VaultTokenScope = 'ci' | 'mobile';
/** POST /v1/vault-tokens（サインインのトークンで）。box は箱の名前。トークンはこの箱しか触れない */
export type VaultTokenInput = { box: string; label?: string; scope?: VaultTokenScope };
/** トークンの一覧の 1 件。token そのものは作ったときの返事にしか無い。scope が無ければ ci */
export type VaultToken = { id: string; box: string; label?: string; scope?: VaultTokenScope; createdAt: string; lastUsedAt?: string };
export type VaultTokenCreated = VaultToken & { token: string };
export type VaultTokenList = { items: VaultToken[] };

const VAULT_BOX = /^[A-Za-z0-9_-]{1,64}$/;

/** POST /v1/vault-tokens の本文の検査。合わなければ何が違うか、合えば null。box・label・scope 以外は受けない */
export function vaultTokenInputProblem(body: unknown): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'body must be an object';
  const b = body as Record<string, unknown>;
  const extra = Object.keys(b).filter((k) => !['box', 'label', 'scope'].includes(k));
  if (extra.length) return `unknown field: ${extra.join(', ')}`;
  if (typeof b.box !== 'string' || !VAULT_BOX.test(b.box)) return 'box must be 1..64 of A-Za-z0-9_-';
  if (b.label !== undefined && (typeof b.label !== 'string' || b.label.length > MAX_RUN_LABEL_LENGTH)) return `label must be up to ${MAX_RUN_LABEL_LENGTH} chars`;
  if (b.scope !== undefined && b.scope !== 'ci' && b.scope !== 'mobile') return 'scope must be ci or mobile';
  return null;
}

/**
 * トークン（箱 box のもの）で通してよい要求か。サーバーはこれ以外を 401 で断る。
 *   ci:     GET /v1/blobs?prefix=vault/ci/<box>/… と GET /v1/blobs/vault/ci/<box>/…
 *   mobile: GET /v1/blobs?prefix=mobile/<box>/… と GET・PUT・DELETE /v1/blobs/mobile/<box>/…
 */
export function vaultTokenAllows(method: string, path: string, prefix: string | null | undefined, box: string, scope: VaultTokenScope = 'ci'): boolean {
  if (!VAULT_BOX.test(box)) return false;
  const mobile = scope === 'mobile';
  const root = `${mobile ? VAULT_MOBILE_PREFIX : VAULT_CI_PREFIX}${box}/`;
  if (path === '/v1/blobs') return method === 'GET' && typeof prefix === 'string' && (prefix === root.slice(0, -1) || prefix.startsWith(root)) && validName(prefix.replace(/\/$/, ''));
  if (!(method === 'GET' || (mobile && (method === 'PUT' || method === 'DELETE')))) return false;
  let name: string;
  try {
    name = decodeURIComponent(path.slice('/v1/blobs/'.length));
  } catch {
    return false; // 壊れた %xx は読ませない
  }
  return path.startsWith('/v1/blobs/') && name.startsWith(root) && validName(name);
}

// ---- webhook（外からテストを始める）----
//
// デスクトップは受信ポートを開かないので、デプロイ後に CI から POST してテストを始める口はサーバーに置く。
// 受けるのはテスト id・タグ・対象の commit（ブランチ）だけ。開く URL・テスト先・変数・秘密の差し替えは受けない。
// commit はプロジェクトに登録したブランチから辿れるものだけ（fork の PR のコミットに書かれた tests/ を走らせない）。
// 対象の URL・アカウント・秘密はサーバーに登録してあるプロジェクトのものを使い、開かせないサイトの決まりと
// 秘密の origin の縛りはサーバーでも効かせる（ページを移るたびに。内部・リンクローカルのアドレスも開かない）。

/**
 * 実行トークンの先頭。サインインのトークンと見分け、秘密の検査（gitleaks など）が見つけられるように決めておく。
 * 実行トークンでできるのは「そのプロジェクトのテストを始める」ことと「自分が始めた実行の結果を読む」ことだけ。
 * /v1/me や blobs には使えない（401）
 */
export const RUN_TOKEN_PREFIX = 'echo_run_';

/**
 * 実行トークン 1 つの 1 時間あたりの回数の上限。省けばサーバーの既定。サーバーはこれより大きい値を受けなくてよい。
 * 400 で断った依頼は数えない。サーバーはこのほかに、プロジェクトごと・利用者ごとの回数と、トークンの数の上限も持つ（値はサーバーが決める）
 */
export const MAX_RUNS_PER_HOUR = 60;

/** POST /v1/run-tokens（サインインのトークンで）。project はサーバーに登録したプロジェクトの id（登録の約束は別） */
export type RunTokenInput = { project: string; label?: string; limitPerHour?: number };
/** 実行トークンの一覧の 1 件。token そのものは作ったときの返事にしか無い */
export type RunToken = { id: string; project: string; label?: string; limitPerHour: number; createdAt: string; lastUsedAt?: string };
export type RunTokenCreated = RunToken & { token: string };
export type RunTokenList = { items: RunToken[] };

/**
 * POST /v1/runs の本文（実行トークンで）。tests と tags はどちらか 1 つ（両方は 400 bad_request）。どちらも無ければぜんぶ。
 * commit / branch は「どの定義で」（tests/ を読む版。記録の definition に入る）。label は記録に残す名前（任意）
 */
export type RunRequest = { tests?: string[]; tags?: string[]; commit?: string; branch?: string; label?: string };
/** POST /v1/runs の返事（202）。結果は GET /v1/runs/<id> で。持ち主がサーバーで回せなければ（契約など）始めるたびに 403 not_available */
export type RunStarted = { id: string; state: 'queued' };

/** 実行の状態。rejected は走らせなかった（reason に理由）。finished の成功 / 失敗は records で見る */
export const RUN_STATES = ['queued', 'running', 'finished', 'rejected'] as const;
export type RunState = (typeof RUN_STATES)[number];
/**
 * 走らせなかった理由。
 *   no_tests:             合うテストが無い（0 件を「ぜんぶ」や「成功」に化けさせない）
 *   definition_not_found: commit / branch が登録したブランチから辿れない・tests/ を読めない
 *   blocked_site:         プロジェクトのテスト先が開かせないサイトか、内部・リンクローカルのアドレス
 *   cancelled:            止められた
 *   internal:             サーバーの都合
 */
export const RUN_REASONS = ['no_tests', 'definition_not_found', 'blocked_site', 'cancelled', 'internal'] as const;
export type RunReason = (typeof RUN_REASONS)[number];
/**
 * 全体の判定（finished / rejected のとき）。CI はこれで終了コードを決める。
 *   passed:     1 件以上あり、すべて passed
 *   failed:     failed か cancelled があるか、rejected
 *   incomplete: failed は無いが skipped がある（無人で使えない秘密が要った、など）。成功にしない
 */
export const RUN_RESULTS = ['passed', 'failed', 'incomplete'] as const;
export type RunResult = (typeof RUN_RESULTS)[number];
/** 記録の結果（デスクトップの記録 RecordStatus と同じ語彙）。skipped = 走らせなかった（無人で使えない秘密が要る、など） */
export type RunRecordStatus = 'passed' | 'failed' | 'cancelled' | 'skipped';
/**
 * 記録の 1 件。failure は失敗・未実行の一言（任意。category はデスクトップの失敗の判定と同じ語彙）。
 * url は証拠をアプリで開く先（任意。証拠の取り出しの約束はこの版には無い）
 */
export type RunRecordSummary = {
  test: string;
  testTitle: string;
  status: RunRecordStatus;
  startedAt?: string;
  finishedAt?: string;
  failure?: { summary: string; category?: 'login' | 'test' | 'product' | 'environment' | 'unknown' };
  url?: string;
};
/**
 * GET /v1/runs/<id>。デスクトップの記録（Run / Record）と同じ形で、trigger は webhook・host.kind は server。
 * 証拠（録画・スクショ）の取り出しはこの版には無い
 */
export type RunStatus = {
  id: string;
  project: string;
  state: RunState;
  reason?: RunReason;
  result?: RunResult;
  trigger: 'webhook';
  host: { kind: 'server'; id?: string; label?: string };
  definition: { commit?: string; branch?: string };
  label?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  records: RunRecordSummary[];
};

/** テストの id（tests/<id>.yaml。core の Id と同じ文字種）。100 文字まで */
const TEST_ID = /^[A-Za-z0-9._-]{1,100}$/;
/** タグ。小文字の英数字と - _ だけ、32 文字まで（core のタグの形と同じにする） */
const TAG = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export const MAX_RUN_TESTS = 200;
export const MAX_RUN_TAGS = 16;
export const MAX_RUN_LABEL_LENGTH = 100;
const COMMIT = /^[0-9a-f]{7,64}$/;
const BRANCH = /^[^\s~^:?*[\\]{1,200}$/;

export function validTestId(id: string): boolean {
  return TEST_ID.test(id);
}
export function validTag(tag: string): boolean {
  return TAG.test(tag);
}

/**
 * POST /v1/runs の本文の検査。合わなければ何が違うかを返し（400 bad_request の detail に入れる）、合えば null。
 * サーバーも CI 側の道具も同じものを通す。ここに無い項目（url・baseUrl・env・secrets など）は受けない
 */
export function runRequestProblem(body: unknown): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'body must be an object';
  const b = body as Record<string, unknown>;
  const known = new Set(['tests', 'tags', 'commit', 'branch', 'label']);
  const extra = Object.keys(b).filter((k) => !known.has(k));
  if (extra.length) return `unknown field: ${extra.join(', ')}`;
  if (b.tests !== undefined && b.tags !== undefined) return 'tests and tags are exclusive';
  if (b.tests !== undefined) {
    if (!Array.isArray(b.tests) || b.tests.length === 0 || b.tests.length > MAX_RUN_TESTS) return `tests must be 1..${MAX_RUN_TESTS} ids`;
    const bad = b.tests.find((t) => typeof t !== 'string' || !validTestId(t));
    if (bad !== undefined) return `bad test id: ${String(bad)}`;
  }
  if (b.tags !== undefined) {
    if (!Array.isArray(b.tags) || b.tags.length === 0 || b.tags.length > MAX_RUN_TAGS) return `tags must be 1..${MAX_RUN_TAGS} tags`;
    const bad = b.tags.find((t) => typeof t !== 'string' || !validTag(t));
    if (bad !== undefined) return `bad tag: ${String(bad)}`;
  }
  if (b.commit !== undefined && (typeof b.commit !== 'string' || !COMMIT.test(b.commit))) return 'commit must be a hex sha (7..64)';
  if (b.branch !== undefined && (typeof b.branch !== 'string' || !BRANCH.test(b.branch))) return 'bad branch';
  if (b.label !== undefined && (typeof b.label !== 'string' || b.label.length === 0 || b.label.length > MAX_RUN_LABEL_LENGTH)) return `label must be 1..${MAX_RUN_LABEL_LENGTH} chars`;
  return null;
}

/** POST /v1/run-tokens の本文の検査。合わなければ何が違うか、合えば null。project・label・limitPerHour 以外は受けない */
export function runTokenInputProblem(body: unknown): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'body must be an object';
  const b = body as Record<string, unknown>;
  const extra = Object.keys(b).filter((k) => !['project', 'label', 'limitPerHour'].includes(k));
  if (extra.length) return `unknown field: ${extra.join(', ')}`;
  if (typeof b.project !== 'string' || b.project.length === 0 || b.project.length > 200) return 'project is required';
  if (b.label !== undefined && (typeof b.label !== 'string' || b.label.length > MAX_RUN_LABEL_LENGTH)) return `label must be up to ${MAX_RUN_LABEL_LENGTH} chars`;
  if (b.limitPerHour !== undefined && (typeof b.limitPerHour !== 'number' || !Number.isInteger(b.limitPerHour) || b.limitPerHour < 1 || b.limitPerHour > MAX_RUNS_PER_HOUR)) return `limitPerHour must be 1..${MAX_RUNS_PER_HOUR}`;
  return null;
}

/**
 * 終わった実行（finished / rejected）の全体の判定が、状態・理由・記録と合っているかの検査。
 * 合わなければ何が違うか、合えば null。まだ終わっていなければ 'not finished'。
 *   rejected → result は failed
 *   finished → 記録が 0 件なら駄目（rejected / no_tests であるべき）。failed か cancelled があれば failed、
 *              無くて skipped があれば incomplete、すべて passed なら passed
 */
export function runResultProblem(run: RunStatus): string | null {
  if (run.state !== 'finished' && run.state !== 'rejected') return 'not finished';
  if (!RUN_RESULTS.includes(run.result as RunResult)) return `result must be one of ${RUN_RESULTS.join(' / ')}`;
  if (run.state === 'rejected') {
    if (!RUN_REASONS.includes(run.reason as RunReason)) return `rejected needs reason (${RUN_REASONS.join(' / ')})`;
    return run.result === 'failed' ? null : 'rejected must have result failed';
  }
  if (!Array.isArray(run.records) || run.records.length === 0) return 'finished with no records (should be rejected / no_tests)';
  const bad = run.records.findIndex((r) => !r || typeof r !== 'object' || typeof r.test !== 'string' || !r.test || typeof r.testTitle !== 'string' || !['passed', 'failed', 'cancelled', 'skipped'].includes(r.status));
  if (bad >= 0) return `records[${bad}] must have test, testTitle and status (passed / failed / cancelled / skipped)`;
  const statuses = run.records.map((r) => r.status);
  const expected: RunResult = statuses.some((x) => x === 'failed' || x === 'cancelled') ? 'failed' : statuses.some((x) => x === 'skipped') ? 'incomplete' : 'passed';
  return run.result === expected ? null : `result ${run.result} does not match records (expected ${expected})`;
}

/** Paid native mail provider registration. GET /v1/workspaces/:id/mail/connectors/:provider.
 * Membership and live subscription are required on every connect/read; never cache grants.
 * These are public native-app values, not confidential web-app credentials.
 */
export type MailConnectorConfig = { clientId: string; clientSecret?: string; tenant?: string };
export type MailConnectorProvider = 'google' | 'microsoft';

// ---- billing（ワークスペースのプランと支払いの画面）----
//
// 有料の機能（ワークスペースの箱・echo-mail・vpn）の判定はサーバーが毎回する（使えなければ 403 not_available）。
// この口はその判定を変えない。デスクトップは今のプランを見せ、支払い・解約の画面（決済会社のページ）を OS の既定のブラウザで開くだけ。
// 支払いの結果はサーバーが決済会社の通知で書く。デスクトップは戻ってきても何も書かず、読み直すだけ。

/** プランで開く機能 */
export const BILLING_FEATURES = ['storage', 'mail', 'vpn'] as const;
export type BillingFeature = (typeof BILLING_FEATURES)[number];

/** 選べるプラン。price は決済会社に登録した値段（読めなければ無い）。amount は最小の単位（円なら円） */
export type BillingPlanInfo = { id: string; name: string; features: BillingFeature[]; price?: { amount: number; currency: string; interval?: string } };

/**
 * GET /v1/workspaces/<id>/billing（所属している人なら誰でも）。
 *   plan: 今のプラン（契約が無ければ null）
 *   status: none（契約したことが無い）・active・trialing・past_due / unpaid（支払いの失敗。until まで使える）・canceled など
 *   active: 今、有料の機能が開いているか（サーバーの判定と同じ）
 *   until: 有料の機能が閉じる時刻（支払いの失敗の猶予・期末の解約）。無ければ期限なし
 *   periodEnd: 今の期間の終わり。cancelAt: 解約の予約の時刻
 *   customer: 支払いの管理の画面を開けるか（一度でも支払いを始めたか）
 *   canManage: この人がプランを変えられるか（管理者だけ）
 */
export type BillingStatus = {
  plan: string | null;
  status: string;
  active: boolean;
  until?: string;
  periodEnd?: string;
  cancelAt?: string;
  customer: boolean;
  canManage: boolean;
  plans: BillingPlanInfo[];
};

/**
 * POST /v1/workspaces/<id>/billing/checkout { plan }（管理者だけ。ほかは 403 forbidden / not_admin）。
 * 使える契約があれば支払いの管理の画面（kind: portal）を返す（二重に契約させない）
 */
export type BillingCheckout = { kind: 'checkout' | 'portal'; url: string };
/** POST /v1/workspaces/<id>/billing/portal（管理者だけ）。支払いを始めていなければ 403 not_available / no_customer */
export type BillingPortal = { url: string };

const TIME = (v: unknown) => v === undefined || (typeof v === 'string' && !Number.isNaN(Date.parse(v)));

/** GET …/billing の本文の検査。合わなければ何が違うか、合えば null */
export function billingStatusProblem(body: unknown): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'body must be an object';
  const b = body as Record<string, unknown>;
  if (b.plan !== null && typeof b.plan !== 'string') return 'plan must be a string or null';
  if (typeof b.status !== 'string' || !b.status) return 'status is required';
  if (typeof b.active !== 'boolean' || typeof b.customer !== 'boolean' || typeof b.canManage !== 'boolean') return 'active, customer and canManage must be booleans';
  if (!TIME(b.until) || !TIME(b.periodEnd) || !TIME(b.cancelAt)) return 'until, periodEnd and cancelAt must be times';
  if (!Array.isArray(b.plans)) return 'plans must be an array';
  for (const [i, p] of b.plans.entries()) {
    const v = (p ?? {}) as Record<string, unknown>;
    if (typeof v.id !== 'string' || !v.id || typeof v.name !== 'string') return `plans[${i}] needs id and name`;
    if (!Array.isArray(v.features) || v.features.some((f) => !BILLING_FEATURES.includes(f as BillingFeature))) return `plans[${i}].features must be ${BILLING_FEATURES.join(' / ')}`;
    const pr = v.price as Record<string, unknown> | undefined;
    if (pr !== undefined && (typeof pr !== 'object' || typeof pr.amount !== 'number' || typeof pr.currency !== 'string')) return `plans[${i}].price needs amount and currency`;
  }
  return null;
}

// ---- credits（ワークスペースのクレジット）----
//
// 使った分だけサーバー費用がかかる機能（AI など）を、ワークスペース共通のクレジットでまかなう。
// 使えるかはサーバーが毎回決め、残りが無ければ 403 not_available / no_credits。この口は残りと内訳を見せるだけで、何も変えない。
// 1 クレジットの値打ちはサーバーが決める（gnosis のサーバーは、お客さんが払う 1 円）。デスクトップは「クレジット」とだけ出し、通貨に換えない。

/** クレジットの束の出どころ。plan: プランの毎期の分・purchase: 買い足し・campaign: キャンペーン・compensation: 補填・trial: お試し */
export const CREDIT_SOURCES = ['plan', 'purchase', 'campaign', 'compensation', 'trial'] as const;
export type CreditSource = (typeof CREDIT_SOURCES)[number];

/** クレジットの束。amount は足した量、remaining は残り。expiresAt を過ぎた束と使い切った束は返さない */
export type CreditGrant = { source: CreditSource | (string & {}); amount: number; remaining: number; grantedAt: string; expiresAt?: string; note?: string };

/**
 * GET /v1/workspaces/<id>/credits（所属している人なら誰でも。所属していなければ 404）。
 *   available: 今使える量（束の残りの合計から借り越しを引いたもの。0 以下なら使えない）
 *   overdraft: 借り越し（送り始めた要求は最後まで返すので、残りを超えた分。次に足された束から返す）
 *   grants: 残りのある束（期限の近い順で、期限なしは最後。使った分を引くのもこの順）
 *   usage: 今月（UTC の YYYY-MM）の機能ごとの使った量（クレジット。機能の名前はサーバーが決める: ai・vpn・sms など）
 */
export type WorkspaceCredits = {
  available: number;
  overdraft: number;
  grants: CreditGrant[];
  usage: { month: string; features: Record<string, number> };
};

const NUM = (v: unknown) => typeof v === 'number' && Number.isFinite(v);

/** GET …/credits の本文の検査。合わなければ何が違うか、合えば null。知らない出どころは、増えても読めるように通す */
export function creditsProblem(body: unknown): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'body must be an object';
  const b = body as Record<string, unknown>;
  if (!NUM(b.available) || !NUM(b.overdraft) || (b.overdraft as number) < 0) return 'available and overdraft must be numbers (overdraft >= 0)';
  if (!Array.isArray(b.grants)) return 'grants must be an array';
  for (const [i, g] of b.grants.entries()) {
    const v = (g ?? {}) as Record<string, unknown>;
    if (typeof v.source !== 'string' || !v.source) return `grants[${i}].source is required`;
    if (!NUM(v.amount) || !NUM(v.remaining) || (v.remaining as number) < 0) return `grants[${i}] needs amount and remaining`;
    if (typeof v.grantedAt !== 'string' || !TIME(v.grantedAt) || !TIME(v.expiresAt)) return `grants[${i}].grantedAt and expiresAt must be times`;
    if (v.note !== undefined && typeof v.note !== 'string') return `grants[${i}].note must be a string`;
  }
  const u = b.usage as Record<string, unknown> | null;
  if (!u || typeof u !== 'object' || typeof u.month !== 'string' || !/^\d{4}-\d{2}$/.test(u.month)) return 'usage.month must be YYYY-MM';
  const f = u.features as Record<string, unknown> | null;
  if (!f || typeof f !== 'object' || Array.isArray(f) || Object.values(f).some((n) => !NUM(n))) return 'usage.features must map names to numbers';
  return null;
}
