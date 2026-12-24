// 受け手の枠の残りを測る（docs/code-review/quota.md の方式）。本人がログイン済みの公式 CLI から、許した値だけを取り出す。
// 生の出力・アカウント・メール・残高・会話は持ち出さない。測れない・古い・形が違うものは unmeasurable（0% 使用にしない）。
import { spawn } from 'node:child_process';

const READ_TIMEOUT_MS = 30_000;
const UNMEASURABLE = Object.freeze({ state: 'unmeasurable' });

/** ミリ秒の時刻を protocol の形（秒未満 3 桁の UTC）にする */
const iso = (ms) => new Date(Math.floor(ms)).toISOString();

/** 1 つの窓。値が揃わない・リセット時刻を過ぎた・範囲外なら測れない */
export function windowOf({ usedPercent, windowDurationMins, resetsAtMs }, now = Date.now()) {
  if (![usedPercent, windowDurationMins, resetsAtMs].every((n) => Number.isFinite(n))) return UNMEASURABLE;
  if (usedPercent < 0 || usedPercent > 100 || windowDurationMins < 1 || resetsAtMs <= now) return UNMEASURABLE;
  return { state: 'measured', usedPercent, windowDurationMins: Math.round(windowDurationMins), resetsAt: iso(resetsAtMs) };
}

/**
 * Codex の account/rateLimits/read の結果から、短い窓と長い窓を選ぶ。primary=5 時間・secondary=週と決めつけず、期間で見分ける。
 * 枠を足し合わせない。limitId があれば codex の枠を選ぶ
 */
export function codexWindows(result, now = Date.now()) {
  const byId = result?.rateLimitsByLimitId;
  const limits = (byId && (byId.codex ?? Object.values(byId)[0])) ?? result?.rateLimits;
  const list = [limits?.primary, limits?.secondary]
    .filter((w) => w && typeof w === 'object')
    .map((w) => ({ usedPercent: w.usedPercent, windowDurationMins: w.windowDurationMins, resetsAtMs: Number(w.resetsAt) * 1000 }))
    .filter((w) => Number.isFinite(w.windowDurationMins))
    .sort((a, b) => a.windowDurationMins - b.windowDurationMins);
  if (!list.length) return { short: UNMEASURABLE, long: UNMEASURABLE };
  const long = windowOf(list.at(-1), now);
  // 窓が 1 つしかなければ、短い窓は測れない（長い窓を短い窓に流用しない）
  const short = list.length > 1 ? windowOf(list[0], now) : UNMEASURABLE;
  return { short, long };
}

/**
 * Claude の /usage の usage_report.rate_limits.limits から選ぶ。kind で見分け、表示のラベルは見ない。
 * 長い窓は週の窓のうち一番使っているもの（関係する窓が複数あれば、最も余裕の少ない窓を取る）。percent は 0–100
 */
export function claudeWindows(report, now = Date.now()) {
  const limits = Array.isArray(report?.rate_limits?.limits) ? report.rate_limits.limits : [];
  const pick = (l, mins) => ({ usedPercent: l.percent, windowDurationMins: mins, resetsAtMs: Date.parse(l.resets_at) });
  const session = limits.find((l) => l?.kind === 'session');
  const weekly = limits.filter((l) => l?.group === 'weekly' || /^weekly/.test(l?.kind ?? '')).filter((l) => Number.isFinite(l.percent));
  const worst = weekly.sort((a, b) => b.percent - a.percent)[0];
  return {
    short: session ? windowOf(pick(session, 300), now) : UNMEASURABLE,
    long: worst ? windowOf(pick(worst, 10080), now) : UNMEASURABLE,
  };
}

/**
 * codex app-server と 1 行ずつ JSON で話す: initialize の応答を待って initialized を通知し、読み取りを 1 つ送って応答を待つ。
 * 通知（id の無い行）は使わない。時間切れ・異常終了は失敗。終わったら子プロセスを止める
 */
export function readCodexLimits({ timeoutMs = READ_TIMEOUT_MS, spawnFn = spawn } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnFn('codex', ['app-server', '--listen', 'stdio://'], { stdio: ['pipe', 'pipe', 'ignore'] });
    let buf = '';
    let settled = false;
    const done = (fn, v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill('SIGTERM'); } catch {}
      fn(v);
    };
    const send = (msg) => child.stdin.write(`${JSON.stringify(msg)}\n`);
    const timer = setTimeout(() => done(reject, new Error('timeout')), timeoutMs);
    child.on('error', (e) => done(reject, e));
    child.on('close', () => done(reject, new Error('closed')));
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      buf += d;
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id === 0) {
          send({ method: 'initialized' });
          send({ id: 1, method: 'account/rateLimits/read' });
        } else if (msg.id === 1) done(msg.error ? reject : resolve, msg.error ? new Error('rate limits unavailable') : msg.result);
      }
    });
    send({ id: 0, method: 'initialize', params: { clientInfo: { name: 'gnosis_echo_code_review', version: '0.1.0' } } });
  });
}

/** Codex の枠（本人の ChatGPT ログインの codex app-server）。読めなければ両方 unmeasurable */
export async function measureCodex({ now = Date.now, ...opts } = {}) {
  try {
    return codexWindows(await readCodexLimits(opts), now());
  } catch {
    return { short: UNMEASURABLE, long: UNMEASURABLE };
  }
}

/** Claude の枠（-p に /usage。モデルは呼ばれない）。usage_report が付かない・拒否は unmeasurable */
export async function measureClaude({ now = Date.now, spawnFn = spawn, timeoutMs = 60_000 } = {}) {
  const out = await new Promise((resolve) => {
    const child = spawnFn('claude', ['-p', '--restricted', '--safe-mode', '--strict-mcp-config', '--tools', '', '--no-session-persistence', '--verbose', '--output-format', 'stream-json', '/usage'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let text = '';
    const timer = setTimeout(() => { try { child.kill('SIGTERM'); } catch {} resolve(null); }, timeoutMs);
    child.on('error', () => { clearTimeout(timer); resolve(null); });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => { if (text.length < 4 * 1024 * 1024) text += d; });
    child.on('close', () => { clearTimeout(timer); resolve(text); });
  });
  if (!out) return { short: UNMEASURABLE, long: UNMEASURABLE };
  let report = null;
  for (const line of out.split('\n')) {
    try {
      const msg = JSON.parse(line);
      // 拒否（rate_limit_event の rejected）は最優先で測れないにする（数字の小さい別の窓で通さない）
      if (msg.type === 'rate_limit_event' && msg.rate_limit_info?.status === 'rejected') return { short: UNMEASURABLE, long: UNMEASURABLE, rejected: true };
      const r = msg.usage_report ?? msg.message?.usage_report;
      if (r) report = r;
    } catch {}
  }
  return report ? claudeWindows(report, now()) : { short: UNMEASURABLE, long: UNMEASURABLE };
}

/**
 * 心拍の ai の欄（測った時刻は値を取れた時刻）。呼び出しを拒否されている AI は載せない
 * （載せなければ、その AI が要る札はこの受け手に来ない。数字の小さい別の窓で通さない）
 */
export async function measureAll(ais, { measure = { claude: measureClaude, codex: measureCodex }, now = Date.now } = {}) {
  const out = [];
  for (const ai of ais) {
    const w = await measure[ai]({ now });
    if (w.rejected) continue;
    out.push({ ai, measuredAt: iso(now()), short: w.short, long: w.long });
  }
  return out;
}
