import type { BrowserState } from '../browser/browser-host.ts';
import type { ReviewTabs } from './agent.ts';
import { t } from '../i18n.ts';

/**
 * AI の確認が、始めのタブのほかに、同じログインのタブを開いて切り替える（#1797）。
 * 書きかけの画面を残したまま別のタブで開き直す、といった確認のため。
 * 触れるのは始めのタブと、この画面の確認で自分が開いたタブだけ。人のタブ・ほかの確認のタブは一覧にも出さない。
 * electron に依存しない。
 */

/** 確認が縛ったタブ。at = AI がいま見ているタブ（ふだんは tab）・extra = AI が足したタブ */
export type TabPlace = { tab: string; at: string; extra: string[] };

export type BesideDeps<P extends TabPlace> = {
  /** 始めのタブがまだ使えるかを確かめて、縛った場所を返す。使えなければ投げる（確認を止める理由） */
  first: () => P;
  /** 片付けるもの（確かめずに返す。無ければ null） */
  current: () => P | null;
  tabState: (id: string) => BrowserState | null;
  /** 足したタブがそのまま使えるか（テスト先の外へ出た・アカウントが替わった） */
  problem: (place: P, tab: string, state: BrowserState) => string | null;
  /** 開いてはいけない URL なら理由 */
  refuse: (place: P, url: string) => string | null;
  openBeside: (tab: string, url: string) => string | null;
  close: (id: string) => void;
};

/** 開いたページの読み込みを待つ上限 */
const OPEN_MS = 15_000;

export function besideTabs<P extends TabPlace>(deps: BesideDeps<P>): ReviewTabs & { at: () => string; end: () => void } {
  const drop = (place: P, id: string) => {
    place.extra = place.extra.filter((x) => x !== id);
    if (place.at === id) place.at = place.tab;
    deps.close(id);
  };
  return {
    /** いま読む・操作するタブ。足したタブが閉じられていたら確認は止めず、始めのタブに戻して知らせる */
    at: () => {
      const place = deps.first();
      if (place.at === place.tab) return place.tab;
      const state = deps.tabState(place.at);
      if (!state) {
        drop(place, place.at);
        throw new Error(t('別のタブが閉じられたので、始めのタブに戻しました。画面を読み直してください'));
      }
      const problem = deps.problem(place, place.at, state);
      if (problem) throw new Error(problem);
      return place.at;
    },
    list: () => {
      const place = deps.first();
      return [place.tab, ...place.extra].flatMap((id) => {
        const state = deps.tabState(id);
        return state ? [{ id, title: state.title, url: state.url, first: id === place.tab, current: id === place.at }] : [];
      });
    },
    open: async (url, stopped) => {
      const place = deps.first();
      const refused = deps.refuse(place, url);
      if (refused) return refused;
      const id = deps.openBeside(place.tab, url);
      if (!id) return t('別のタブを開けませんでした');
      place.extra.push(id);
      // 開いた直後は URL がまだ空なので、読み込みが終わるまで待ってから見る
      for (const until = Date.now() + OPEN_MS; Date.now() < until && !stopped(); ) {
        const state = deps.tabState(id);
        if (!state || (state.url && !state.loading)) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      const state = deps.tabState(id);
      const problem = stopped() ? t('自動確認を停止しました') : !state?.url ? t('別のタブを開けませんでした') : deps.problem(place, id, state);
      if (problem) { drop(place, id); return problem; }
      place.at = id;
      return null;
    },
    use: (id) => {
      const place = deps.first();
      if (id !== place.tab && !(place.extra.includes(id) && deps.tabState(id))) return t('そのタブはありません。list で確かめてください');
      place.at = id;
      return null;
    },
    end: () => {
      const place = deps.current();
      for (const id of [...(place?.extra ?? [])]) drop(place!, id);
    },
  };
}
