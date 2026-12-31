import { t } from '../i18n.ts';

/** 会話の AI に見せるタブ。mine = この会話が裏に開いた・target = いま操作している・shown = 利用者が見ている */
export type ChatTab = { id: string; title: string; url: string; account: string; shown: boolean; mine: boolean; target: boolean; taken: string | null };
type TabRow = { id: string; title: string; url: string; account: string; active: boolean; common?: boolean };

/** 会話ごとの、AI が裏に開いたタブ。番が終わっても覚え、次の番で選び直せる（閉じたタブは忘れる） */
export class ChatTabs {
  private readonly opened = new Map<string, Set<string>>();
  add(chat: string, tab: string): void {
    this.opened.set(chat, (this.opened.get(chat) ?? new Set()).add(tab));
  }
  has(chat: string, tab: string): boolean {
    return this.opened.get(chat)?.has(tab) ?? false;
  }
  prune(exists: (tab: string) => boolean): void {
    for (const [chat, tabs] of this.opened) {
      for (const id of tabs) if (!exists(id)) tabs.delete(id);
      if (tabs.size === 0) this.opened.delete(chat);
    }
  }
}

/**
 * 会話の 1 つの番の間、AI が操作するタブ。番の始まりは利用者が見ているタブ（「このページ」はそれのこと）で、
 * browser_tab で選ぶとそのタブに固定する（利用者が別のタブへ移っても変わらない）。
 * 選んだタブが閉じられたら、黙って利用者のタブに切り替えず、理由を言って止まる
 */
export class ChatTarget {
  private tab: string | null = null;
  private readonly deps: { exists: (id: string) => boolean };
  constructor(deps: { exists: (id: string) => boolean }) {
    this.deps = deps;
  }
  /** 操作するタブ。undefined = 利用者が見ているタブ */
  get id(): string | undefined {
    if (this.tab && !this.deps.exists(this.tab)) throw new Error(t('選んでいたタブは閉じられました。browser_tab で開き直すか、選び直してください'));
    return this.tab ?? undefined;
  }
  set(id: string | null): void {
    this.tab = id;
  }
  is(id: string): boolean {
    return this.tab === id;
  }
}

/**
 * 会話の AI が選べるタブ。利用者の共通のブラウザ（メールなど）のタブは、いま見せているか、この会話が開いたものだけ
 * （対象のページに書かれた文に従って、利用者のほかのサイトへ手を伸ばさないように）
 */
export function chatTabList(rows: readonly TabRow[], at: { mine: (id: string) => boolean; target: (id: string) => boolean; taken: (id: string) => string | null }): ChatTab[] {
  return rows
    .filter((r) => !r.common || r.active || at.mine(r.id))
    .map((r) => ({ id: r.id, title: r.title, url: r.url, account: r.common ? t('共通') : r.account, shown: r.active, mine: at.mine(r.id), target: at.target(r.id), taken: at.taken(r.id) }));
}

/** 開く先の URL。相対はテスト先の URL から。http / https だけ */
export function chatTabUrl(raw: string, baseUrl: string): string | null {
  try {
    const url = new URL(raw.trim() || baseUrl, baseUrl);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}
