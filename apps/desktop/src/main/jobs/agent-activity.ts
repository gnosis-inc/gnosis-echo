import type { AgentPart } from '@gnosis-echo/ai';
import { ACTIVITY_MAX, type Job, type JobActivity } from './job-types.ts';
import { t } from '../i18n.ts';

/**
 * 動いている間の様子を、利用者が読める短い文にする（仕事の行に「いま何をしているか」を出す用）。
 * 詳しい中身（入力・返ったもの・写し）は記録（トレース）にあり、ここは見通しのための 1 行だけ。
 * electron に依存しない。
 */

const s = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

function steps(v: unknown): string {
  if (!Array.isArray(v) || v.length === 0) return '';
  return v
    .map((x) => s((x as Record<string, unknown> | null)?.describe) || s((x as Record<string, unknown> | null)?.action) || '?')
    .join(' → ');
}

/** 道具の呼び出しを 1 行にする（「操作: 「保存」を押す → 一覧に出ている」など） */
export function describeCall(name: string, input: Record<string, unknown>): string {
  switch (name) {
    case 'look':
      return t('画面を見る');
    case 'read':
      return input.ref ? t('画面の一部（{ref}）の中身を読む', { ref: s(input.ref) }) : t('画面の中身を文字で読む');
    case 'find':
      return t('画面から「{query}」を探す', { query: s(input.query) });
    case 'zoom':
      return t('画面の一部を拡大して見る');
    case 'act':
      return t('操作: {steps}', { steps: steps(input.steps) || t('（手なし）') });
    case 'draft':
      return t('下書きを見直す');
    case 'drop_steps':
      return t('下書きの {from} 手目から後ろを捨てる', { from: String(input.from ?? '?') });
    case 'restart':
      return t('ブラウザを開き直して、下書きを最初から再生する');
    case 'add_cleanup':
      return t('後始末を積む: {steps}', { steps: steps(input.steps) || t('（手なし）') });
    case 'map_find':
      return t('地図で「{query}」を探す', { query: s(input.query) });
    case 'map_screen':
      return t('地図の画面 {id} を調べる', { id: s(input.id) });
    case 'go_screen':
      return t('地図の行き方どおりに画面 {id} へ行く', { id: s(input.id) });
    case 'map_explore':
      return t('地図作りの子に探検させる（数分かかります）');
    case 'note_read':
      return t('note「{id}」を読む', { id: s(input.id) });
    case 'note_write':
      return t('気づきを note に残す: {title}', { title: s(input.title) });
    case 'insight_write':
      return input.on ? t('気づきを遷移図の {on} に付ける: {title}', { on: s(input.on), title: s(input.title) }) : t('気づきを遷移図に付ける: {title}', { title: s(input.title) });
    case 'state_reset':
      return t('戻し方を残す: {state}', { state: s(input.state) });
    case 'hand_changes':
      return t('手が変える状態を記録する: {changes}', { changes: Array.isArray(input.changes) ? input.changes.join(t('・')) : '' });
    case 'ask_human':
      return t('相談する: {title}', { title: s(input.title) || s(input.question) });
    case 'finish':
      return t('新しいブラウザで最初から通して確かめる');
    case 'give_up':
      return t('作れないので保留にする: {reason}', { reason: s(input.reason) });
    case 'switch_account':
      return t('{account} に切り替える', { account: s(input.account) });
    case 'use_op':
      return t('保存済みの操作 {id} を使う', { id: s(input.id) });
    case 'make_file':
      return t('ファイルを作る: files/{path}', { path: s(input.path) });
    case 'make_value':
      return t('作ったものの名前を値にする: {name} = {text}', { name: s(input.name), text: s(input.text) });
    case 'check':
      return t('確認: {title}（{confirms}）', { title: s(input.title), confirms: s(input.confirms) });
    case 'drop_segments':
      return t('区切りの {from} 番目から後ろを捨てる', { from: String(input.from ?? '?') });
    case 'ref_list':
      return t('参照（ソース・設計書）の一覧を見る');
    case 'ref_search':
      return t('参照から「{query}」を探す', { query: s(input.query) });
    case 'ref_show':
      return t('参照を読む: {id}', { id: `${s(input.id)}${input.path ? `/${s(input.path)}` : ''}` });
    default:
      return name;
  }
}

/** 結果を見せる道具（画面を見るだけの道具は結果を出さない。中身が長いだけで見通しにならないので） */
const SHOW_RESULT = new Set(['check', 'switch_account', 'use_op', 'drop_segments', 'act', 'restart', 'go_screen', 'drop_steps', 'add_cleanup', 'map_explore', 'finish', 'ask_human', 'note_write', 'insight_write']);

/** 道具の結果の 1 行目（❌ なら失敗）。見せないときは result なし */
export function resultLine(name: string, parts: AgentPart[]): { result?: string; ok: boolean } {
  const first = parts.find((p) => p.type === 'text');
  const line = first && first.type === 'text' ? first.text.split('\n').find((l) => l.trim()) ?? '' : '';
  const ok = !line.startsWith('❌');
  if (!ok || SHOW_RESULT.has(name)) return { result: line.slice(0, 200), ok };
  return { ok };
}

/** 動きを足す（古いものから捨てる） */
export function pushActivity(job: Job, a: Omit<JobActivity, 'at'>): void {
  const list = (job.activity ??= []);
  list.push({ at: new Date().toISOString(), ...a });
  if (list.length > ACTIVITY_MAX) list.splice(0, list.length - ACTIVITY_MAX);
}
