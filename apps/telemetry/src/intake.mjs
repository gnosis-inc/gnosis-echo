// 利用状況の受け口の本体。Google の口（index.mjs）から切り離してあるので、そのまま試験できる。
// 検査は core の許可リスト（アプリが送る前に通すものと同じ）。合わないイベントは丸ごと捨てる。IP アドレスは数えるだけで残さない。
import { validateEvent } from '@gnosis-echo/core/dist/telemetry.js';

export const MAX_BODY = 32768;
const MAX_EVENTS = 50;
/** 同じ IP から 1 分に受ける回数（1 台は普段 1 分に 1 回） */
const PER_IP_PER_MINUTE = 60;
/** 全体で 1 分に保存する行数。多くの IP から送られても、保存の費用に上限を付ける */
const ROWS_PER_MINUTE = 3000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 許可リストに合うイベントだけを BigQuery の行にする */
export function toRow(e, receivedAt) {
  if (!e || typeof e !== 'object' || typeof e.name !== 'string') return null;
  if (typeof e.id !== 'string' || !UUID.test(e.id)) return null;
  const at = typeof e.at === 'string' && e.at.length <= 40 ? new Date(e.at) : null;
  if (!at || Number.isNaN(at.getTime())) return null;
  const v = validateEvent(e.name, e.props, e.common);
  if (!v.ok) return null;
  const c = v.event.common;
  return {
    event_id: e.id,
    name: v.event.name,
    props: JSON.stringify(v.event.props),
    app_version: c.appVersion,
    platform: c.platform,
    arch: c.arch,
    surface: c.surface,
    install_id: c.installId,
    occurred_at: at.toISOString(),
    received_at: receivedAt,
  };
}

/** save(rows) は保存できなければ投げる。返すのは HTTP の状態 */
export function createIntake({ save, now = () => Date.now() }) {
  let minute = -1;
  let rowsThisMinute = 0;
  let perIp = new Map();
  return async ({ method, ip, body }) => {
    if (method !== 'POST') return 405;
    const m = Math.floor(now() / 60_000);
    if (m !== minute) {
      minute = m;
      rowsThisMinute = 0;
      perIp = new Map();
    }
    const count = (perIp.get(ip) ?? 0) + 1;
    perIp.set(ip, count);
    if (count > PER_IP_PER_MINUTE) return 429;
    // 上限を超えた本文は入口（index.mjs）が null で渡す
    if (body === null) return 413;
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      return 400;
    }
    if (!Array.isArray(parsed?.events) || parsed.events.length > MAX_EVENTS) return 400;
    const receivedAt = new Date(now()).toISOString();
    const rows = parsed.events.map((e) => toRow(e, receivedAt)).filter(Boolean);
    if (rows.length === 0) return 204;
    if (rowsThisMinute + rows.length > ROWS_PER_MINUTE) return 429;
    rowsThisMinute += rows.length;
    try {
      await save(rows);
    } catch (e) {
      console.error('telemetry', e instanceof Error ? e.message : String(e));
      // アプリは手元に残して次の機会に送り直す
      return 503;
    }
    return 204;
  };
}
