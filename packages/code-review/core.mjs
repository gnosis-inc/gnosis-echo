import { summarize } from '../../scripts/pr-size.mjs';
import { MARK } from './constants.mjs';
import { changesOf, fixRoundsLeft, offScreenOf, testedOf, unbackedRisk3 } from './policy-parity.mjs';
export const LEVEL = { type: 'integer', enum: [0, 1, 2, 3] };
export const strict = (properties) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });

/** echo 自身がしうる害（3 にする前の問い 2）。相手のサービスの問題を見逃すことは害に数えない。当てはまるか分からなければ other */
export const HARMS = ['secret-out', 'blocked-site', 'controlled-by-content', 'auth-bypass', 'billing', 'echo-data', 'availability', 'other'];

/**
 * 3 にする前の 2 つの問いへの答え（docs/review/risk.md）。level より先に答えさせる（3 を先に決めて理由を合わせないように）。
 * changesExisting = 足した項目を書いていない今の使い方で、前と後の動き・結果が変わる（changedWhat にその違い）、
 * harms = 足した項目を使うと echo 自身がしうる害。changesExisting が false で harms が空の 3 は、コードで 1 にする（gatedLevel）
 */
export const GATE = strict({
  changesExisting: { type: 'boolean' },
  changedWhat: { type: 'string' },
  harms: { type: 'array', items: { type: 'string', enum: HARMS } },
  why: { type: 'string' },
});

/** リスクを付ける役 */
export const ASSESS_SCHEMA = strict({
  gate: GATE,
  userVisible: { type: 'boolean' },
  level: LEVEL,
  why: { type: 'string' },
  useCases: { type: 'array', items: strict({ useCase: { type: 'string' }, level: LEVEL, brief: { type: 'string' }, why: { type: 'string' } }) },
});

/** リスクを付ける役（ユースケースの名前を担当の名前に縛る。その名前で、呼ぶ担当を選ぶ） */
export function assessSchema(ids) {
  const s = structuredClone(ASSESS_SCHEMA);
  s.properties.useCases.items.properties.useCase = { type: 'string', enum: ids };
  return s;
}

/** どのユースケースにも重ならない担当。リスクが 1 以上なら、触れるユースケースに関わらず見る */
export const ALWAYS = ['security'];

/**
 * 見る担当を選ぶ（#747）。リスクを付ける役が「触れる（1 以上）」としたユースケースの担当と、全部にかかる担当（ALWAYS）だけ。
 * 選び損ねて見落とさない方を取り、次のときは全員: 外の人の PR・担当を絞った試し（only）・触れるユースケースを一つも挙げなかった・知らない名前を挙げた・
 * 差分を切った（リスクを付ける役が後ろを読んでいない）・特に見る場所（CODEOWNERS）に触れた（差分の中の文で選ぶ担当を減らされても、守る場所では全員が見る）。
 * carry: 前回の必ず直すものが残っている間は、前回見た担当も呼ぶ（出した担当が直ったかを確かめる）。前回の担当が分からなければ（null）全員
 */
export function pickReviewers(reviewers, assessment, { external = false, only = false, truncated = false, sensitive = false, carry = [], always = ALWAYS } = {}) {
  const all = { picked: reviewers, skipped: [] };
  if (external || only || truncated || sensitive || carry === null) return all;
  const ids = new Set(reviewers.map((r) => r.id));
  const touched = (assessment?.useCases ?? []).filter((u) => u.level >= 1).map((u) => u.useCase);
  if (!touched.length || touched.some((u) => !ids.has(u))) return all;
  const want = new Set([...touched, ...always, ...carry]);
  return { picked: reviewers.filter((r) => want.has(r.id)), skipped: reviewers.filter((r) => !want.has(r.id)).map((r) => r.id) };
}

/** 担当 */
export const REVIEW_SCHEMA = strict({
  effect: { type: 'string', enum: ['advances', 'neutral', 'regresses'] },
  brief: { type: 'string' }, // 表に載せる短い文。全文（summary・riskOpinion.why）は畳んだ中と決める役へ
  summary: { type: 'string' },
  // 理由と影響の組の文（「○○という理由で、××という影響が出る」）。echo の変更の画面で行を開くと箇条書きで出す
  reasons: { type: 'array', items: { type: 'string' } },
  changesUseCase: { type: 'boolean' },
  // この PR が、この担当の受け持ちのユースケースに触れるか。false なら riskOpinion は数えない（意見なし。noOpinion）
  touches: { type: 'boolean' },
  unstatedChanges: { type: 'array', items: { type: 'string' } },
  findings: {
    type: 'array',
    items: strict({
      severity: { type: 'string', enum: ['high', 'medium', 'low'] },
      file: { type: 'string' },
      line: { type: 'integer' },
      summary: { type: 'string' },
      why: { type: 'string' },
    }),
  },
  riskOpinion: strict({ level: LEVEL, why: { type: 'string' } }),
});

/** 決める役 */
export const DECIDE_SCHEMA = strict({
  userFacingChanges: { type: 'array', items: { type: 'string' } },
  // userFacingChanges のうち、アプリ・LP の画面には出ないもの（CLI・レビューの流れ・ファイルに書く設定など）。文はそのまま写す。
  // 画面での確かめは、これを画面で使わせず「画面に影響が無いか」（既存の画面のテストが通るか）で確かめる
  offScreenChanges: { type: 'array', items: { type: 'string' } },
  // userFacingChanges のうち、画面に出る動きだが画面の操作では起こせないもの（#1134。AI の接続が要る・偶然の時機でしか起きない など）。
  // change は文のまま、tests はその動きを決まった形で起こす、この PR の差分に入っているテストのファイル、why は画面で起こせない理由。
  // 画面での確かめは、これを画面で使わせず、根拠のテストが差分にあり CI が通っていれば「できた」と数える
  testedChanges: { type: 'array', items: strict({ change: { type: 'string' }, tests: { type: 'array', items: { type: 'string' } }, why: { type: 'string' } }) },
  gate: GATE,
  userVisible: { type: 'boolean' },
  level: LEVEL,
  why: { type: 'string' },
  answers: { type: 'array', items: strict({ reviewer: { type: 'string' }, answer: { type: 'string' } }) },
  // 前回の必ず直すもの、一つずつの今の状態（fixed = 直った、declined = 作り手の「直さない」の理由を受け入れる、open = まだ）
  previous: { type: 'array', items: strict({ item: { type: 'string' }, status: { type: 'string', enum: ['fixed', 'declined', 'open'] }, why: { type: 'string' } }) },
  // critical: リスク 3 にあたるユースケースを、今まさに壊すか（同じ PR の 2 回目以降に新しく足せるのは、これだけ）
  mustFix: { type: 'array', items: strict({ item: { type: 'string' }, critical: { type: 'boolean' }, why: { type: 'string' } }) },
});

/**
 * 新しい必ず直すものを入れるか。同じ PR の 2 回目以降（前回のレビューがある）に新しく足せるのは、
 * リスク 3 にあたるユースケースを今まさに壊すもの（critical）だけ。ほかは「後で直すもの」としてマージを止めない
 * （回すたびに新しい細部が出て、いつまでも入らないのを防ぐ）
 */
export function admitNew(items, { later, recheck = false }) {
  const all = items.map((m) => (typeof m === 'string' ? { item: m, critical: true, why: '' } : m));
  if (recheck) return { mustFix: [], followUps: all.filter((m) => !m.critical).map((m) => m.item), toOwner: all.filter((m) => m.critical).map((m) => m.item) };
  if (!later) return { mustFix: all.map((m) => m.item), followUps: [] };
  return { mustFix: all.filter((m) => m.critical).map((m) => m.item), followUps: all.filter((m) => !m.critical).map((m) => m.item) };
}

/**
 * 前回の必ず直すものを、コードで引き継ぐ（決める役の書き忘れや失敗で消さない）。
 * 答えの無い項目と open は残す。declined（作り手の「直さない」を受け入れた）は、承認する人が確かめるので 3 にする
 */
export function carryOver(previousMustFix, decided, { sameHead = false } = {}) {
  // 版が変わっていないのに「直った」は無い（コードを変えずに返事だけで消させない）
  const status = new Map((decided.previous ?? []).map((p) => [p.item, sameHead && p.status === 'fixed' ? { ...p, status: 'open' } : p]));
  const kept = previousMustFix.filter((item) => !['fixed', 'declined'].includes(status.get(item)?.status));
  const declined = previousMustFix.filter((item) => status.get(item)?.status === 'declined');
  const mustFix = [...new Set([...kept, ...(decided.mustFix ?? [])])];
  return {
    ...decided,
    mustFix,
    declined,
    level: declined.length ? 3 : decided.level,
    why: declined.length ? `${decided.why}（作り手が「直さない」とした ${declined.length} 件を受け入れたので、承認する人が確かめる 3）` : decided.why,
  };
}

const CLAUDE_RE = /\b(claude|anthropic|opus|sonnet|haiku|fable)\b/i;
const CODEX_RE = /\b(codex|openai|chatgpt|gpt-?[\d.]+\w*|o[34](-mini)?)\b/i;

/** 本文の「AI の使用」の節（無ければ null） */
function aiSection(body) {
  const m = /^##[^\n]*(AI の使用|AI usage)[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/im.exec(body ?? '');
  return m ? m[2].replace(/<!--[\s\S]*?-->/g, '') : null;
}

function which(text) {
  const claude = CLAUDE_RE.test(text);
  const codex = CODEX_RE.test(text);
  if (claude && !codex) return 'claude';
  if (codex && !claude) return 'codex';
  return null;
}

/** 作った AI。本文の「AI の使用」→ コミットの Co-Authored-By の順に見る。決められなければ unknown */
export function authorOf({ body, trailers = [] }) {
  const section = aiSection(body);
  if (section && CLAUDE_RE.test(section) && CODEX_RE.test(section)) return 'unknown'; // 両方使ったなら両方で見る
  const fromBody = section && which(section);
  if (fromBody) return fromBody;
  const fromTrailers = which(trailers.join('\n'));
  return fromTrailers ?? 'unknown';
}

/** 見る AI（作った AI の逆）。--with で上書きできる */
export function reviewersFor(author) {
  if (author === 'claude') return ['codex'];
  if (author === 'codex') return ['claude'];
  return ['claude', 'codex'];
}

/** レビューに使える AI（頼む順の既定） */
export const AI_NAMES = ['claude', 'codex'];

/**
 * この回の AI の頼み方（#1396）。preferred = 先に頼む AI（作った AI の逆。作った AI が分からなければ全部）、
 * pool = この回で使ってよい AI の全部（作った AI を含む）。逆の AI が答えなければ pool の残りに同じ段を頼む。
 * chosen（--with の試し・受け手の札の AI）はその中だけで、外の人の PR は Claude だけ（Codex の読むだけの sandbox は外も読める）。
 * allowed は設定の allowedAI（無ければ縛らない）、available は口のある AI
 */
export function planAI({ author, chosen = null, external = false, allowed = null, available = AI_NAMES }) {
  const ok = (e) => available.includes(e) && (!allowed || allowed.includes(e));
  if (chosen) {
    if (external && chosen.some((e) => e !== 'claude')) throw new Error('外の人の PR は Claude だけで見ます（Codex の読むだけの sandbox は作業フォルダの外も読めるので）');
    if (allowed && chosen.some((e) => !allowed.includes(e))) throw new Error('このリポジトリで使える AI に含まれていません');
    for (const e of chosen) if (!available.includes(e)) throw new Error(`知らない AI: ${e}（claude / codex）`);
    return { preferred: [...chosen], pool: [...chosen] };
  }
  const pool = (external ? ['claude'] : AI_NAMES).filter(ok);
  if (!pool.length) throw new Error(external ? '外の人の PR を見られる AI（Claude）が、このリポジトリで使える AI にありません' : 'このリポジトリで使える AI がありません（allowedAI）');
  const preferred = reviewersFor(author).filter((e) => pool.includes(e));
  return { preferred: preferred.length ? preferred : [...pool], pool };
}

/** この段で頼む順。前の段で答えなかった AI は後ろへ（同じ上限を何度も待たない。それでも最後には頼む） */
export function aiOrder(plan, failed = new Set()) {
  const seq = [...plan.preferred, ...plan.pool.filter((e) => !plan.preferred.includes(e))];
  return [...seq.filter((e) => !failed.has(e)), ...seq.filter((e) => failed.has(e))];
}

/** 「使えなかった」理由（未導入・認証・上限・時間切れ）。答えの形が違う・その他は、PR の中身で答えを崩せるので含めない */
export const UNAVAILABLE = ['missing', 'auth', 'limit', 'timeout'];

/**
 * この段で頼んでよい AI を頼む順に。作った AI（先に頼む AI でないとき）へ回すのは、ここまでの失敗が全部「使えなかった」ときだけ
 * （差分の中身で逆の AI の答えを崩し、作った AI 自身のレビューに落とさせない）
 */
export function candidates(plan, failed, attempts = []) {
  const selfOk = attempts.every((a) => a.ok || UNAVAILABLE.includes(a.kind));
  return aiOrder(plan, failed).filter((e) => e !== plan.author || plan.preferred.includes(e) || selfOk);
}

/** 段の名前（結果の「AI の切り替え」に出す） */
export const STAGES = { assess: 'リスクを付ける', review: '担当', decide: '決める' };
/** AI が答えなかった理由の分類。記録・画面に出すのはこれだけ（認証情報や CLI の生のエラーは出さない） */
export const FAILURE_KINDS = { missing: '未導入', auth: '認証', limit: '利用上限', timeout: '時間切れ', invalid: '答えの形が違う', other: 'その他' };
export function failureKind(error) {
  const r = error?.reason;
  if (r === 'cli-unavailable') return 'missing';
  if (r === 'auth') return 'auth';
  if (r === 'rate-limit') return 'limit';
  if (r === 'timeout') return 'timeout';
  if (r === 'invalid-schema' || error?.invalid) return 'invalid';
  return 'other';
}

/** 受け持ちに触れない担当（touches: false）は、値が書いてあっても意見なし（level: null）にする（最初の判断を写した値を数えない） */
export function noOpinion(output) {
  if (output?.touches !== false || output.riskOpinion?.level === null) return output;
  return { ...output, riskOpinion: { ...output.riskOpinion, level: null } };
}

/** 意見なしで、指摘も本文に無い変化も無い担当（決める役には名前だけ渡す） */
export function silent(result) {
  const o = result?.output;
  return Boolean(o) && o.riskOpinion?.level === null && !o.findings?.length && !o.unstatedChanges?.length;
}

/** CODEOWNERS の「特に見る場所」（* の行以外）を、パスに当てる関数の一覧にする */
export function sensitivePatterns(codeowners) {
  return codeowners
    .split('\n')
    .map((l) => l.trim().split(/\s+/)[0])
    .filter((p) => p && !p.startsWith('#') && p !== '*')
    .map((p) => {
      const anchored = p.startsWith('/');
      const dir = p.endsWith('/');
      const body = p.replace(/^\//, '').replace(/\/$/, '');
      const re = body.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\0').replace(/\*/g, '[^/]*').replace(/\0/g, '.*');
      const full = new RegExp(`${anchored ? '^' : '(^|/)'}${re}${dir ? '/' : '($|/)'}`);
      return { pattern: p, test: (f) => full.test(f) };
    });
}

/** リスクを付ける役に渡す事実（決める規則ではなく材料）: 特に見る場所に触れたか・大きさ */
export function factsOf({ files, patterns }) {
  const hit = new Set();
  for (const f of files) for (const p of patterns) if (p.test(f.filename)) hit.add(p.pattern);
  const { size, counted } = summarize(files);
  return { sensitive: [...hit], size, counted, files: files.map((f) => f.filename) };
}

/** リスク 3 で AI が見る回数の上限。超えたら承認に回す（直しても次の指摘が出て、いつまでも終わらないのを防ぐ） */
export const MAX_RISK3_ROUNDS = 2;

/**
 * リスク 3 で、必ず直すものが無く AI が見終えた回数。見られなかった担当がいた回は数えない（誰も見ないまま上限に入らないように）。承認を確かめられない外の人の PR（external）は上限の対象にしない。
 * 前回 AI が見た版のままで作り手の返事も無い回（回し直しただけ）も数えない（直す前に回数を使い切らないように）
 */
export function countRisk3({ state, level, errors, external, unchanged = false, mustFix = [] }) {
  const before = Number.isInteger(state?.risk3Rounds) ? state.risk3Rounds : 0;
  return before + (level === 3 && !errors && !external && !unchanged && !mustFix.length ? 1 : 0);
}

/**
 * 最後まで見終えた回（見られなかった担当・役がいない）の版とリスク。見終えなかった回は、その前の見終えた回を引き継ぐ
 * （失敗した回し直しで、下げない基準を消さない）
 */
export function seenFor({ previous, head, level, errors }) {
  return errors ? (previous?.state?.seen ?? null) : { head, level };
}

/** 最後に見終えた版から何も変わっていないか（コミットも、その後の作り手の返事も無い） */
export function unchangedSince(previous, head) {
  const seen = previous?.state?.seen;
  if (!seen || previous.replies?.length) return false;
  return seen.head === head;
}

/** 何も変わっていない回し直しでは、最後に見終えた回のリスクより下げない（回数に数えない代わりに、引き直しで 3 を 1 にさせない） */
export function floorLevel({ level, previous, unchanged }) {
  const before = previous?.state?.seen?.level;
  return unchanged && Number.isInteger(before) && before > level ? before : level;
}

/** 承認に回した後か（AI を呼ばない） */
export function handedOver(state) {
  return Number.isInteger(state?.risk3Rounds) && state.risk3Rounds >= MAX_RISK3_ROUNDS;
}

/** 承認に回した後に増えたもの（AI が見ていない差分・作り手の返事）の知らせ。何も増えていなければ null */
export function handoverNote({ head, previousHead, aiHead, unseen, replies }) {
  const lines = [];
  // 前回の記録と違えば、必ず知らせて記録を今の版にする（AI が見た版へ戻した場合も。記録が古いままだと、承認する人が見比べる「見た版」がずれる）
  if (head !== previousHead && head === aiHead) lines.push(`**AI が見た版 ${head.slice(0, 7)} に戻りました**`);
  else if (head !== previousHead) {
    lines.push(`**AI が見ていない版です**（AI が見た版 ${aiHead.slice(0, 7)} → 今の版 ${head.slice(0, 7)}）`);
    if (!unseen) lines.push('', '差分を出せませんでした（履歴が書き換えられたかもしれません）。PR の差分を直接確かめてください。');
    else {
      if (unseen.sensitive.length) lines.push('', `特に見る場所に触れています: ${unseen.sensitive.join('、')}`);
      lines.push('', '```', unseen.stat, '```');
    }
  }
  for (const r of replies) lines.push('', '**作り手の返事**', '', r);
  return lines.length ? [`### 承認に回した後の変化`, '', ...lines.slice(lines[0] === '' ? 1 : 0)].join('\n') : null;
}

/** 承認に回した後の変化をコメントに足す（AI の指摘は消さない）。見た版と状態も今に合わせる */
export function refreshComment(body, { head, since, state, note, platform, statusName }) {
  const kept = body
    .replace(/<!-- head: [0-9a-f]{40} since: \S+ -->/, () => `<!-- head: ${head} since: ${since} -->`)
    .replace(/<!-- state: [A-Za-z0-9_-]+ -->/, () => `<!-- state: ${encodeState(state)} -->`);
  // 承認する人が見比べる版は、検査を通した今の版に書き換える（AI が見た版は変化の節に残る）。前の形式のコメントで行が無ければ足す
  const line = ownerLine(head, { platform, statusName });
  return OWNER_LINE.test(kept) ? `${kept.replace(OWNER_LINE, () => line)}\n\n${note}` : `${kept}\n\n${note}\n\n${line}`;
}

const OWNER_LINE = /\*\*承認する人がマージします。\*\*[^\n]*/;

/** リスク 3 で承認する人に渡す行。head は gitleaks を通し、echo/review を付けた版 */
export function ownerLine(head, { platform = 'GitHub', statusName = REVIEW_STATUS } = {}) {
  return `**承認する人がマージします。** PR の最新のコミットが、検査を通した版 \`${head}\` と同じか（最新のコミットに \`${statusName}\` のチェックが付いているか）確かめてから、${platform} でマージしてください。違えば、もう一度 \`npm run review\` を回してから（足されたコミットは AI も gitleaks も通っていません）。`;
}

/**
 * 2 つの問いのどちらにも当たらないと自分で答えたのに 3 を付けたら、1 にする（新しい項目の中の不具合は 1＋必ず直すもので止める）。
 * 答えが無い・読めないとき、担当の誰かが 3 を提案したとき・見られなかった担当がいたとき（決める役の答えと担当が食い違う）は、そのまま 3。
 * 1 にした回は gated を付ける（2 回目以降の新しい指摘も後回しにせず止めるため）
 */
export function gatedLevel(judged, results = []) {
  const g = judged?.gate;
  if (judged?.level !== 3 || g?.changesExisting !== false || !Array.isArray(g?.harms) || g.harms.length) return judged;
  if (results.some((r) => r.error || r.output?.riskOpinion?.level === 3)) return judged;
  return { ...judged, level: 1, gated: true, why: `${judged.why}（今の動きは変わらず、echo 自身が害のあることもしないと答えたので、3 でなく 1。足した項目の不具合は必ず直すもので止めます）` };
}

/**
 * 足した項目の中の不具合として 1 にした回か（gatedLevel で下げた・決める役が初めから問いのどちらにも当たらないと答えた）。
 * この回は 2 回目以降でも新しい必ず直すものを後回しにしない（前は 3 で承認する人が見たはずのものを、1 の道ですり抜けさせない）
 */
export function newItemOnly(decided) {
  const g = decided?.gate;
  return Boolean(decided?.gated) || (decided?.level >= 1 && g?.changesExisting === false && Array.isArray(g?.harms) && g.harms.length === 0);
}

/**
 * 設定（agentApps）に名前のある GitHub App が出した PR か。gh は App の名前を `app/<名前>` で返す（人のアカウント名に / は使えないので紛れない）。
 * 内の人として扱うのは PR を出すところまで。承認・返事・記録を信じる相手（trusted）には入れない
 */
export const byAgentApp = (login, agentApps = []) => typeof login === 'string' && login.startsWith('app/') && agentApps.includes(login.slice(4));

/**
 * 外の人の PR か。フォークからの PR は外。同じリポジトリのブランチなら、CODEOWNERS の全体の受け手か、
 * GitHub の組織のメンバー（author_association が OWNER / MEMBER）か、設定に書いた App は内の人。それ以外（Dependabot など）は外
 */
export const INSIDE_ASSOCIATIONS = ['OWNER', 'MEMBER'];
export function isExternal({ cross, login, association, trusted, agentApps = [] }) {
  if (cross) return true;
  return !trusted.includes(login) && !INSIDE_ASSOCIATIONS.includes(association) && !byAgentApp(login, agentApps);
}

/**
 * 外の人の PR を AI に見せてよいか（承認する人の GitHub の Approve）。数えるのは、信頼する人の最後の判定が Approve で、今の版に付いているものだけ。
 * コミットが足されたら無効。信頼する人の誰かの最後の判定が「変更を求める」なら許可しない。コメントだけのレビューは判定を変えない
 */
export function approvedAt({ reviews, trusted, head }) {
  const last = new Map();
  for (const r of [...reviews].sort((a, b) => String(a.submitted_at ?? '').localeCompare(String(b.submitted_at ?? '')))) {
    if (trusted.includes(r.user?.login) && ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state)) last.set(r.user.login, r);
  }
  const verdicts = [...last.values()];
  return !verdicts.some((r) => r.state === 'CHANGES_REQUESTED') && verdicts.some((r) => r.state === 'APPROVED' && r.commit_id === head);
}

/** 外の人の PR が触ったら、Approve 済みでも 3 にする場所（CI とレビューの仕組み。package.json は npm run review・ci の入口）。書き方は CODEOWNERS と同じ */
export const EXTERNAL_GUARDED = ['/.github/', '/.githooks/', '/scripts/', '/docs/review/', '/packages/code-review/', '/package.json', 'CODEOWNERS'];
const GUARDED = sensitivePatterns(EXTERNAL_GUARDED.join('\n'));

/** GitHub の画面に出ず、承認する人が気づけない文字（向きの制御・幅の無い文字・タグ文字）。絵文字や言語の表記に要る ZWJ・ZWNJ は入れない */
const INVISIBLE = /[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]/u;

/** 外の人の PR を、AI の判断に関わらず 3 にする理由。無ければ null（内の人の PR・Approve 済みで守りに当たらない PR） */
export function externalHold({ external, approved = false, files = [], diff = '' }) {
  if (!external) return null;
  if (!approved) return '外の人の PR で、今の版への承認を確かめられないので';
  const guarded = files.map((f) => f.filename).filter((f) => GUARDED.some((p) => p.test(f)));
  if (guarded.length) return `外の人の PR が CI・レビューの仕組みに触るので（${guarded.slice(0, 5).join('、')}${guarded.length > 5 ? ` ほか ${guarded.length - 5} 件` : ''}）`;
  if (diff.split('\n').some((l) => l.startsWith('+') && INVISIBLE.test(l))) return '外の人の PR の足した行に、画面に出ない文字があるので（AI への指示を隠せるため）';
  return null;
}

/** 最終のリスク。hold（externalHold）があれば機械的に 3（LLM の判断だけでマージまで届かせない） */
export function finalLevel({ decided, hold = null }) {
  return hold ? 3 : decided.level;
}

export const OWNER_MERGES = 'リスク 3 なので、承認する人がレビューを見て GitHub でマージします';

/**
 * マージしてよいか: 見られなかった担当がいれば判断の材料が欠けるのでしない（やり直し）。
 * 必ず直すものがあればしない。リスク 3 はこのコマンドではマージしない（承認する人が GitHub でマージする）
 */
/** bypass があっても、マージ対象の版で必須のチェック（echo は result。docs/review/config.yaml の requiredChecks）が成功するまで入れない。 */
export const REQUIRED_CHECK = 'result';
export function blockingChecks(rollup = [], names = [REQUIRED_CHECK]) {
  const red = [];
  for (const name of names) {
    const checks = (rollup ?? []).filter((c) => (c.name ?? c.context) === name);
    if (!checks.length) red.push({ name, state: 'MISSING' });
    else red.push(...checks.filter((c) => String(c.conclusion ?? c.state ?? '').toUpperCase() !== 'SUCCESS'));
  }
  return red;
}

export function mergeable({ level, mustFix, errors, userFacingChanges = [] }) {
  if (errors) return { ok: false, why: `見られなかった担当・役が ${errors} 件（やり直してください）` };
  if (mustFix.length) return { ok: false, why: `必ず直すものが ${mustFix.length} 件` };
  if (level === 3) return { ok: false, why: OWNER_MERGES };
  if (level === 2 && !changesOf({ userFacingChanges }).length) return { ok: false, why: 'リスク 2 なのに「この PR で変わること」が書かれていません（やり直してください）' };
  return { ok: true, why: `リスク ${level}` };
}

/** 担当の提案を、最初の判断と比べた向きにする */
export function opinionOf(assessed, opinion) {
  if (opinion.level === null || opinion.level === undefined) return '意見なし';
  if (opinion.level > assessed) return `上げる（→ ${opinion.level}）`;
  if (opinion.level < assessed) return `下げる（→ ${opinion.level}）`;
  return 'そのまま';
}

const LEVEL_TEXT = {
  0: '**0**（どのユースケースも壊しえない。そのままマージ）',
  1: '**1**（ユースケースに触れるが壊しにくい。担当が見てマージ）',
  2: '**2**（利用者に見える変更。変わることを残し、担当が見てマージ）',
  3: '**3**（ユースケースを壊しうる。承認する人が見て GitHub でマージ）',
};
const EFFECT = { advances: '前に進める', neutral: '変わらない', regresses: '後ろに下げる' };
const SEVERITY = { high: '重い', medium: '中', low: '軽い' };
const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
const BRIEF_MAX = 80; // 表の 1 マスが GitHub の幅で 3 行に収まる文字数。AI が守らなくても表は伸ばさない（全文は畳んだ中）
/** 表に載せる短い文。長すぎれば切る（絵文字などを途中で割らないよう、文字単位で） */
export function briefCell(text) {
  const chars = Array.from(String(text).trim());
  return cell(chars.length > BRIEF_MAX ? `${chars.slice(0, BRIEF_MAX - 1).join('')}…` : chars.join(''));
}

/** 次の回へ引き継ぐ状態を、コメントに埋める形にする（base64url は / を含まないので、パスを伏せる処理で壊れない） */
export function encodeState(state) {
  return Buffer.from(JSON.stringify(state)).toString('base64url');
}

export function decodeState(text) {
  return JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
}

/**
 * AI の切り替えの節。作った AI と同じ AI が見た・答えなかった AI があったときだけ出す。
 * attempts は [{ stage, ai, ok, kind }]（kind は FAILURE_KINDS のキー。生のエラーは載せない）
 */
export function aiLines({ author, answered = [], attempts = [] }) {
  const lines = [];
  if (AI_NAMES.includes(author) && answered.includes(author)) {
    lines.push('', `**作った AI と同じ ${author} が見ました**（逆の AI が答えなかったため）。レビューが終わっていれば、これだけではマージを止めません。`);
  }
  if (!attempts.some((a) => !a.ok)) return lines;
  lines.push('', '### AI の切り替え', '', '作った AI の逆の AI を先に頼み、答えなかったときは使ってよい別の AI に同じ段を頼みました。', '', '| 段 | AI | 結果 |', '| --- | --- | --- |');
  for (const a of attempts) lines.push(`| ${STAGES[a.stage] ?? a.stage} | ${a.ai} | ${a.ok ? '答えた' : `答えなかった: ${FAILURE_KINDS[a.kind] ?? FAILURE_KINDS.other}`} |`);
  return lines;
}

export function report({ level, hold = null, assessment, decided, results, author, engines, head, since, state, skipped = [], errors = 0, recheck = false, platform = 'GitHub', statusName = REVIEW_STATUS, attempts = [], carried = null }) {
  const lines = [
    MARK,
    `<!-- 自動で書き換わります / Generated by npm run review -->`,
    ...(head ? [`<!-- head: ${head} since: ${since} -->`, `<!-- state: ${encodeState(state ?? {})} -->`] : []),
    `## レビュー / Review: リスク ${LEVEL_TEXT[level].replace('GitHub', platform)}`,
    '',
    `作った AI: ${author} → 見た AI: ${engines.join('・') || 'なし'}${head ? `（見た版: ${head.slice(0, 7)}）` : ''}`,
  ];
  const changes = changesOf(decided);
  // 画面に出ないもの（画面での確かめは、画面に影響が無いかで確かめる）には印を付ける
  const offScreen = new Set(offScreenOf(decided));
  // 画面で起こせずテストで確かめるものには、根拠のテストを添える（人が読んで、画面から逃げていないかを見られる）
  const tested = new Map(testedOf(decided).map((t) => [t.change, t]));
  const testedMark = ({ tests, why }) => `（テストで確かめる: ${tests.map((f) => `\`${f}\``).join('・')}${why ? `。画面で起こせない理由: ${why}` : ''}）`;
  const mark = (c) => (offScreen.has(c) ? '（画面に出ない）' : tested.has(c) ? testedMark(tested.get(c)) : '');
  if (changes.length) lines.push('', '### この PR で変わること', '', ...changes.map((c) => `- ${c}${mark(c)}`));
  if (errors) lines.push('', `**レビューが終わっていません。** 見られなかった担当・役が ${errors} 件あります（答えられる AI がありませんでした）。AI が答えないことはリスクとして数えず、マージもしません。AI が使えるようになってから回し直してください。`);
  else if (decided.mustFix?.length && !handedOver(state)) {
    // 確かめだけの回でも、前回から残っている必ず直すものがあればマージされないので、直して回し直すよう案内する
    lines.push('', recheck
      ? `**必ず直すものが ${decided.mustFix.length} 件残っています。直して、もう一度レビューを回してください。** この回は確かめだけなので、新しい必須修正は増えません。`
      : `**必ず直すものを直して、もう一度レビューを回してください。** AI が直ったかを確かめます。新しい必須修正を出せるのはあと ${fixRoundsLeft(state)} 回です（0 なら次は確かめだけ）。`);
  } else if (level === 3 && head) {
    // ボタンでのマージは版を確かめないので、見た版と見比べてもらう。gitleaks もこの版までしか通っていない
    lines.push('', ownerLine(head, { platform, statusName }));
  }
  if (unbackedRisk3({ level, external: Boolean(hold), decided, results, state })) lines.push('', '**担当は全員「変わらない」と答え、高い指摘も必ず直すものもありません。** 承認の前に、最終の理由が具体的な壊れ方を挙げているか確かめてください。「戻せない」「人の判断が必要」だけでは 3 の理由になりません。');
  if (recheck) lines.push('', '**この回は確かめだけです。** 前回の必須修正を確認します。新しい重大な指摘は承認待ち、それ以外は後で直すものに残します。');
  if (handedOver(state)) {
    const left = state.mustFix?.length ?? 0;
    lines.push('', `**直すものを挙げられないリスク 3 が ${MAX_RISK3_ROUNDS} 回になり、AI のレビューは終わりです。ここからは承認する人が見ます。** 直しを積んでも AI はもう見ません（回し直すと、増えた差分と返事をこのコメントに足します）。承認する人が確かめて OK なら、そのままマージできます${left ? `（下の必ず直すもの ${left} 件が残っていても）` : ''}。AI にもう一度見せたいときは、承認する人がこのコメントを消して回し直します。`);
  }
  if (hold) lines.push('', `${hold}、AI の判断に関わらずリスク 3 です。`);
  // PR 自体の差分が前回から変わらない（main の取り込みだけ）のに評価が変わった回は、前回の見落としの訂正として明記する（値は止めない）
  if (carried?.onlyBase && Number.isInteger(carried.level) && carried.level !== level && !errors) {
    lines.push('', `**PR 自体の差分は前回の版から変わっていません（main の取り込みだけ）が、リスクが前回の ${carried.level} から ${level} に変わりました。** 前回の判断の見落としを直したものです。理由は下の最終の判断にあります。`);
  }
  lines.push(...aiLines({ author, answered: engines, attempts }));
  lines.push('', `### 最初の判断: ${assessment.level}`, '', assessment.why, '');
  if (assessment.useCases.length) {
    lines.push('| ユースケース | リスク | 理由 |', '| --- | --- | --- |');
    for (const u of assessment.useCases) lines.push(`| ${cell(u.useCase)} | ${u.level} | ${briefCell(u.brief || u.why)} |`);
    lines.push('', '<details><summary>ユースケースごとの理由</summary>', '', ...assessment.useCases.map((u) => `- ${u.useCase}: ${u.why}`), '', '</details>');
  }
  if (results.length) {
    lines.push('', '### 担当の提案', '', '| 担当 | AI | リスクの提案 | ユースケース | ひとこと |', '| --- | --- | --- | --- | --- |');
    for (const r of results) {
      if (r.error) lines.push(`| ${r.reviewer} | ${r.engine} | — | — | 見られなかった: ${briefCell(r.error)} |`);
      else lines.push(`| ${r.reviewer} | ${r.engine} | ${opinionOf(assessment.level, r.output.riskOpinion)} | ${EFFECT[r.output.effect]} | ${briefCell(r.output.brief || r.output.riskOpinion.why)} |`);
    }
    if (skipped.length) lines.push('', `呼ばなかった担当（触れないユースケース）: ${skipped.join('・')}`);
    const quiet = results.filter(silent).map((r) => r.reviewer);
    if (quiet.length) lines.push('', `意見なし（受け持ちに触れない。決める役は数えない）: ${[...new Set(quiet)].join('・')}`);
  }
  if (decided !== assessment) {
    lines.push('', `### 最終の判断: ${decided.level}`, '', decided.why);
    if (decided.answers.length) lines.push('', '**提案への答え**', '', ...decided.answers.map((a) => `- ${a.reviewer}: ${a.answer}`));
  }
  if (decided.previous?.length) {
    const STATUS = { fixed: '直った', declined: '直さない（受け入れ。承認する人が確かめる）', open: 'まだ' };
    lines.push('', '**前回の必ず直すもの**', '', ...decided.previous.map((p) => `- ${STATUS[p.status]}: ${p.item} — ${p.why}`));
  }
  if (decided.mustFix?.length) lines.push('', '**マージの前に必ず直すもの**', '', ...decided.mustFix.map((m) => `- ${m}`));
  if (decided.followUps?.length) lines.push('', '**後で直すもの**（2 回目以降に新しく出た、リスク 3 のユースケースを今まさに壊すほどではないもの。マージは止めない）', '', ...decided.followUps.map((m) => `- ${m}`));
  if (state?.pendingOwner?.length) lines.push('', '**承認待ち（直さないとした件・確かめだけの回の重大な指摘。承認する人がマージするまで 3）**', '', ...state.pendingOwner.map((m) => `- ${m}`));
  for (const r of results) {
    if (r.error) {
      lines.push('', `<details><summary>${r.reviewer}（${r.engine}）が見られなかった理由</summary>`, '', r.error, '', '</details>');
      continue;
    }
    lines.push('', `<details><summary>${r.reviewer}（${r.engine}）の理由・指摘 ${r.output.findings.length} 件・本文に無い変化 ${r.output.unstatedChanges.length} 件</summary>`, '');
    lines.push(`- リスクの提案の理由: ${r.output.riskOpinion.why}`, `- ユースケースから見て: ${r.output.summary}`);
    for (const c of r.output.unstatedChanges) lines.push(`- 本文に無い変化: ${c}`);
    for (const f of r.output.findings) lines.push(`- **${SEVERITY[f.severity]}** ${f.file ? `\`${f.file}${f.line ? `:${f.line}` : ''}\` ` : ''}${f.summary} — ${f.why}`);
    lines.push('', '</details>');
  }
  return lines.join('\n');
}

export const REVIEW_STATUS = 'echo/review';

/** 見た版（とその版で gitleaks を通したこと）を、その SHA の commit status に残す。コミットが足されると新しい版には付かない */
export function reviewStatus(level) {
  return { state: 'success', context: REVIEW_STATUS, description: `リスク ${level} として見た版（gitleaks 済み）` };
}

export const ASK_SCHEMA = strict({
  answer: { type: 'string' },
  concerns: {
    type: 'array',
    items: strict({ severity: { type: 'string', enum: ['high', 'medium', 'low'] }, summary: { type: 'string' }, why: { type: 'string' } }),
  },
  riskOpinion: strict({ level: LEVEL, why: { type: 'string' } }),
});
