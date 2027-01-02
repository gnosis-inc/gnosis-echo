import { t } from './i18n';
import { z } from 'zod';
import { ResultPlace } from './result-store';
import { DEVICE_IDS, type Device } from './device';
import { FailureDiagnosis } from './failure-types';

/**
 * Web の対象の URL（project.yaml・テストの baseUrl）。テスト先の中身は信頼できないので http(s) だけ。
 * file: を許すと、最初に開く画面や相対の goto で手元のファイルを開いて読めてしまう（#1366）
 */
export const WebUrl = z
  .string()
  .url()
  .refine((u) => /^https?:\/\//i.test(u), { message: t('http(s) の URL を書いてください') });
/** goto で開いてよい行き先か（Web の対象。Electron のアプリは別）。http(s) と about:blank だけ（#1366） */
export function isWebDestination(url: string): boolean {
  return /^https?:\/\//i.test(url) || url === 'about:blank';
}

/** getByRole に渡せる role のうち、当面使うものだけ。 */
export const Role = z.enum([
  'button',
  'link',
  'heading',
  'textbox',
  'checkbox',
  'radio',
  'combobox',
  'option',
  'tab',
  'listitem',
  'row',
  'cell',
  'img',
  'alert',
  'dialog',
  // shadcn/Radix 系のUI（example-app 等）で頻出するもの
  'menuitem',
  'menu',
  'switch',
  'searchbox',
  'tablist',
  'tabpanel',
  'table',
  'columnheader',
  'gridcell',
  'list',
  'navigation',
  'main',
  'region',
  'group',
  'tooltip',
  'status',
  'progressbar',
  'treeitem',
  'spinbutton',
  'article',
  'paragraph',
]);
export type Role = z.infer<typeof Role>;

/**
 * 要素の指定方法。selector / role+name / text のいずれか。
 * role+name（アクセシビリティ由来）を第一候補にしているのは、
 * 制約「動的に変化するUI」に対して CSS セレクタより壊れにくいため。
 */
const targetFields = {
  selector: z.string().optional(),
  role: Role.optional(),
  name: z.string().optional(),
  text: z.string().optional(),
  /**
   * name / text を完全一致で探す。無ければ部分一致（「削除」が「削除する」にも当たる）。
   * AI が画面の要素から作る手は完全一致にする（同じ画面の似た名前を押し間違えないため）。
   */
  exact: z.boolean().optional(),
};

/**
 * describe = 人がレビューUIで読む自然言語。将来LLMが生成する部分。
 * timeoutMs = このステップだけの待ち上限。LLM の分析結果を待つ等、
 * プロジェクト既定（十数秒）では足りない確認に付ける。
 * page = Electron のアプリで、この手だけ本体の窓ではなく URL にこの文字を含むページ（埋め込みのページ・別の窓）で動かす。
 * 複数あれば最後に開いたもの。出るまで手の待ち上限だけ待つ（#999）。Web のテストでは使えない（新しいタブは自動で追う）
 */
const base = { describe: z.string().min(1), timeoutMs: z.number().int().positive().optional(), page: z.string().min(1).optional() };

/**
 * extendWhileProgressing = 時間切れのとき、画面を見た AI が「処理が進んでいる」と判断すれば、もう一度だけ 20 分待つ（#528）。
 * 確認の手で、プロジェクト既定より長い timeoutMs を付けたときだけ効く。アプリの中の実行だけで、CLI・CI では延長しない。
 * 付けた手だけが対象（今ある手の合否は変えない）
 */
const extendable = { extendWhileProgressing: z.boolean().optional() };

/** drag の落とす先。要素指定と同じ形（selector / role+name / text のいずれかが必要）。 */
export const DropTarget = z
  .object(targetFields)
  .refine((x) => Boolean(x.selector || x.role || x.text), { message: t('落とす先の要素の指定（selector / role+name / text）が必要です') });
export type DropTarget = z.infer<typeof DropTarget>;

/** 要素の中の位置（左上 0・右下 1 の割合）。窓・端末の大きさが変わっても同じ所を指す */
export const InPoint = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) });
export type InPoint = z.infer<typeof InPoint>;
/** クリックで押すマウスのボタン（#1464）。省略は left。right = 右クリックのメニュー、middle = ホイールクリック */
export const MouseButton = z.enum(['left', 'right', 'middle']);
export type MouseButton = z.infer<typeof MouseButton>;

/** expectLooks の基準の写し（プロジェクトの looks/ からの相対。.png） */
const LooksName = z
  .string()
  .regex(/^[^/\\:]+(\/[^/\\:]+)*\.png$/, t('基準は looks/ の中の .png（区切りは /）'))
  .refine((v) => !v.split('/').some((p) => p === '..' || p === '.' || p.startsWith('.')), { message: t('looks/ の外は指せません') });

/** ページ・要素の中の範囲（左上からの割合と幅・高さ）。expectDownload の PDF のページの切り出し */
export const PageArea = z
  .object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), width: z.number().gt(0).max(1), height: z.number().gt(0).max(1) })
  .refine((a) => a.x + a.width <= 1.0001 && a.y + a.height <= 1.0001, { message: t('範囲がページの外にはみ出しています（x + width・y + height は 1 まで）') });
export type PageArea = z.infer<typeof PageArea>;

/**
 * 届いたもの・画面の文字から値を取り出す（expectMessage・expectText）。pattern の最初に合った部分
 * （括弧があれば 1 つ目の括弧）を値 {{name}} にし、後ろの手で使う（招待のリンクを goto、認証コードを fill）
 */
export const Take = z.object({
  name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, t('値の名前は英字・数字・_ のみ')),
  pattern: z.string().min(1).refine((v) => {
    try {
      new RegExp(v);
      return true;
    } catch {
      return false;
    }
  }, t('正規表現として読めません')),
});
export type Take = z.infer<typeof Take>;

/** request の応答から値を取り出す。pattern（本文への正規表現）か json（`data.items.0.id` の道筋）のどちらか */
export const RequestTake = z
  .object({
    name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, t('値の名前は英字・数字・_ のみ')),
    pattern: Take.shape.pattern.optional(),
    json: z.string().min(1).optional(),
    /** 取った値が秘密（新しいトークン等）のとき true。値を取った送り先の origin にだけ使え、結果・証跡には伏せる */
    secret: z.boolean().optional(),
  })
  .refine((v) => (v.pattern === undefined) !== (v.json === undefined), { message: t('pattern か json のどちらか 1 つが必要です') });
export type RequestTake = z.infer<typeof RequestTake>;

/**
 * expectUrl で今の URL から値を取り出す（#1181。作った案件の id など、後で goto で戻るため）。
 * pattern = URL 全体への正規表現（括弧があれば 1 つ目の括弧。パスの一節はこれで取る）、query = クエリの値（デコード済み）。どちらか 1 つ
 */
export const UrlTake = z
  .object({
    name: Take.shape.name,
    pattern: Take.shape.pattern.optional(),
    query: z.string().min(1).optional(),
  })
  .refine((v) => (v.pattern === undefined) !== (v.query === undefined), { message: t('pattern か query のどちらか 1 つが必要です') });
export type UrlTake = z.infer<typeof UrlTake>;

/** request の秘密参照名（fill の valueFrom と同じ決まり） */
const SecretName = z
  .string()
  .regex(/^[A-Za-z0-9_.-]+$/, t('valueFrom は英数字と _ . - のみ'))
  .refine((v) => !v.toUpperCase().startsWith('GNOSIS_ECHO_'), {
    message: t('"GNOSIS_ECHO_" で始まる名前は予約されています（接続トークン等はテストから参照できません）'),
  });

/** expectNumber の比べる相手: 数、または {{値}} を含む文字 */
const NumTo = z.union([z.number(), z.string().min(1)]);

const StepUnion = z.discriminatedUnion('action', [
  /**
   * HTTP リクエストを送る（準備・後片付けで API を直接叩いてデータを作る・消す）。ブラウザは使わない。
   * url は http(s) の絶対 URL か、/ で始まる baseUrl からの相対。headers の値は文字か { valueFrom, prefix? }（秘密。登録した origin にだけ送る）。
   * status を省くと 2xx が成功。take で応答の値を取り出し、後ろの手が {{名前}} で使う。証跡に残すのは method・URL（クエリ無し）・状態コードだけ
   */
  z.object({
    action: z.literal('request'),
    ...base,
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).default('GET'),
    url: z.string().min(1),
    headers: z.record(z.string().min(1), z.union([z.string(), z.object({ valueFrom: SecretName, prefix: z.string().optional() })])).optional(),
    body: z.string().optional(),
    status: z.number().int().min(100).max(599).optional(),
    take: RequestTake.optional(),
  }),
  z.object({ action: z.literal('goto'), ...base, path: z.string() }),
  /** ブラウザの再読み込み・戻る・進む（#1181）。要素を指さず、goto と同じく読み込みが終わるまで待つ。戻る先が無くても失敗にしない（確かめは後ろの手で） */
  z.object({ action: z.literal('reload'), ...base }),
  z.object({ action: z.literal('goBack'), ...base }),
  z.object({ action: z.literal('goForward'), ...base }),
  /**
   * いまのタブ（window.open・target="_blank" で開いた別窓）を閉じて、残っているタブのうち最後に開いたもの（ふつうは開いた元）へ戻る（#1406）。
   * タブが 1 つしか無ければ失敗（閉じるとブラウザごと終わる）。Electron のアプリでは使えない
   */
  z.object({ action: z.literal('closeTab'), ...base }),
  /**
   * at があれば要素の中のその位置を押す（キャンバス・地図・グラフ等、中の部品に名前が無い面）。
   * button で押すボタンを選ぶ（省略は left。right = 右クリックのメニュー、middle = ホイールクリック。#1464）。
   * double: true でダブルクリック（2 回続けて押す。dblclick が起きる）
   */
  z.object({ action: z.literal('click'), ...base, ...targetFields, at: InPoint.optional(), button: MouseButton.optional(), double: z.boolean().optional() }),
  z.object({
    action: z.literal('fill'),
    ...base,
    ...targetFields,
    /** 直接入力する値。秘密（パスワード等）は value ではなく valueFrom を使う。 */
    value: z.string().optional(),
    /**
     * 秘密の参照名。実行時に OS キーチェーン（無ければ環境変数 GNOSIS_ECHO_SECRET_<名前>）から解決する。
     * テスト資産に値を書かないことで、資産を共有・同期しても秘密が漏れない。
     * 証跡（steps.jsonl・イベント）にも値が入らない。
     * `GNOSIS_ECHO_` で始まる名前はツール自身の秘密（接続トークン等）の予約で、参照できない。
     */
    valueFrom: z
      .string()
      .regex(/^[A-Za-z0-9_.-]+$/, t('valueFrom は英数字と _ . - のみ'))
      .refine((v) => !v.toUpperCase().startsWith('GNOSIS_ECHO_'), {
        message: t('"GNOSIS_ECHO_" で始まる名前は予約されています（接続トークン等はテストから参照できません）'),
      })
      .optional(),
  }),
  /** キー入力。target があればその要素にフォーカスしてから、無ければページに対して押す。 */
  z.object({ action: z.literal('press'), ...base, ...targetFields, key: z.string().min(1) }),
  /** <select> の選択。value は表示ラベルまたは value 属性。 */
  z.object({ action: z.literal('select'), ...base, ...targetFields, value: z.string() }),
  /**
   * ファイル選択。file はプロジェクトの files/ からの相対パス（テスト資産として一緒に持ち運ぶ）。
   * uploadAs があれば、中身は file のままその名前で上げる（実行ごとに違う名前で上げるとき）。
   */
  z.object({ action: z.literal('upload'), ...base, ...targetFields, file: z.string().min(1), uploadAs: z.string().min(1).optional() }),
  z.object({ action: z.literal('hover'), ...base, ...targetFields, at: InPoint.optional() }),
  /**
   * 要素の上をなぞる（押す → path の点を順に動かす → 離す）。描画・範囲選択・自作のスライダーのつまみ等、
   * 落とす先の要素が無い「面の上の動き」。点は要素の中の割合
   */
  z.object({ action: z.literal('draw'), ...base, ...targetFields, path: z.array(InPoint).min(2) }),
  /**
   * スクロールする。要素指定があればその領域、無ければページ。to = 端まで（end）/ 先頭へ（start）、
   * by = 縦に送る量（px、上へは負）。どちらも無ければ end。規約を最後まで読ませる UI 等
   */
  z.object({ action: z.literal('scroll'), ...base, ...targetFields, to: z.enum(['end', 'start']).optional(), by: z.number().optional() }),
  /**
   * 要素を掴んで別の要素へ落とす（並び替え・かんばんの列移動・ツリーの移動・ドロップ領域）。
   * 要素指定が掴むもの、to が落とす先。edge は落とす先のどの端に落とすか（省略で中央。
   * 「B の上に入れる / B の下に入れる」「項目の中に入れる / 項目の間に入れる」を分けたいときに使う）。
   * 実行はマウスを押したまま小刻みに動かす（HTML5 の DnD も、ポインター・マウスのイベントで作られた
   * 並び替え UI も、同じ操作で動く。実測は runner の test/drag.test.mjs）。
   */
  z.object({
    action: z.literal('drag'),
    ...base,
    ...targetFields,
    to: DropTarget,
    edge: z.enum(['top', 'bottom', 'left', 'right']).optional(),
  }),
  /**
   * 要素を押して、始まるダウンロードを受け取る。受け取ったファイルは証跡（downloads/）に残り、
   * 後ろの expectDownload がその中身を確かめる。生成に時間がかかるファイルは timeoutMs を延ばす。
   */
  z.object({ action: z.literal('download'), ...base, ...targetFields }),
  /**
   * 要素が表示されていることの確認。readable: true なら人の目に読めるかも見る（#1182）: 文字と実際に後ろに描かれた色の
   * コントラスト比が minContrast（既定 3 = WCAG の大きい文字・部品の境目）未満・幅か高さが 0・透明（opacity が 0.1 未満）・
   * 画面の外は失敗。framed: true はそれに加えて、枠線か背景で周りと区切られていること（枠と背景の消えたボタン）。
   * どちらも画面を撮って測る（runner の readable.ts）。満たされるまで timeoutMs の間くり返し見る
   */
  z.object({
    action: z.literal('expectVisible'),
    ...base,
    ...targetFields,
    readable: z.boolean().optional(),
    framed: z.boolean().optional(),
    minContrast: z.number().min(1).max(21).optional(),
    ...extendable,
  }),
  /**
   * 画面全体の崩れの確認（#1435）。押せるもの（ボタン・リンク・role=button 等）の真ん中が手前の別の要素に覆われていないか（押さずに見る）と、
   * 別々の文字の行同士が重なっていないかを見る。aria-hidden・inert の中・見えないもの・disabled・開いたモーダルの外は除く。
   * 押せるものは画面（ビューポート）に入っている分だけ。描き終わる途中もあるので timeoutMs の間くり返し見て、最後まで残ったものを理由に出す。
   * 新しいテスト先に置かれる初期テスト（core の repo.ts）が使う
   */
  z.object({ action: z.literal('expectNoOverlap'), ...base }),
  /**
   * 要素が無い/見えないことの確認（エラーが出ていない・ダイアログが閉じた等）。
   * appearFirst = 出てから消えるのを待つ（送った直後でまだ出ていない「停止」など、処理の完了を待つとき）。
   * 始めに無ければ出てくるのを待ち、timeoutMs の間に一度も出なければ失敗にする。
   */
  z.object({ action: z.literal('expectHidden'), ...base, ...targetFields, appearFirst: z.boolean().optional(), ...extendable }),
  z.object({ action: z.literal('expectText'), ...base, ...targetFields, contains: z.string().default(''), take: Take.optional(), ...extendable }),
  /**
   * 画面の数を読んで比べる（#1076）。要素の文字の最初の数（カンマ・円・%・全角を読む。pattern で絞れる）を、
   * equals / lessThan / lessOrEqual / greaterThan / greaterOrEqual のどれか 1 つの相手（数か {{値}}）と比べる。
   * sum: true なら当たった要素すべての数の和（一覧の各行の金額 = 合計欄、など）。無ければ要素は 1 つだけ（複数当たれば失敗）。
   * within = 許す差。時間切れまで読み直す
   */
  z.object({
    action: z.literal('expectNumber'),
    ...base,
    ...targetFields,
    sum: z.boolean().optional(),
    pattern: z.string().min(1).optional(),
    within: z.number().min(0).optional(),
    equals: NumTo.optional(),
    lessThan: NumTo.optional(),
    lessOrEqual: NumTo.optional(),
    greaterThan: NumTo.optional(),
    greaterOrEqual: NumTo.optional(),
    ...extendable,
  }),
  /** 押せる・入力できることの確認（disabled でも aria-disabled でもない）。満たされるまで timeoutMs の間くり返し見る */
  z.object({ action: z.literal('expectEnabled'), ...base, ...targetFields }),
  /** 押せない・入力できないことの確認（disabled か aria-disabled） */
  z.object({ action: z.literal('expectDisabled'), ...base, ...targetFields }),
  /**
   * 入力欄（input / textarea / select）の値の確認。value = 完全一致、contains = 含む（どちらか必要）。
   * select は選んだ項目の表示名か value 属性のどちらかが合えばよい
   */
  z.object({ action: z.literal('expectValue'), ...base, ...targetFields, value: z.string().optional(), contains: z.string().optional() }),
  /** 属性の確認（aria-pressed・aria-selected・data-* など）。value を省くと「その属性がある」ことだけを見る */
  z.object({ action: z.literal('expectAttribute'), ...base, ...targetFields, attribute: z.string().min(1), value: z.string().optional() }),
  /** 要素指定に当たる要素の件数の確認。count = ちょうど、min = 以上、max = 以下（どれかが必要。0 件も書ける） */
  z.object({
    action: z.literal('expectCount'),
    ...base,
    ...targetFields,
    count: z.number().int().min(0).optional(),
    min: z.number().int().min(0).optional(),
    max: z.number().int().min(0).optional(),
  }),
  /**
   * 現在のURLに contains が含まれることの確認（画面遷移の確認）。take で URL の一部を値 {{name}} にする（contains を省けるのは take のときだけ）。
   * 満たされる（取り出せる）まで timeoutMs の間くり返し見る
   */
  z.object({ action: z.literal('expectUrl'), ...base, contains: z.string().min(1).optional(), take: UrlTake.optional(), ...extendable }),
  /**
   * 直前の download で受け取ったファイルの確認。contains = 中身に含まれる文字列、notContains = 中身に含まれてはいけない文字列、
   * fileName = ファイル名に含まれる文字列。どれも無ければ「空でないファイルが届いた」ことだけを見る。
   * 中身は CSV・テキスト・JSON はそのまま（UTF-8 / Shift_JIS）、HTML・RTF・Excel / Word / PowerPoint（新旧）・
   * PDF・OpenDocument・zip の中身は文字だけを取り出して比べる（core の file-text.ts。表はセルをタブ区切り）。
   */
  z.object({
    action: z.literal('expectDownload'),
    ...base,
    contains: z.string().min(1).optional(),
    notContains: z.string().min(1).optional(),
    fileName: z.string().min(1).optional(),
    /**
     * PDF の見た目（#1183）。画像・図形で描かれたハンコは文字に出ないので、ページを画像にして確かめる。
     * pdfPage = 見るページ（1 から、last で最後。手の page はアプリのページの指定で別物）、area = ページの中の切り出す範囲（割合。省略でページ全体）。
     * looks = looks/ の基準の写しと比べる（expectLooks と同じ比べ方。tolerance も同じ）、
     * points = AI に見てもらうこと（expectAi と同じ口。過去の実行とは比べない）
     */
    pdfPage: z.union([z.number().int().min(1), z.literal('last')]).optional(),
    area: PageArea.optional(),
    looks: LooksName.optional(),
    tolerance: z.number().min(0).max(1).optional(),
    points: z.array(z.string().min(1)).min(1).max(10).optional(),
  }),
  /**
   * 要素の見た目を基準の写し（looks/<baseline>）と比べる。キャンバス・グラフ・地図など、中身を文字で確かめられないもの。
   * 粗い升目で数え、違う升の割合が tolerance（既定 0.02）を超えたら失敗。基準が無ければ今の見た目を基準として保存して通す
   * （新しい基準は git の差分に出るので、PR で人が見る）
   */
  z.object({
    action: z.literal('expectLooks'),
    ...base,
    ...targetFields,
    baseline: LooksName,
    tolerance: z.number().min(0).max(1).optional(),
  }),
  /**
   * AI が中身を見て確かめる（#961）。要素（省略でページ全体）の文字が出そろうのを待ち、points（見ること、自然文で複数）と、
   * 同じテストの同じ手の過去の実行で読んだ文字（新しい順に数件）を添えてアプリの AI に判断を頼む。
   * points のどれかが満たされない・過去と比べて性格の違う出力（形式の崩れ・極端に短い・別の言語・エラーや謝罪の文）なら失敗。
   * 言い回しの揺れは失敗にしない。比べるのは通った回だけで、points か describe を書き直すと過去なしから始まる。compare: false で過去と比べない。
   * アプリの中の実行と、アプリを起動したままの CLI で動く（AI に頼めない実行では理由つきで失敗する）
   */
  z.object({
    action: z.literal('expectAi'),
    ...base,
    ...targetFields,
    points: z.array(z.string().min(1)).min(1).max(10),
    compare: z.boolean().optional(),
  }),
  /**
   * 外に届くもの（メール・Slack）を受信口（project.yaml の inboxes）で待つ。テスト 1 件が始まった後に届いたもののうち、
   * 宛先・送り主・件名・本文に指定の文字を含むものが timeoutMs までに届けば通る。take で本文から値を取り出せる
   */
  z.object({
    action: z.literal('expectMessage'),
    ...base,
    inbox: z.string().min(1),
    to: z.string().min(1).optional(),
    from: z.string().min(1).optional(),
    subject: z.string().min(1).optional(),
    contains: z.string().min(1).optional(),
    take: Take.optional(),
    /** 待ち時間の上限(ms)。既定 2 分（メールは数十秒遅れて届くことがある） */
    timeoutMs: z.number().int().positive().default(120000),
  }),
  // 制約「最初期はパスワードなどの入力はユーザーに任せる」への最小対応。
  // ブラウザを開いたまま止まり、利用者が手で操作してからUIで「続行」を押す。
  z.object({ action: z.literal('awaitUser'), ...base, message: z.string() }),
  /**
   * 人にその場で値を聞いて入力する。2段階認証のワンタイムコードのように
   * **事前に用意できない値**のための口。CLI では待っている間に人（や Discord 越しの
   * オペレータ）が値を渡すと続行する。値は証跡に残さない。
   */
  z.object({
    action: z.literal('awaitUserInput'),
    ...base,
    ...targetFields,
    /** 人に見せる依頼文。「メールに届いた6桁のコードを教えてください」など。 */
    prompt: z.string().min(1),
    /** 待ち時間の上限(ms)。既定5分。メールの到着とその転記を待つため長めにする。 */
    timeoutMs: z.number().int().positive().default(300000),
  }),
]);
// fill は value（直接値）か valueFrom（秘密の参照名）のどちらかが必要。
// discriminatedUnion の要素に refine を付けると型が合わないため、union 全体で検証する。
export const Step = StepUnion.superRefine((v, ctx) => {
  // contains を省けるのは値を取り出す（take）ときだけ。take も無いと何も確かめず通ってしまう
  if (v.action === 'expectText' && v.contains === '' && !v.take) {
    ctx.addIssue({ code: 'custom', path: ['contains'], message: t('contains が必要です（省けるのは take で値を取り出すときだけ）') });
  }
  if (v.action === 'expectUrl' && v.contains === undefined && !v.take) {
    ctx.addIssue({ code: 'custom', path: ['contains'], message: t('contains が必要です（省けるのは take で値を取り出すときだけ）') });
  }
  if (v.action === 'expectNumber') {
    const n = (['equals', 'lessThan', 'lessOrEqual', 'greaterThan', 'greaterOrEqual'] as const).filter((k) => v[k] !== undefined).length;
    if (n !== 1) ctx.addIssue({ code: 'custom', path: ['equals'], message: t('equals / lessThan / lessOrEqual / greaterThan / greaterOrEqual のどれか 1 つが必要です') });
    if (!(v.selector || v.role || v.text)) ctx.addIssue({ code: 'custom', path: ['selector'], message: t('数を読む要素の指定（selector / role+name / text）が必要です') });
    if (v.pattern) {
      try {
        new RegExp(v.pattern);
      } catch {
        ctx.addIssue({ code: 'custom', path: ['pattern'], message: t('正規表現として読めません') });
      }
    }
  }
  if (v.action === 'expectDownload' && v.looks === undefined && v.points === undefined) {
    // 見た目の項目だけ書いて、何と比べるかが無い（何も確かめず通ってしまう）
    for (const k of ['pdfPage', 'area', 'tolerance'] as const) {
      if (v[k] !== undefined) ctx.addIssue({ code: 'custom', path: [k], message: t('{key} は looks（基準の写し）か points（AI に見てもらうこと）と一緒に書いてください', { key: k }) });
    }
  }
  if (v.action === 'fill' && v.value === undefined && v.valueFrom === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['value'],
      message: t('value か valueFrom のどちらかが必要です（パスワード等は valueFrom を使う）'),
    });
  }
  if (v.action === 'expectVisible' && v.minContrast !== undefined && !v.readable && !v.framed) {
    ctx.addIssue({ code: 'custom', path: ['minContrast'], message: t('minContrast は readable: true か framed: true と一緒に書きます') });
  }
  if (v.action === 'expectValue' && v.value === undefined && v.contains === undefined) {
    ctx.addIssue({ code: 'custom', path: ['value'], message: t('value（完全一致）か contains（含む）のどちらかが必要です') });
  }
  if (v.action === 'expectCount') {
    if (v.count === undefined && v.min === undefined && v.max === undefined) {
      ctx.addIssue({ code: 'custom', path: ['count'], message: t('count（ちょうど）・min（以上）・max（以下）のどれかが必要です') });
    }
    if (v.count !== undefined && (v.min !== undefined || v.max !== undefined)) {
      ctx.addIssue({ code: 'custom', path: ['count'], message: t('count は min / max と一緒に書けません') });
    }
    if (v.min !== undefined && v.max !== undefined && v.min > v.max) {
      ctx.addIssue({ code: 'custom', path: ['min'], message: t('min が max より大きいです') });
    }
  }
});
export type Step = z.infer<typeof StepUnion>;

/** 要素指定を持つステップ種別（UI・記録・AI生成が共通で参照する）。 */
export const TARGETED_ACTIONS = [
  'click',
  'fill',
  'press',
  'select',
  'upload',
  'hover',
  'drag',
  'download',
  'expectVisible',
  'expectHidden',
  'expectText',
  'expectEnabled',
  'expectDisabled',
  'expectValue',
  'expectAttribute',
  'expectCount',
] as const;

/** 対象システムの種別。制約の4種のうち web のみ実装、境界だけ先に切る。 */
export const TargetKind = z.enum(['web', 'api', 'cli', 'mobile']);
export type TargetKind = z.infer<typeof TargetKind>;

/**
 * 操作の木のノード（`cases/`）。古い形で、新しくは書かない（`model import` で遷移図の手に移す）。
 * 2026-10-15 から、これは「テスト」ではなく**操作**として読む:
 * テストは操作と確認を DAG でつないだもの（`tests/`、test-graph.ts）で、ノードはそこから use される。
 * 以下は木としての意味（前半の手の共有）で、移すまでは読める。
 *
 * ノード = 「アプリの状態」1つ。
 *
 *   エッジ（親の状態からこの状態に至る操作列）は steps としてこのファイルが持つ。
 *   木である限りどのノードにも入りエッジはちょうど1本なので、ノードと入りエッジを
 *   1ファイルに畳める。接続は from（親id）の参照のみで、木構造・テスト一覧・
 *   実行時のフラットなステップ列はすべて全ファイル走査から導出する。
 *
 *   「子が親を指す」方向にしているのは、枝を足す＝新ファイルを1つ作るだけになるため。
 *   記録モードの保存が追記型になり、git でも枝の追加同士が衝突しない。
 */
export const FlowNode = z.object({
  id: z.string().regex(/^[A-Za-z0-9._-]+$/, t('id はファイル名に使える文字のみ')),
  title: z.string().min(1),
  /** 親ノードid。無ければルート（ブラウザ起動直後から始まる）。 */
  from: z.string().optional(),
  /**
   * 古い形の印（木の葉をテストにする）。今はテストにならない（テスト一覧にも run にも出ない）。
   * テストは tests/<id>.yaml（test-graph.ts）に書く。CLI の list はこの印を「直すところ」として出す。
   */
  test: z.boolean().default(false),
  /** キャンバス上の位置。無ければ自動レイアウトで置かれ、ドラッグすると保存される。 */
  pos: z.object({ x: z.number(), y: z.number() }).optional(),
  /**
   * 誰としてこの経路を走らせるか（project.yaml の accounts の id）。
   * 実行時は根から辿って最も近い as を採用する。普通はルートに書き、
   * 「管理者の木」「一般ユーザーの木」のように権限マトリクスを木そのもので表す。
   * 無ければ既定アカウント（default）。
   */
  as: z.string().regex(/^[A-Za-z0-9._-]+$/).optional(),
  /**
   * 並列実行のとき、他のテストと同時に走らせない（共有の状態＝設定・権限・グループなどを変えるテスト）。
   * 経路上のどのノードに付いていても効く。AI と話して作るテストは計画の段階で付く。
   */
  exclusive: z.boolean().optional(),
  target: TargetKind.default('web'),
  baseUrl: WebUrl.optional(),
  /** 要件の出所。将来の要件連携用に残す（PoC では未使用）。 */
  source: z
    .object({
      adapter: z.string().default('manual'),
      ref: z.string().optional(),
      requirementRev: z.string().optional(),
    })
    .optional(),
  /**
   * この操作が作る値（名前 → 型紙）。テスト（test-graph.ts）の中で使われたとき、後ろの操作・確認が
   * `{{名前}}` で受け取る。型紙の `{{token}}` は実行ごとの符号に置き換わる（例: `echo-test-{{token}}-chat`）。
   */
  makes: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().min(1)).optional(),
  /** 空を許す＝「構造だけ先に描いて、中身は後で埋める」作りかけのノードを認める。 */
  steps: z.array(Step).default([]),
  /**
   * 必ず実行されるルート。**本編の成否に問わず**テストの最後に実行される。
   * 削除の検証やデータの原状復帰など、「本編の後に必ず走ってほしい」ステップの置き場。
   * 経路上の複数ノードにあれば葉→根の順で実行される。
   *
   * 成否の扱い（条件付き意味論）:
   * - 本編が成功していたのにこのルートが失敗 → テスト失敗（機能が壊れている）
   * - 本編が失敗した後のこのルートの失敗 → 警告どまり（対象が無い空振りの可能性が高い）
   */
  finally: z.array(Step).default([]),
});
export type FlowNode = z.infer<typeof FlowNode>;

/** 実行時に葉から根まで辿って平坦化した1ステップ。どのノード由来かを保持する。 */
export type FlatStep = {
  step: Step;
  /** このステップを定義しているノードの id / title。失敗の帰属表示に使う。 */
  sourceNode: string;
  sourceTitle: string;
  /**
   * 遷移図で、この押す・選ぶ手の相手（役割＋名前）が載っている画面。載っている画面の path が 1 つに決まるときだけ付く。
   * goto の直後に相手が見つからず、いまの path がこれと違えば、対象がその画面を飛ばした
   * （直近の選択を覚えていて選ぶ画面を出さない等）とみなし、ランナーはこの path を直接開いて 1 回だけ試し直す
   */
  screen?: { id: string; path: string; title: string };
  /**
   * 後始末の手の流れ（書かれた元。節の cleanup・手の cleanup で別）。無ければ sourceNode。
   * 後始末は流れの中の 1 つが落ちたら同じ流れの残りを走らせず、別の流れは続ける（cleanupChainOf）
   */
  chain?: string;
};

/** 後始末の手がどの流れに属すか（同じ流れの手は、前の手が落ちたら意味がなくなる） */
export function cleanupChainOf(f: Pick<FlatStep, 'chain' | 'sourceNode'>): string {
  return f.chain ?? f.sourceNode;
}

/** テストノード1件ぶんの実行入力（経路を平坦化済み）。 */
export type FlatTest = {
  id: string;
  title: string;
  target: TargetKind;
  baseUrl?: string;
  /** 経路上で最も葉に近い as。無ければ既定アカウント。 */
  account?: string;
  steps: FlatStep[];
  /** 必ず実行されるルート。本編の成否に問わず実行される（葉→根の順）。 */
  finally: FlatStep[];
  /** 経路上に exclusive の印がある（並列実行で単独で走らせる）。 */
  exclusive?: boolean;
};

/** 既定アカウントの id（as を書かないノードの実行者）。 */
export const DEFAULT_ACCOUNT = 'default';

/**
 * アカウント = 「誰として動くか」の名前と役割。パスワードは持たない。
 * ログイン状態（Cookie 等）はアカウント id ごとに各PCのアプリ設定領域に保存され、
 * プロジェクト（共有される資産）にはこの定義だけが入る。
 */
export const Account = z.object({
  id: z.string().regex(/^[A-Za-z0-9._-]+$/, t('id は英数字と . _ - のみ')),
  label: z.string().min(1),
  note: z.string().optional(),
});
export type Account = z.infer<typeof Account>;

export const TrackerMode = z.enum(['block', 'mark', 'send']);
export type TrackerMode = z.infer<typeof TrackerMode>;

export const WorkspaceConfig = z.object({
  /**
   * 対象サービスの URL。空文字は「まだ決めていない」（アプリでリポジトリやフォルダを開いた直後。
   * プロジェクトは先に開き、URL は開いた画面で入れる）。空のままでは実行・記録・ログイン・探検・
   * AI での作成はできず、入口で {@link requireBaseUrl} が断る。
   */
  baseUrl: WebUrl.or(z.literal('')),
  browser: z.enum(['chromium', 'firefox', 'webkit']).default('chromium'),
  viewport: z.object({ width: z.number().int(), height: z.number().int() }).default({
    width: 1280,
    height: 720,
  }),
  /**
   * テストで使える端末（pc か {@link DEVICES} の名前）。先頭が主の端末で、ログイン・探検・記録など、テストの実行でないところと、
   * 流す端末（テストの devices）を書いていないテストはこれで開く。足しても、どのテストも増えない（#981）
   */
  devices: z
    .array(z.enum(DEVICE_IDS))
    .min(1)
    .refine((d) => new Set(d).size === d.length, t('同じ端末が 2 回あります'))
    .default(['pc']),
  /**
   * 落ちたテストを最大で何回やり直すか（`run --retries` の既定。0 = やり直さない）。
   * やり直して通ったテストは成功かつ flaky として記録する（隠さず区別する）。
   */
  retries: z.number().int().min(0).max(10).optional(),
  /** 1ステップあたりの待ち上限(ms)。 */
  stepTimeoutMs: z.number().int().positive().default(15000),
  /**
   * 計測・広告の送信（GA・広告のタグ等）。mode: block = echo のアクセスでは送らない（タグの本体は読み込む）・
   * mark = 送るが GA には内部トラフィックの印（tt=internal）を付ける（GA4 のデータフィルタで分けられる）・
   * send = 本物と同じに送る（広告やタグの発火そのものを確かめたいとき）・無し = ユーザー設定に従う（{@link resolveTrackers}）。
   * hosts = 止める送り先を足す（ホストかホスト＋パスの頭）
   */
  trackers: z
    .object({
      mode: TrackerMode.optional(),
      hosts: z.array(z.string().min(1)).default([]),
    })
    .default({ hosts: [] }),
  /**
   * IP 制限のあるテスト先へ通す接続の名前（#1141。今は WireGuard）。中身（鍵・相手の入口）はここに書かず、各 PC の echo に
   * 同じ名前で取り込む（net-config.ts）。書くとタブ・ランナー・起動の確認がその接続の中継口を通り、無い・つながらないときは
   * テストを始めずに理由を言って止まる。無ければ今までどおり OS の道（OS の VPN・プロキシ）
   */
  net: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/, t('接続の名前は英数字と . _ - だけで、64 文字までです')).optional(),
});
export type WorkspaceConfig = z.infer<typeof WorkspaceConfig>;

/** ブラウザを開くときの設定: 試す端末のうち、いま開く 1 つ（device）を決めたもの。無ければ PC */
export type OpenConfig = WorkspaceConfig & { device?: Device; target?: ProjectTarget };

/** 対象 URL がまだ無いときに、ブラウザを使う入口（実行・記録・ログイン・探検・AI）が出す断り文。 */
export const NO_BASE_URL =
  t('対象サービスの URL がまだありません。アプリなら画面上部の「対象サービスの URL」に、CLI なら project.yaml の baseUrl に入れてから、もう一度試してください');

/** Electron のアプリが対象のプロジェクトで、ブラウザを使う入口（記録・ログイン・探検・テストの直し）が出す断り文。 */
export const NO_APP_BROWSER = t('このプロジェクトの対象は Electron のアプリです。ブラウザを使う機能は使えません（テストは、会話の AI に頼むと作れます）');

/** スマホのアプリが対象のプロジェクトで、まだ使えない入口（テストの実行・記録・ログイン・探検・AI）が出す断り文。 */
export const NO_MOBILE_YET = t('このプロジェクトの対象はスマホのアプリです。テストの実行とブラウザを使う機能はまだ使えません（「アプリ」の画面で端末を映して触れます）');

/** 対象 URL を要求する。アプリが対象なら NO_APP_BROWSER / NO_MOBILE_YET、空（未設定）なら NO_BASE_URL で throw。 */
export function requireBaseUrl(config: { baseUrl: string; target?: ProjectTarget }): string {
  if (config.target?.kind === 'electron') throw new Error(NO_APP_BROWSER);
  if (config.target?.kind === 'mobile') throw new Error(NO_MOBILE_YET);
  if (!config.baseUrl) throw new Error(NO_BASE_URL);
  return config.baseUrl;
}

/** テストを走らせられる対象か。アプリなら URL は要らない。Web で URL が空なら NO_BASE_URL で throw。 */
export function requireRunnable(config: { baseUrl: string; target?: ProjectTarget }): void {
  if (config.target?.kind === 'mobile') throw new Error(NO_MOBILE_YET);
  if (config.target?.kind !== 'electron') requireBaseUrl(config);
}

/**
 * 参照 = テスト対象サービスの「中身を知る」ための読み取り専用ポインタ。
 * ソースコード・設計ドキュメント・課題管理のエクスポート等を指す。
 *
 * なぜ必要か: テストは対象の仕様を知らないと設計できないが、テストを書く人
 * （人でも LLM でも）が対象のリポジトリを「たまたま見える場所にあるから」と
 * 直接覗くのはガバナンス上まずい。プロジェクトが明示的に宣言した範囲だけを、
 * ツールの機能（CLI の ref コマンド）を通して読む。
 *
 * path はこの PC 上の場所なので環境ごとに違い得る。無い環境ではその参照が
 * 「利用不可」と表示されるだけで、テストの実行には影響しない。
 */
export const Reference = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9._-]+$/, t('id は英数字と . _ - のみ')),
    /** ローカル参照: ディレクトリまたはファイル。相対ならプロジェクトディレクトリ起点。 */
    path: z.string().min(1).optional(),
    /** リモート参照: Git リポジトリ（GitHub / GitLab 等）や Notion などの URL。 */
    url: z.string().url().optional(),
    /**
     * url の扱い。git = clone してローカル同様に検索・閲覧できる。
     * web = 資料への導線（ブラウザで開く）。省略時はホスト名から推定する。
     */
    kind: z.enum(['git', 'web']).optional(),
    /** 何が入っているか（例: フロントエンドのソース、API 仕様書）。 */
    note: z.string().optional(),
  })
  .refine((r) => Boolean(r.path) !== Boolean(r.url), {
    message: t('path（ローカル）か url（リモート）のどちらか一方を指定する'),
  });
export type Reference = z.infer<typeof Reference>;

/**
 * プロジェクト = テスト対象サービス1つと、そのサービスに行うテスト全部が入る箱。
 * project.yaml として各プロジェクトディレクトリの直下に置かれる。
 */
const SecretRef = z.string().regex(/^[A-Za-z0-9_.-]+$/, t('シークレットの参照名は英数字と _ . - のみ'));
/**
 * 受信口: 外に届くもの（メール・Slack）を読む場所。expectMessage が inbox の id で指す。
 * パスワード・トークンは書かず、シークレットの参照名（…From）だけを書く（project.yaml は git で共有されるので）
 */
export const Inbox = z.discriminatedUnion('kind', [
  /** 開発・検証環境の Mailpit（送ったメールを溜めるサーバー）。url は Web 画面の URL */
  z.object({
    id: z.string().regex(/^[A-Za-z0-9_.-]+$/), kind: z.literal('mailpit'),
    url: z.string().url().refine((v) => { const u = new URL(v); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && !u.search && !u.hash; }, 'Mailpit URL must be HTTP(S), without credentials, query or fragment'),
    user: z.string().min(1).optional(), passwordFrom: SecretRef.optional(),
  }).refine((v) => Boolean(v.user) === Boolean(v.passwordFrom), 'Mailpit user and passwordFrom must be supplied together'),
  /** 有料 Gmail 連携。メールの読み取りだけを Google API へ許可する */
  z.object({ id: z.string().regex(/^[A-Za-z0-9_.-]+$/), kind: z.literal('gmail'), oauth: z.literal('google').default('google'), user: z.string().email(), workspace: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), label: z.string().min(1).max(255).default('INBOX') }).strict(),
  /** 自前 IMAP は無料。Microsoft の OAuth 提供は有料 */
  z.object({
    id: z.string().regex(/^[A-Za-z0-9_.-]+$/),
    kind: z.literal('imap'),
    host: z.string().min(1),
    port: z.number().int().min(1).max(65535).optional(),
    tls: z.enum(['tls', 'starttls', 'plain']).optional(),
    mailbox: z.string().min(1).max(255).optional(),
    user: z.string().min(1),
    passwordFrom: SecretRef.optional(),
    oauth: z.literal('microsoft').optional(),
    workspace: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).optional(),
  }).refine((v) => Boolean(v.passwordFrom) !== Boolean(v.oauth), 'Choose passwordFrom or oauth').refine((v) => !v.oauth || Boolean(v.workspace), 'OAuth requires a paid workspace'),
  /**
   * echo-mail（有料）: echo のサーバーが配るテスト用の受信箱。テスト先のアカウントに <符号>+<任意>@<ドメイン> を登録して使う。
   * 符号は書かない（サインインしたワークスペースからサーバーに聞く）。秘密も持たない
   */
  z.object({ id: z.string().regex(/^[A-Za-z0-9_.-]+$/), kind: z.literal('echo-mail'), workspace: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) }).strict(),
  /** Slack のチャンネル。ボットのトークン（channels:history）で読む */
  z.object({ id: z.string().regex(/^[A-Za-z0-9_.-]+$/), kind: z.literal('slack'), channel: z.string().min(1), tokenFrom: SecretRef }),
]);
export type Inbox = z.infer<typeof Inbox>;

/**
 * 「タスク」の見出しの横に並べる、チームの Web の開発ボード（#1535）。押すとふつうのサイトとして echo のブラウザのタブで開く。
 * project.yaml はほかの人が書きうるので https だけ（http・file: などは断る）
 */
export const ProjectBoard = z.strictObject({
  name: z.string().trim().min(1).max(100),
  url: z
    .string()
    .url()
    .refine((u) => /^https:\/\//i.test(u), { message: t('https の URL を書いてください') }),
});
export type ProjectBoard = z.infer<typeof ProjectBoard>;

/**
 * 試す対象の種類とつなぎ方（project.yaml の target）。種類を足すときはここに足し、ランナーのつなぎ方を差し替える。
 * - web: baseUrl の Web サービス
 * - electron: cwd（プロジェクトからの相対。リポジトリの中だけ）で Electron を args つきで起動する
 */
export const ProjectTarget = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('web'), baseUrl: WebUrl.or(z.literal('')) }),
  z.strictObject({
    kind: z.literal('electron'),
    cwd: z.string().min(1).default('.'),
    args: z.array(z.string()).default(['.']),
    /**
     * 取り込んだばかりのリポジトリを動く状態にするコマンド（npm ci・ビルドなど）。リポジトリの一番上で順に流す。
     * 人が「アプリ」の画面で「準備する」を押し、確かめたときだけ流れる（テストの実行は流さない）
     */
    prepare: z.array(z.string().min(1)).optional(),
  }),
  /**
   * スマホのアプリ（#1005）。いまは Android の端末を「アプリ」の画面に映して触るだけ（テストの実行・AI・ブラウザはまだ）。
   * avd = 起動する仮想の端末・serial = つながっている端末（どちらか）、appId = 開いたら起動するアプリ。
   * 値は端末のシェル・adb に渡るので、形の決まった文字だけを通す（取り込んだ他人のプロジェクトから来うる）
   */
  z.strictObject({
    kind: z.literal('mobile'),
    platform: z.literal('android'),
    avd: z.string().regex(/^[A-Za-z0-9._-]+$/, t('avd は英数字と . _ - のみ')).optional(),
    serial: z.string().regex(/^[A-Za-z0-9._:-]+$/, t('serial は英数字と . _ - : のみ')).optional(),
    appId: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/, t('appId は Android のパッケージ名（例: com.example.app）')).optional(),
  }),
]);
export type ProjectTarget = z.infer<typeof ProjectTarget>;

/** Web 以外（Electron・スマホ）の、アプリそのものを試す対象か */
export function isAppTarget(target: ProjectTarget | undefined): boolean {
  return Boolean(target && target.kind !== 'web');
}

/**
 * target と、内部で使う baseUrl をそろえる。古い形（一番上の baseUrl）は web の target として読む。
 * target と baseUrl が両方あるのは画面が設定を編集して返したときで、baseUrl が編集後の値
 */
function normalizeTarget(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const r = raw as { target?: { kind?: unknown; baseUrl?: unknown }; baseUrl?: unknown };
  if (!r.target) return { ...r, target: { kind: 'web', baseUrl: r.baseUrl } };
  if (r.target.kind === 'web') {
    const baseUrl = r.baseUrl ?? r.target.baseUrl;
    return { ...r, baseUrl, target: { ...r.target, baseUrl } };
  }
  return { ...r, baseUrl: r.baseUrl ?? '' };
}

const ProjectConfigFields = WorkspaceConfig.extend({
  /** 試す対象。読むと必ず入っている（baseUrl は web のときの target.baseUrl の写し、それ以外は空） */
  target: ProjectTarget,
  /** 人が読むプロジェクト名（対象サービス名）。 */
  name: z.string().min(1),
  /** テストを走らせるアカウント（ペルソナ）の一覧。空なら既定アカウントのみ。 */
  accounts: z.array(Account).default([]),
  /** 既定のアカウント（accounts に無い default。as を書かない節の実行者）の表示名。無ければアプリの決まった名前 */
  defaultAccountLabel: z.string().trim().min(1).optional(),
  /** 対象サービスのソース・ドキュメントへの参照。テスト設計の根拠に使う。 */
  references: z.array(Reference).default([]),
  /** 受信口（expectMessage が読む場所）。無ければ書かない */
  inboxes: z.array(Inbox).optional(),
  /** 「タスク」に並べる Web の開発ボード。無ければ書かない */
  boards: z.array(ProjectBoard).optional(),
  /**
   * 環境ごとの値の既定（テストの `{{env.名前}}`）。環境変数 GNOSIS_ECHO_ENV_<名前> があればそちらが勝つ（run-env.ts）。
   * 共有してよい値だけを書く（値は証拠にそのまま残る。秘密は fill の valueFrom）。無ければ書かない
   */
  env: z
    .record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, t('env の名前は英字か _ で始まる英数字と _ だけです')), z.union([z.string(), z.number(), z.boolean()]).transform(String))
    .optional(),
  /**
   * echo が追うブランチ（リモートの上の名前。例: develop）。遅れはこのブランチと比べ、手元が別のブランチなら知らせるだけで何もしない。
   * 無ければリモートの既定ブランチ
   */
  trackBranch: z.string().trim().regex(/^(?!-)[^\s~^:?*\[\\]+$/, t('trackBranch はブランチの名前を書いてください')).optional(),
  /** 名札（files/*.dvc）にしたファイルの本体の置き場（フォルダの絶対パス。~/ も可）。この PC の設定（files store。アプリの保存領域）が先。ここは取るときだけ使い、写す先には使わない */
  fileStore: z.string().min(1).optional(),
  /**
   * 実行の結果の保存先（result-config.ts）。id はテスト先の見分け（PC が違っても同じ）、place は場所、photos: false なら写真を送らない。
   * 鍵は書かない。この PC で人がつなぐまでは送らない
   */
  results: z.object({ id: z.string().regex(/^[a-z0-9]{8,32}$/), place: ResultPlace, photos: z.boolean().optional() }).optional(),
});

export const ProjectConfig = z.preprocess(
  normalizeTarget,
  ProjectConfigFields.superRefine((c, ctx) => {
    if (c.target.kind === 'web') return;
    if (c.target.kind === 'mobile' && !c.target.avd && !c.target.serial) {
      ctx.addIssue({ code: 'custom', path: ['target'], message: t('target に avd（起動する仮想の端末）か serial（つながっている端末）を書いてください') });
    }
    const web: [boolean, string][] = [
      [c.baseUrl !== '', 'baseUrl'],
      [c.browser !== 'chromium', 'browser'],
      [c.devices.length !== 1 || c.devices[0] !== 'pc', 'devices'],
      [c.accounts.length > 0, 'accounts'],
    ];
    for (const [bad, name] of web) {
      if (bad) ctx.addIssue({ code: 'custom', path: [name], message: t('{name} は Web のプロジェクトだけで使えます（target.kind が {kind} です）', { name, kind: c.target.kind }) });
    }
  }),
);
export type ProjectConfig = z.infer<typeof ProjectConfig>;

/**
 * テスト先のファイル形式の版（project.yaml の format）。今の版が読めない形に変えるときだけ上げる。
 * 書いていないファイルは版 1 として読む。これより新しい版は、知らない項目を落として保存し直して壊さないよう開かない。
 */
export const PROJECT_FORMAT = 1;

/** project.yaml の format がこの版で扱えるか確かめ、扱えなければ理由つきの例外にする */
export function assertProjectFormat(raw: unknown): void {
  const { format = 1 } = (raw ?? {}) as { format?: unknown };
  if (typeof format !== 'number' || !Number.isInteger(format) || format < 1) throw new Error(t('project.yaml の format が正しくありません: {format}', { format: String(format) }));
  if (format > PROJECT_FORMAT) throw new Error(t('このテスト先は新しい版の gnosis-echo で作られています（形式 {format}、この版は {known} まで）。アプリを更新してください', { format: String(format), known: String(PROJECT_FORMAT) }));
}

/** project.yaml の中身を読む。手で違う値を両方書くと baseUrl だけが効いて紛らわしいので断る */
export function parseProjectFile(raw: unknown, name: string): ProjectConfig {
  assertProjectFormat(raw);
  const { format: _format, ...r } = (raw ?? {}) as { format?: unknown; target?: unknown; baseUrl?: unknown };
  if (r.target && r.baseUrl !== undefined && r.baseUrl !== (r.target as { baseUrl?: unknown }).baseUrl) throw new Error(t('project.yaml に target と baseUrl の両方があります。target だけにしてください'));
  return ProjectConfig.parse({ name, ...r });
}

// ---- 実行結果 ----

export const StepStatus = z.enum(['passed', 'failed', 'skipped']);
export type StepStatus = z.infer<typeof StepStatus>;

/**
 * 1ステップの実行記録。steps.jsonl に1行ずつ入る。
 *
 * tStartMs / tEndMs は「録画開始からの経過ms」。
 * レビューUIがステップと動画の再生位置を同期させるための土台。
 * sourceNode/sourceTitle は証拠を自己完結にするため id と表示名の両方を刻む
 * （後からノードが改名・削除されても結果単体で読めるように）。
 */
export const StepRecord = z.object({
  index: z.number().int(),
  action: z.string(),
  describe: z.string(),
  status: StepStatus,
  tStartMs: z.number(),
  tEndMs: z.number(),
  /** このステップを定義していたノード。共通部分での失敗の帰属に使う。テストの実行では節の key */
  sourceNode: z.string().optional(),
  /** 誰として走らせたか（テストの実行で、アカウントごとのブラウザを持ち回すとき） */
  account: z.string().optional(),
  sourceTitle: z.string().optional(),
  screenshot: z.string().optional(),
  /** 失敗時の画面。後始末・ブラウザ終了より前に取る */
  aria: z.string().optional(),
  url: z.string().optional(),
  handId: z.string().optional(),
  /** download で受け取ったファイル（ケースのフォルダからの相対パス。downloads/ 配下）。 */
  file: z.string().optional(),
  /** expectMessage で合ったメッセージ（本文は頭だけ） */
  message: z.object({ from: z.string(), to: z.string(), subject: z.string(), at: z.string(), excerpt: z.string() }).optional(),
  /** take で取り出した値 */
  took: z.record(z.string(), z.string()).optional(),
  /** request で送ったもの（method・クエリ無しの URL・状態コード。ヘッダ・本文・応答は残さない） */
  request: z.object({ method: z.string(), url: z.string(), status: z.number() }).optional(),
  /** 時間切れのとき、画面を見た AI が「処理が進んでいる」と判断して延長した（ms = 足した待ち時間）。通っても隠さない */
  extended: z.object({ ms: z.number(), reason: z.string() }).optional(),
  /**
   * expectAi で読んだ文字と AI の判断（key = テストの中でこの手を指す名前。通った回の text を次の実行が「いつも」として読む）。
   * compared = 比べた前の実行（空なら比べる過去なし）、by = 判断した AI、points = 見ることごとの判断、
   * unusual = いつもと違う点、error = 判断できなかった理由（AI に頼めない・答えが来ない）
   */
  observed: z
    .object({
      key: z.string(),
      text: z.string(),
      compared: z.array(z.string()).optional(),
      by: z.string().optional(),
      points: z.array(z.object({ point: z.string(), ok: z.boolean(), reason: z.string() })).optional(),
      unusual: z.string().optional(),
      error: z.string().optional(),
    })
    .optional(),
  /** goto で開いた先（from）に相手の画面が出ず、遷移図のその画面（path）を開き直してから通した。通っても隠さない */
  reopened: z.object({ path: z.string(), title: z.string(), from: z.string() }).optional(),
  error: z.string().optional(),
  /**
   * finally = 「成否に問わず必ず実行されるルート」のステップ。省略時は本編。
   * （'cleanup' は旧名。古い実行結果を読めるように受け付ける）
   */
  phase: z.enum(['finally', 'cleanup']).optional(),
  /**
   * human = テストの途中で人が echo のタブで操作した手（テストの手ではない）。index はそのとき走っていた・次に走るテストの手の番号
   * （同じ番号のテストの手の前に挟まった）。手の結果ではないので status はいつも passed。
   * ai = タスクの節で AI が起こした手（index はほかの手と同じ実行の通し番号）。status は手の結果そのまま
   */
  by: z.enum(['human', 'ai']).optional(),
  /** ai = タスクの節で AI が起こした手: AI が書いた「なぜこの手」の一言（テストのファイル・遷移図には書かない） */
  why: z.string().optional(),
  /**
   * ai = タスクの節で AI が手を起こしたときの画面の名前（遷移図の画面名 → 一番上の見出し → ページの題 → path）。
   * 人が同じ画面を辿るため（#1271。URL の変わらないアプリでも、どの画面かが分かるように）
   */
  screen: z.string().optional(),
  /**
   * 対象要素の位置（ビューポートに対する%）。ストーリーボード UI が
   * スクショの上に「押した場所 / 確かめた場所」を描くための実データ。
   */
  target: z
    .object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() })
    .optional(),
});
export type StepRecord = z.infer<typeof StepRecord>;

/**
 * タスクの節の結果（設計: Notion「AI にタスクを頼み、やってみた結果と感想をもらうテスト」3 章）。
 * 記録の合否は節の status（passed / failed）のまま。result はその見せ分け: done = できた、not-done = できなかった、
 * not-judged = 判断できなかった（AI につながらない・ログインの壁・ブラウザが応答しない）。
 * 中断（中止・アプリの終了）は result を持たない（できなかったに数えず、前の回との比べからも外す）
 */
export const TaskReason = z.enum([
  'gave-up',
  'limit-time',
  'limit-actions',
  'limit-tokens',
  'stuck',
  'verifier-rejected',
  'no-ai',
  'app-not-running',
  'login-wall',
  'browser',
  /** 前提（前の版・別の端末・時間の経過など）を画面の操作で作れず、確かめられなかった（#1271。できなかったとは分ける） */
  'cannot-set-up',
]);
export type TaskReason = z.infer<typeof TaskReason>;

/** 理由の種類から結果を決める（できなかった / 判断できなかった） */
export function taskResultOf(reason: TaskReason | undefined): 'done' | 'not-done' | 'not-judged' {
  if (!reason) return 'done';
  return reason === 'no-ai' || reason === 'app-not-running' || reason === 'login-wall' || reason === 'browser' || reason === 'cannot-set-up' ? 'not-judged' : 'not-done';
}

export const TaskObserved = z.object({
  result: z.enum(['done', 'not-done', 'not-judged']),
  /** 前の回と比べる鍵（節・アカウント・目的・役柄・終わりの見分け方・上限・モデル・指示文）。同じ鍵の回だけ比べる */
  key: z.string().optional(),
  reason: TaskReason.optional(),
  /** 理由の一言（AI があきらめた理由・審判が認めなかった理由など） */
  note: z.string().optional(),
  /** 起こした手の数（画面を読む・拡大するは数えない） */
  actions: z.number().int().nonnegative(),
  /** 画面を読んだ回数 */
  looks: z.number().int().nonnegative(),
  /** 始めてから終わるまで（待った時間を含む） */
  ms: z.number().nonnegative(),
  /** AI の量（審判の分も含む） */
  ai: z.object({ calls: z.number().int().nonnegative(), input: z.number().int().nonnegative(), output: z.number().int().nonnegative(), model: z.string().optional() }),
  /** 通った画面の並び（遷移図の画面に当たればその名前、無ければ URL の path） */
  path: z.array(z.string()),
  /** 詰まった所。hand = 節の中の何手目（0 始まり。その節の手の記録＝sourceNode が節の key の記録を並べた順） */
  stuck: z.array(
    z.object({
      hand: z.number().int().nonnegative(),
      screen: z.string().optional(),
      kind: z.enum(['not-found', 'unclear-words', 'went-back', 'error', 'waited', 'input-rejected', 'other']),
      note: z.string(),
    }),
  ),
  /** 役柄の人の言葉での感想（3〜5 文） */
  impression: z.string().optional(),
  /** 審判の AI の判断（AI が終えたと言ったときだけ） */
  verdict: z.object({ ok: z.boolean(), reason: z.string() }).optional(),
  /**
   * 前の回との比べ。runs = 比べた実行（空なら比べる過去なし）、median = 前の回の真ん中の値、
   * slower = 前より詰まった（手数か時間が 1.5 倍以上、かつ 5 手以上多い）、newStuck = 前の回に無かった詰まった画面、
   * past = 前の回の成績（できた回 / 比べた回）、range = 前の回の手数の幅
   */
  compared: z
    .object({
      runs: z.array(z.object({ runId: z.string(), at: z.string(), host: z.string().optional() })),
      median: z.object({ actions: z.number(), ms: z.number() }).optional(),
      slower: z.boolean(),
      newStuck: z.array(z.string()),
      past: z.object({ done: z.number().int().nonnegative(), total: z.number().int().nonnegative() }),
      range: z.tuple([z.number(), z.number()]).optional(),
    })
    .optional(),
});
export type TaskObserved = z.infer<typeof TaskObserved>;

// ---- タスクの節の往復（ランナー → 親の task:turn、親 → ランナーの task:reply。CLI は動いているアプリの task-turn に中継する） ----

/** AI に見せる画面。aria は AI 向けの読み取り（ref つき）、shot は写し（JPEG の base64） */
export type TaskView = { url: string; title: string; aria: string; shot?: string; tabs: Array<{ url: string; title: string; current: boolean }> };
/**
 * 前の手の結果（起こせなかった手は ok: false と理由。手数には数えない）。why は秘密の欄に打った値を伏せたときだけ:
 * 親はこれまでの手の行を、伏せた describe と why に差し替える
 */
export type TaskLast = { ok: boolean; describe?: string; why?: string; error?: string };
/** 節の間に落ちたファイル（審判に渡す）。text は読めた中身の頭、読めなければ error */
export type TaskFile = { name: string; kind?: string; bytes: number; text?: string; error?: string };
/** AI が起こした手（n = 節の中の何手目、0 始まり） */
export type TaskHand = { n: number; describe: string; why: string; ok: boolean; error?: string; screen: string };
/**
 * session = 節の実行 1 回の名前（親はこれで履歴を持つ）。start で目的と役柄（namePrefix = AI が作るものの名前の頭 echo-test-<実行ごとの符号>。後始末が指せるように）、next で前の手の結果（zoom は拡大した写し）、
 * end で終わり方（reason が無く claim があれば AI が終えたと言った。親は審判に見せる。downloads = 節の間に落ちたファイル）
 */
export type TaskTurn =
  | { kind: 'start'; session: string; unit: string; task: { goal: string; persona: string; done?: string; namePrefix?: string; limits: { minutes: number; actions: number; tokens: number } }; view: TaskView }
  | { kind: 'next'; session: string; unit: string; view: TaskView; last?: TaskLast; zoom?: string }
  | { kind: 'end'; session: string; unit: string; reason?: TaskReason; note?: string; claim?: string; view?: TaskView; path: string[]; hands: TaskHand[]; downloads?: TaskFile[] };
/** AI の次の 1 手。stop は親が止める（AI の量の上限など） */
export type TaskMove =
  | { kind: 'act'; step: Record<string, unknown>; why: string }
  | { kind: 'zoom'; box: { x: number; y: number; w: number; h: number } }
  | { kind: 'wait'; seconds: number; why: string }
  | { kind: 'finish'; claim: string }
  | { kind: 'give-up'; reason: string }
  | { kind: 'cannot-set-up'; reason: string }
  | { kind: 'stop'; reason: TaskReason; note?: string };
/** end への答え。key は比べる鍵のうち親が知っている分（モデル・指示文）を足したもの */
export type TaskSummary = { impression?: string; stuck: TaskObserved['stuck']; verdict?: { ok: boolean; reason: string }; ai: TaskObserved['ai']; key: string };
/** 親の答え。start / next には move、end には summary。error は頼めなかった理由（reason は no-ai か app-not-running） */
export type TaskReply = { move?: TaskMove; summary?: TaskSummary; error?: string; reason?: TaskReason };

export const CaseResult = z.object({
  /** テストノードの id。歴史的経緯でフィールド名は caseId のまま。 */
  caseId: z.string(),
  title: z.string(),
  status: z.enum(['passed', 'failed']),
  startedAt: z.string(),
  finishedAt: z.string(),
  video: z.string().optional(),
  trace: z.string().optional(),
  steps: z.array(StepRecord),
  diagnosis: FailureDiagnosis.optional(),
  diagnosisError: z.string().optional(),
  /**
   * 必ず実行ルートで失敗があった。本編成功時はテスト自体も失敗になる（条件付き意味論）。
   * 本編失敗後の空振りでも立つので、レビュー時に「何が残ったか」をスクショで確認する。
   */
  finallyFailed: z.boolean().optional(),
  /** テスト（操作と確認の DAG）の実行: 節ごとの結果 */
  units: z
    .array(
      z.object({
        key: z.string(),
        title: z.string(),
        kind: z.enum(['op', 'check', 'task']),
        account: z.string(),
        /** 節の on で決めた端末（無ければ実行の端末） */
        device: z.enum(DEVICE_IDS).optional(),
        status: z.enum(['passed', 'failed', 'notRun']),
        confirms: z.string().optional(),
        error: z.string().optional(),
        /** タスクの節の結果（kind: task だけ） */
        task: TaskObserved.optional(),
        /**
         * 節が始まる前に居るはずの画面の目印を見た結果（#986）。missing が空なら目印は揃っていた。
         * login はログイン画面に居た（前提の欠けではなくログイン切れ）。今は見て残すだけで、合否は変えない
         */
        needs: z
          .object({
            screen: z.string(),
            title: z.string(),
            missing: z.array(z.object({ role: z.string(), name: z.string() })),
            login: z.literal(true).optional(),
          })
          .optional(),
      }),
    )
    .optional(),
  /** テストの実行: 機能ごとの結果（confirmed / failed / unverified） */
  features: z
    .array(z.object({ feature: z.string(), status: z.enum(['confirmed', 'failed', 'unverified']), checks: z.array(z.string()) }))
    .optional(),
  /** テストの実行: ブラウザ（アカウント、実行と違う端末なら「アカウント@端末」）ごとの録画（video は最初の分） */
  videos: z.record(z.string(), z.string()).optional(),
  /**
   * テストの実行: video の録画が始まった時刻（テストの始まりからの ms。#1192）。
   * 手の tStartMs から引くと録画の再生位置になる。無ければ 0（録画はテストの始まりと同時）
   */
  videoStartMs: z.number().nonnegative().optional(),
  /**
   * テストの実行: video の枠の中で絵が占める大きさ（左上から。#1192）。echo のタブの録画は、タブが枠より小さいと
   * 絵が左上に寄って残りが灰色になるので、画面はこの範囲だけを切り出して見せる。無ければ枠いっぱい
   */
  videoFrame: z.object({ width: z.number().positive(), height: z.number().positive() }).optional(),
  /** テストの実行: 走らせた端末（端末を決めていない節が開いた端末）。無ければ PC か、端末に依らないテスト */
  device: z.enum(DEVICE_IDS).optional(),
  /** テストの実行: この実行で使った値（作ったものの名前。後始末・調べ物用） */
  values: z.record(z.string(), z.string()).optional(),
  /** やり直し（--retries）をして走らせた回数。やり直していなければ無い。落ちた回の結果は画像・録画ごと attempt-<n>/ に残る */
  attempts: z.number().int().positive().optional(),
  /** agent send の確かめ: 項目ごとの結果（agent-check.ts）。shot は結果の置き場からの相対、無ければ noShot に理由 */
  checks: z
    .array(
      z.object({
        title: z.string(),
        expected: z.string(),
        result: z.enum(['passed', 'failed', 'unverified']),
        observed: z.string(),
        url: z.string().optional(),
        shot: z.string().optional(),
        noShot: z.string().optional(),
        /** 写真は共通のログインのタブのもの（チームへ送らない） */
        common: z.literal(true).optional(),
        at: z.string().optional(),
      }),
    )
    .optional(),
  /** やり直して通った（1 回目以降に落ちて、最後は成功）。成功だが不安定で、直す対象 */
  flaky: z.literal(true).optional(),
});
export type CaseResult = z.infer<typeof CaseResult>;

export const RunManifest = z.object({
  runId: z.string(),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  baseUrl: z.string(),
  /**
   * 実行のきっかけ。デスクトップ・CLI が書くのは今は manual だけだが、サーバー実行
   * （schedule / webhook）の結果を古いアプリが読めるように、最初から列挙にしておく。
   */
  trigger: z.enum(['manual', 'cli', 'schedule', 'webhook', 'import']).default('manual'),
  cases: z.array(
    z.object({
      caseId: z.string(),
      status: z.enum(['passed', 'failed']),
      /**
       * 人が「中止」を押して途中で止めたテスト。status は failed のまま（結果は揃っていない）だが、
       * 一覧では「失敗」ではなく「中止」として見せる。中止後に走らなかったテストは manifest に載らない。
       */
      cancelled: z.boolean().optional(),
    }),
  ),
});
export type RunManifest = z.infer<typeof RunManifest>;
