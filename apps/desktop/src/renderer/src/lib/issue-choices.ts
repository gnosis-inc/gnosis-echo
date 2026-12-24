/** Issue に付ける担当者・ラベルなどの、候補の並びと選び方（画面は IssueFieldsForm） */
import type { IssueFields, IssueOptions } from '@gnosis-echo/core';

export const ISSUE_FIELDS = ['assignees', 'labels', 'milestone', 'type'] as const;
export type IssueFieldKey = (typeof ISSUE_FIELDS)[number];
/** name は人に見せる名前（本名）。hot はすぐ選べる所に出すもの（自分・最近よく付いているもの） */
export type IssueChoice = { value: string; name?: string; color?: string; avatar?: string; me?: boolean; hot?: boolean };

/** 開かずに並べる数。これ以下なら全部並べる */
export const QUICK = 5;

/** 候補を、選びそうな順（自分 → 最近よく付いているもの → 残り）に並べる */
export function issueChoices(o: IssueOptions, key: IssueFieldKey): IssueChoice[] {
  if (key === 'milestone') return o.milestones.map((x) => ({ value: x.title }));
  if (key === 'type') return o.types.map((x) => ({ value: x }));
  const order = [...(key === 'assignees' && o.me ? [o.me] : []), ...((key === 'assignees' ? o.recent?.assignees : o.recent?.labels) ?? [])];
  const rank = new Map([...new Set(order)].map((x, i) => [x, i]));
  const all: IssueChoice[] =
    key === 'assignees'
      ? o.assignees.map((x) => ({
          value: x.login,
          ...(x.name && x.name !== x.login ? { name: x.name } : {}),
          ...(x.avatar ? { avatar: x.avatar } : {}),
          ...(x.login === o.me ? { me: true } : {}),
        }))
      : o.labels.map((x) => ({ value: x.name, ...(x.color && /^#[0-9a-f]{6}$/i.test(x.color) ? { color: x.color } : {}) }));
  return all
    .map((c) => (rank.has(c.value) ? { ...c, hot: true } : c))
    .sort((a, b) => (rank.get(a.value) ?? Infinity) - (rank.get(b.value) ?? Infinity) || 0);
}

/** 開かずに並べるもの。少なければ全部、多ければ選びそうなものと、もう選んだもの */
export function quickChoices(all: IssueChoice[], picked: string[], key: IssueFieldKey): IssueChoice[] {
  if (all.length <= QUICK) return all;
  const hot = all.filter((c) => c.hot).slice(0, QUICK);
  // 誰の候補も分からない人を並べても選ぶ手がかりにならないので、担当者は足りなくても埋めない
  const front = key === 'assignees' || hot.length >= 3 ? hot : all.slice(0, QUICK);
  return [...front, ...all.filter((c) => picked.includes(c.value) && !front.includes(c))];
}

/** 塗った札の上の文字の色（明るい色には黒、暗い色には白） */
export function textOn(color: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  return (r! * 299 + g! * 587 + b! * 114) / 1000 > 150 ? '#1b1f24' : '#ffffff';
}

export function pickedOf(f: IssueFields, key: IssueFieldKey): string[] {
  const v = f[key];
  return Array.isArray(v) ? v : v ? [v] : [];
}

/** 付け外し。マイルストーンと種類は 1 つだけなので、別のものを選ぶと入れ替わる */
export function togglePick(f: IssueFields, key: IssueFieldKey, value: string): IssueFields {
  const now = pickedOf(f, key);
  const on = now.includes(value);
  if (key === 'milestone' || key === 'type') return { ...f, [key]: on ? undefined : value };
  return { ...f, [key]: on ? now.filter((x) => x !== value) : [...now, value] };
}

/** 書きかけに残っている選択のうち、今の出す先にあるものだけ（テスト先を替えると候補も替わる） */
export function keepKnown(f: IssueFields, o: IssueOptions): IssueFields {
  const out: IssueFields = {};
  for (const key of ISSUE_FIELDS) {
    const known = new Set(issueChoices(o, key).map((c) => c.value));
    const kept = pickedOf(f, key).filter((x) => known.has(x));
    if (kept.length === 0) continue;
    if (key === 'milestone' || key === 'type') out[key] = kept[0];
    else out[key] = kept;
  }
  return out;
}
