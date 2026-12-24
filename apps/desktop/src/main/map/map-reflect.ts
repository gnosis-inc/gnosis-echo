import { pathnameWithin, reflectMove, type HistoryEntry, type Model, type ModelScreen, type Step } from '@gnosis-echo/core';
import { t } from '../i18n.ts';

export type ReflectDeps = {
  /** いまの対象 URL（プロジェクトが無ければ null）。履歴の URL がこの中のものだけ反映する */
  baseUrl: () => string | null;
  /** 遷移図（読めた画面）。反映のたびに読む */
  model: () => Model;
  /** 変わった画面を書く（足した画面・手を足した画面） */
  write: (screens: ModelScreen[]) => void;
  log: (message: string) => void;
};

type Buffer = { path: string; title?: string; steps: Step[] };

/**
 * 操作の履歴（アプリの中のブラウザ）を遷移図へ自動で反映する。
 *
 * 履歴の 1 件ずつを受け、アカウント×端末ごとに「いまの画面でした手」を溜める。
 * 手で別の画面へ移った（step の moved）か、手に伴わない移動（nav）が来たら、core の reflectMove で
 * 画面と出る手を足し、溜めた手を空にする。計算は core、ここは溜めると書くだけ。
 */
export class HistoryReflector {
  private buffers = new Map<string, Buffer>();
  private readonly deps: ReflectDeps;

  constructor(deps: ReflectDeps) {
    this.deps = deps;
  }

  onEntry(entry: HistoryEntry): void {
    try {
      this.handle(entry);
    } catch (e) {
      this.deps.log(t('遷移図に反映できませんでした: {error}', { error: e instanceof Error ? e.message : String(e) }));
    }
  }

  private handle(entry: HistoryEntry): void {
    if (entry.kind === 'mark') return;
    const baseUrl = this.deps.baseUrl();
    if (!baseUrl) return;
    const who = `${entry.account}@${entry.device}`;
    const here = pathnameWithin(entry.url, baseUrl);
    if (!here) {
      // 対象の外（別サイト・chrome-error）。溜めた手は捨てる
      this.buffers.delete(who);
      return;
    }
    if (entry.kind === 'nav') {
      // 戻る・進む・再読み込みは画面を足す理由にならない（戻った先は既に見た画面）
      if (entry.how === 'open' || entry.how === 'typed' || entry.how === 'link') this.apply({ from: null, to: { path: here, title: entry.title }, steps: [], account: entry.account });
      this.buffers.set(who, { path: here, title: entry.title, steps: [] });
      return;
    }
    let buf = this.buffers.get(who);
    if (!buf || buf.path !== here) {
      buf = { path: here, title: entry.title, steps: [] };
      this.buffers.set(who, buf);
    }
    buf.steps.push(entry.step);
    if (!entry.moved) return;
    const to = pathnameWithin(entry.moved.url, baseUrl);
    if (!to) {
      this.buffers.delete(who);
      return;
    }
    this.apply({ from: { path: buf.path, title: buf.title }, to: { path: to, title: entry.moved.title }, steps: buf.steps, account: entry.account });
    this.buffers.set(who, { path: to, title: entry.moved.title, steps: [] });
  }

  private apply(move: Parameters<typeof reflectMove>[1]): void {
    const r = reflectMove(this.deps.model(), move);
    if (r.write.length === 0) return;
    this.deps.write(r.write);
    const what = [
      ...r.addedScreens.map((s) => t('画面「{title}」', { title: s.title })),
      ...(r.addedHand ? [t('手「{title}」（{screen} から）', { title: r.addedHand.hand.title, screen: r.addedHand.screen.title })] : []),
    ];
    if (what.length > 0) this.deps.log(t('遷移図に足しました: {what}', { what: what.join(t('・')) }));
  }
}
