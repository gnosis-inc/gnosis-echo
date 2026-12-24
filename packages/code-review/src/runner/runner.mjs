// 受け手（gnosis-echo code-review runner）。持ち主の Mac で常駐し、1 分ごとに心拍（枠の残り）を送り、
// 選ばれた札を手元で回して、結果の要約（リスク・件数・使用量）だけを返す（packages/protocol/code-review.md）。
// 中継所へはコード・差分・プロンプト・答え・forge や AI のトークンを送らない。forge と AI は持ち主のログインを使う。
const CODE_REVIEW_HEARTBEAT_MS = 60_000; // packages/protocol の CODE_REVIEW_HEARTBEAT_MS と同じ（テストで突き合わせる）
import { measureAll } from './quota.mjs';

const RENEW_MS = 5 * 60_000; // 貸し出し（20 分）を回している間に延ばす間隔

/** 中継所の口。token() は持ち主の echo のログイン（取り出し方は呼ぶ側が決める） */
export function serverClient({ base, workspace, token, fetchFn = fetch }) {
  const root = `${base.replace(/\/+$/, '')}/v1/workspaces/${encodeURIComponent(workspace)}/code-review`;
  const origin = new URL(base).origin;
  return async function call(method, path, body) {
    const url = new URL(root + path);
    // 資格情報は承認した origin だけに送る。リダイレクト先に流用しない
    if (url.origin !== origin) throw new Error('unexpected origin');
    const res = await fetchFn(url, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
      headers: { authorization: `Bearer ${await token()}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) throw Object.assign(new Error(`server ${res.status}`), { status: res.status, code: data?.error });
    return data;
  };
}

/** 受け手の設定（持ち主が決める。レビューされる枝やの札からは読まない） */
export function heartbeatOf(settings, ai) {
  return {
    ai,
    targets: settings.targets,
    enabled: settings.enabled !== false,
    minRemainingPercent: settings.minRemainingPercent ?? 30,
    concurrency: settings.concurrency ?? 1,
    schedule: settings.schedule ?? null,
  };
}

/** 回した結果を、中継所に返す要約にする（自由記述・本文は入れない） */
export function resultOf(outcome) {
  const called = [...new Set(outcome.called ?? [])];
  return {
    risk: outcome.level,
    mustFix: outcome.mustFix?.length ?? 0,
    merged: Boolean(outcome.merged),
    called,
    notCalled: [...new Set(outcome.skipped ?? [])].filter((id) => !called.includes(id)),
    calls: (outcome.calls ?? []).filter((c) => c.ai === 'claude' || c.ai === 'codex'),
  };
}

/**
 * 受け手を 1 つ動かす。stop() を呼ぶまで、心拍 → 自分に来る札を借りる → 回す、を繰り返す。
 * review(job, { renew }) は札の MR を手元で回し、{ level, mustFix, merged, called, skipped, calls } を返す（コメント・マージの直前に renew を呼ぶ）
 */
export function startRunner({ call, hostId, settings, review, measure = measureAll, log = () => {}, now = Date.now, intervalMs = CODE_REVIEW_HEARTBEAT_MS, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  let stopped = false;
  let runner = null;
  const running = new Set();
  const ais = settings.ai ?? ['claude'];

  async function beat() {
    const ai = await measure(ais, { now });
    runner = await call('POST', `/runners/${encodeURIComponent(runner.id)}/heartbeat`, heartbeatOf(settings, ai));
    return ai.map((a) => a.ai);
  }

  async function runJob(job) {
    const p = `/jobs/${encodeURIComponent(job.id)}`;
    // 心拍で申し出ていない AI が要る札は借りない（中継所の選び方に頼らず、ここでも断る）
    if (!job.requiredAI.every((a) => ais.includes(a))) return;
    let lease;
    try {
      lease = await call('POST', `${p}/lease`, { runnerId: runner.id });
    } catch (e) {
      if (e.status === 412 || e.status === 404) return; // 自分が選ばれていない・もう無い
      throw e;
    }
    const action = { leaseId: lease.id };
    running.add(job.id);
    let timer;
    try {
      await call('POST', `${p}/start`, action);
      const renew = async () => { await call('POST', `${p}/lease/renew`, action); };
      timer = setInterval(() => renew().catch(() => {}), RENEW_MS);
      log(`札 ${job.id}: ${job.forge} ${job.project} !${job.number} を回します`);
      const outcome = await review(job, { renew });
      await call('POST', `${p}/result`, { ...action, result: resultOf(outcome) });
      log(`札 ${job.id}: リスク ${outcome.level} で終わりました`);
    } catch (e) {
      log(`札 ${job.id}: 回せませんでした（${e.code ?? e.message}）`);
      await call('POST', `${p}/lease/return`, { ...action, reason: 'failed' }).catch(() => {});
    } finally {
      clearInterval(timer);
      running.delete(job.id);
    }
  }

  const done = (async () => {
    runner = await call('POST', '/runners', { hostId });
    log(`受け手 ${runner.id} を登録しました`);
    while (!stopped) {
      try {
        const have = await beat();
        if (settings.enabled !== false && running.size < (settings.concurrency ?? 1)) {
          const { items } = await call('GET', '/jobs');
          for (const job of items) {
            if (stopped || running.size >= (settings.concurrency ?? 1)) break;
            if (job.state !== 'queued' || !job.requiredAI.every((a) => have.includes(a))) continue;
            if (!settings.targets.some((t) => t.forge === job.forge && t.host === job.host && t.project === job.project)) continue;
            runJob(job).catch((e) => log(`札 ${job.id}: ${e.message}`));
          }
        }
      } catch (e) {
        log(`中継所に届きませんでした（${e.code ?? e.message}）。次の心拍でやり直します`);
      }
      await sleep(intervalMs);
    }
  })();

  return {
    get id() { return runner?.id ?? null; },
    running: () => [...running],
    async stop() {
      stopped = true;
      // 参加 OFF の心拍で手持ちの札を released として返す（中継所の約束）
      if (runner) await call('POST', `/runners/${encodeURIComponent(runner.id)}/heartbeat`, heartbeatOf({ ...settings, enabled: false }, [])).catch(() => {});
      await done.catch(() => {});
    },
  };
}
