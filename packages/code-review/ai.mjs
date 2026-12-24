// 今の流れ（workflow.mjs・consult.mjs）が使う AI の口。中身は engine/（claude / codex の CLI を読むだけの権限で動かす）。
// 呼び出しごとの使用量（ターン・入力・出力・費用・所要時間）を CALLS に残し、終わりに usageSummary で出す（プロンプトや答えは出さない）。
import { createProviders } from './engine/index.mjs';
import { asEngine } from './engine/provider.mjs';

/** この実行で呼んだ AI の記録（protocol の CodeReviewResult.calls と同じ形） */
export const CALLS = [];

const REASONS = {
  timeout: '15 分で終わらなかった',
  'cli-unavailable': 'CLI が見つからない・起動できなかった',
  'cli-error': 'CLI がエラーで終わった',
  'output-limit': 'CLI の出力が大きすぎた',
  'invalid-schema': '答えが決めた形（JSON Schema）に合わなかった',
  'rate-limit': '利用の上限に当たった',
  auth: 'ログインが切れている・認証できなかった',
  'claude-error': 'claude がエラーを返した',
  'codex-incomplete': 'codex が最後まで答えなかった',
};

/** 失敗の理由を、コメントに載せられる文にする（CLI の出力は載せない） */
function readable(engine) {
  return async (...args) => {
    try {
      return await engine(...args);
    } catch (e) {
      // 分類（reason）は残す。どの AI に切り替えたかの記録は、この分類だけを使う（CLI の出力は載せない）
      throw Object.assign(new Error(REASONS[e.reason] ?? e.reason ?? e.message), { reason: e.reason });
    }
  };
}

const providers = createProviders();
export const ENGINES = {
  claude: readable(asEngine(providers.claude, CALLS)),
  codex: readable(asEngine(providers.codex, CALLS)),
};

/** 呼び出しの記録を AI ごとに足した 1 行ずつ（測れないものは「不明」） */
export function usageSummary(calls) {
  const by = new Map();
  for (const c of calls) by.set(c.ai, [...(by.get(c.ai) ?? []), c]);
  const sum = (list, key) => (list.every((c) => c[key] !== null) ? list.reduce((n, c) => n + c[key], 0) : null);
  const fmt = (n) => (n === null ? '不明' : n.toLocaleString('en-US'));
  return [...by].map(([ai, list]) => {
    const cost = sum(list, 'costUsd');
    return `${ai}: ${list.length} 回・${fmt(sum(list, 'turns'))} ターン・入力 ${fmt(sum(list, 'inputTokens'))}・出力 ${fmt(sum(list, 'outputTokens'))}・${Math.round(list.reduce((n, c) => n + c.durationMs, 0) / 1000)} 秒${cost === null ? '' : `・$${cost.toFixed(2)}`}`;
  });
}
