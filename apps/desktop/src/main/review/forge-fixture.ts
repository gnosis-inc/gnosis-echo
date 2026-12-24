/**
 * 試験用の偽の GitHub（--forge-fixture=<ファイル> #1491）の書き込み（#1489）。開発起動だけで使う。
 * 「タスク」の画面の書き込み（作る・担当・ラベル・閉じる）を、ファイルから読んだ応答（routes）に覚えさせる。
 * GitHub の形だけ。PR の担当・ラベル・閉じるも issues/<番号> で受ける。PR の下書きの付け外し（GraphQL）は受けない
 */
export type ForgeData = { repository: string; routes: Record<string, unknown> };
type Row = { number: number; title: string; body?: string; state: string; updated_at: string; user?: unknown; assignees: Array<{ login: string }>; labels: Array<{ name: string }> };

const notFound = () => Object.assign(new Error('HTTP 404'), { status: 404 });

/** 書き込みを routes に反映し、GitHub と同じ形の応答を返す。同じ題で作ると前のものを消す（テストを何度回しても 1 枚） */
export function forgeWrite(data: ForgeData, route: string, method: string, body: unknown): unknown {
  const repo = /^https:\/\/github\.com\/(.+)$/.exec(data.repository)?.[1];
  if (!repo) throw notFound();
  const listKey = Object.keys(data.routes).find((k) => k.startsWith(`repos/${repo}/issues?`));
  const list = (listKey ? data.routes[listKey] : null) as Row[] | null;
  if (!listKey || !Array.isArray(list)) throw notFound();
  const input = (body ?? {}) as { title?: unknown; body?: unknown; assignees?: unknown; labels?: unknown; state?: unknown };
  const now = new Date().toISOString();
  if (method === 'POST' && route === `repos/${repo}/issues`) {
    if (typeof input.title !== 'string' || !input.title) throw Object.assign(new Error('HTTP 422'), { status: 422 });
    const numbers = Object.values(data.routes).flatMap((v) => (Array.isArray(v) ? v : [v])).map((r) => (r as { number?: unknown })?.number).filter((n): n is number => typeof n === 'number');
    const made: Row = { number: Math.max(0, ...numbers) + 1, title: input.title, body: typeof input.body === 'string' ? input.body : '', state: 'open', updated_at: now, user: { login: 'carol' }, assignees: [], labels: [] };
    data.routes[listKey] = [made, ...list.filter((r) => r.title !== made.title)];
    data.routes[`repos/${repo}/issues/${made.number}`] = made;
    return made;
  }
  // PR も GitHub と同じく issues/<番号> で担当・ラベル・閉じるを受ける（PR は pulls の一覧にある）
  const pullsKey = Object.keys(data.routes).find((k) => k.startsWith(`repos/${repo}/pulls?`));
  const pulls = (pullsKey && Array.isArray(data.routes[pullsKey]) ? data.routes[pullsKey] : []) as Row[];
  const one = new RegExp(`^repos/${repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/issues/(\\d+)$`).exec(route);
  const number = one ? Number(one[1]) : NaN;
  const pull = pulls.find((r) => r.number === number);
  const row = one && (pull ?? data.routes[route] as Row | undefined ?? list.find((r) => r.number === number));
  if (method !== 'PATCH' || !row) throw notFound();
  if (Array.isArray(input.assignees)) row.assignees = input.assignees.map((login) => ({ login: String(login) }));
  if (Array.isArray(input.labels)) row.labels = input.labels.map((name) => ({ name: String(name) }));
  if (input.state === 'closed') row.state = 'closed';
  row.updated_at = now;
  if (pull && pullsKey) data.routes[pullsKey] = [row, ...pulls.filter((r) => r.number !== number)].filter((r) => r.state === 'open');
  else {
    data.routes[listKey] = [row, ...list.filter((r) => r.number !== number)].filter((r) => r.state === 'open');
    data.routes[route] = row;
  }
  return row;
}
