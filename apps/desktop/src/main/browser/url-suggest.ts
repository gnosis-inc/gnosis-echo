import { net } from 'electron';
import { addVisit, parseSearchSuggestions, readVisits, retitleVisit, suggestUrls, writeVisits, type Bookmark, type UrlSuggestion, type Visit } from '@gnosis-echo/core';
import { SEARCH_URL, resolveInput } from './address-input';

/** 書くまで待つ時間（読み込みのたびに書かない） */
const SAVE_MS = 1000;
/** 検索の予測を待つ上限。遅ければ出さない */
const SEARCH_TIMEOUT_MS = 1500;

/**
 * URL 欄の予測。開いたページ（userData の visits.json）とブックマークから合うものを、
 * URL に見えない入力なら検索の予測（Google）も出す。URL に見える入力（社内のホスト名など）は外に送らない。
 */
export class UrlSuggest {
  private list: Visit[] | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: { baseDir: () => string; bookmarks: () => Bookmark[] }) {}

  private visits(): Visit[] {
    this.list ??= readVisits(this.deps.baseDir());
    return this.list;
  }

  visit(url: string): void {
    this.list = addVisit(this.visits(), { url });
    this.schedule();
  }

  title(url: string, title: string): void {
    const next = retitleVisit(this.visits(), url, title);
    if (next === this.list) return;
    this.list = next;
    this.schedule();
  }

  local(input: string): UrlSuggestion[] {
    return suggestUrls(input, this.visits(), this.deps.bookmarks());
  }

  async search(input: string): Promise<string[]> {
    const q = input.trim();
    if (!q || !resolveInput(q, '')?.startsWith(SEARCH_URL)) return [];
    try {
      const res = await net.fetch(`https://suggestqueries.google.com/complete/search?client=firefox&hl=ja&ie=UTF-8&oe=UTF-8&q=${encodeURIComponent(q)}`, {
        credentials: 'omit',
        signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
      });
      if (!res.ok) return [];
      return parseSearchSuggestions(await res.json());
    } catch {
      return [];
    }
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), SAVE_MS);
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.list) writeVisits(this.deps.baseDir(), this.list);
  }
}
