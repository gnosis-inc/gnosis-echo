// クラッシュの要約の受け口（POST /crash）。core の許可リストに合うものだけを gnosis-echo の Issue にする。
// 同じ指紋の Issue があれば作らず、その日の初めての 1 件だけコメントを足す（閉じた Issue なら再発として）。
// 開発版（0.0.x）からは受けない（ECHO_TELEMETRY_URL を本番に向けた開発起動で Issue を立てない）。
// GitHub の口（index.mjs）から切り離してあるので、そのまま試験できる。IP アドレスは数えるだけで残さない。
import { crashFingerprint, crashReportSchema } from '@gnosis-echo/core/dist/crash-report.js';

export const CRASH_MAX_BODY = 16384;
const MAX_REPORTS = 5;
/** 同じ IP から 1 時間に受ける回数 */
const PER_IP_PER_HOUR = 20;
/** 全体で 1 時間に作る Issue・足すコメントの数（大量に送られても Issue で埋まらない） */
const ISSUES_PER_HOUR = 10;
const COMMENTS_PER_HOUR = 30;
/** 検索も含む、全 IP 合計の GitHub 呼び出しの試行数。失敗しても枠を戻さない。 */
const GITHUB_PER_MINUTE = 10;
const GITHUB_PER_HOUR = 100;
class GithubLimitError extends Error {}

export const CRASH_LABEL = 'crash';
const marker = (fp) => `<!-- echo:crash ${fp} -->`;

function title(r) {
  const what = r.errorName ?? r.reason ?? 'unknown';
  const where = (r.frames ?? []).find((f) => f.startsWith('out/'));
  return `クラッシュ: ${r.kind} ${what}${where ? ` (${where})` : ''}`.slice(0, 200);
}

function seenLine(r) {
  const c = r.common;
  return `- ${c.appVersion} / ${c.platform} ${c.arch}${r.exitCode !== undefined ? ` / 終了コード ${r.exitCode}` : ''}`;
}

/** Issue の本文。送られた項目だけで作る（ランダムな ID も載せない） */
export function issueBody(r, fp) {
  const rows = [
    ['種類', r.kind],
    ['エラー', r.errorName],
    ['終わり方', r.reason],
  ].filter(([, v]) => v !== undefined);
  return [
    'echo のアプリから自動で届いたクラッシュの要約です（「クラッシュの要約を送る」を on にした人の分。送り元は確かめていません）。エラーの文・URL・画面は含みません。',
    '',
    ...rows.map(([k, v]) => `- ${k}: \`${v}\``),
    '',
    ...(r.frames?.length ? ['```', ...r.frames, '```', ''] : []),
    '起きた版:',
    seenLine(r),
    '',
    marker(fp),
  ].join('\n');
}

/**
 * github は { find(marker) → { number, open } か null, create({ title, body, labels }) → 番号, comment(番号, body) }。
 * どれも失敗したら投げる。返すのは HTTP の状態
 */
export function createCrashIntake({ github, now = () => Date.now() }) {
  let hour = -1;
  let issues = 0;
  let comments = 0;
  let perIp = new Map();
  let githubMinute = -1;
  let githubHour = -1;
  let minuteCalls = 0;
  let hourCalls = 0;
  async function githubCall(work, kind) {
    // キューで待った後、実際に呼ぶ瞬間に数える。同時受信でも await の前に枠を確保する。
    const time = now();
    const m = Math.floor(time / 60_000);
    const h = Math.floor(time / 3_600_000);
    if (m !== githubMinute) {
      githubMinute = m;
      minuteCalls = 0;
    }
    if (h !== githubHour) {
      githubHour = h;
      hourCalls = 0;
      issues = 0;
      comments = 0;
    }
    if (minuteCalls >= GITHUB_PER_MINUTE || hourCalls >= GITHUB_PER_HOUR ||
        (kind === 'create' && issues >= ISSUES_PER_HOUR) || (kind === 'comment' && comments >= COMMENTS_PER_HOUR)) throw new GithubLimitError();
    minuteCalls++;
    hourCalls++;
    if (kind === 'create') issues++;
    if (kind === 'comment') comments++;
    return work();
  }
  /** 指紋 → { number, open }（検索の反映を待たずに同じ不具合を 1 つにまとめる） */
  const known = new Map();
  /** その日にコメントした指紋 */
  let day = -1;
  let commented = new Set();

  async function handleOne(r, fp) {
    const d = Math.floor(now() / 86_400_000);
    if (d !== day) {
      day = d;
      commented = new Set();
    }
    if (commented.has(fp)) return;
    // 開閉は毎回 GitHub に聞く（人が閉じたかもしれない）。作ったばかりで検索に出ないものは覚えている番号で
    const found = (await githubCall(() => github.find(marker(fp)))) ?? known.get(fp) ?? null;
    if (found) {
      known.set(fp, found);
      // 閉じたものは開き直さない（直す前の版を使い続けている人の分でも開いてしまうので）。版を見て人が決める
      await githubCall(() => github.comment(found.number, `${found.open ? 'また起きました' : '閉じた後にまた起きました'}:\n${seenLine(r)}`), 'comment');
      // 書けてから覚える（失敗したら送り直しでもう一度書く）
      commented.add(fp);
      return;
    }
    const number = await githubCall(() => github.create({ title: title(r), body: issueBody(r, fp), labels: [CRASH_LABEL] }), 'create');
    known.set(fp, { number, open: true });
    commented.add(fp);
  }

  /** 同じ指紋は 1 つずつ（同時に届いても、検索から作るまでの間に 2 つ作らない） */
  const queues = new Map();
  function handle(r) {
    const fp = crashFingerprint(r);
    const run = (queues.get(fp) ?? Promise.resolve()).catch(() => {}).then(() => handleOne(r, fp));
    queues.set(fp, run);
    void run.finally(() => queues.get(fp) === run && queues.delete(fp)).catch(() => {});
    return run;
  }

  return async ({ method, ip, body }) => {
    if (method !== 'POST') return 405;
    const h = Math.floor(now() / 3_600_000);
    if (h !== hour) {
      hour = h;
      perIp = new Map();
    }
    const count = (perIp.get(ip) ?? 0) + 1;
    perIp.set(ip, count);
    if (count > PER_IP_PER_HOUR) return 429;
    if (body === null) return 413;
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      return 400;
    }
    if (!Array.isArray(parsed?.reports) || parsed.reports.length > MAX_REPORTS) return 400;
    const reports = parsed.reports
      .map((x) => crashReportSchema.safeParse(x))
      .filter((p) => p.success && !p.data.common.appVersion.startsWith('0.0.'))
      .map((p) => p.data);
    try {
      for (const r of reports) await handle(r);
    } catch (e) {
      if (e instanceof GithubLimitError) return 429;
      console.error('crash', e instanceof Error ? e.message : String(e));
      // アプリは手元に残して次の起動で送り直す
      return 503;
    }
    return 204;
  };
}
