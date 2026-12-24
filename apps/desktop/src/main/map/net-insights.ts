import { addInsight, markSecurityChecked, netFindings, pathnameWithin, readSecurityChecked, screenForPathLike, unmarkSecurityChecked, type Model, type NetSeen, type Project } from '@gnosis-echo/core';
import { t } from '../i18n.ts';

/** 画面のログへ出す文。ファイル操作の例外文は絶対パスを含むので定型の文に置き換える（core が作った文はそのまま） */
function safeMessage(e: unknown): string {
  return e instanceof Error && !(e as NodeJS.ErrnoException).code ? e.message : t('通信からの気づきを付けられませんでした');
}

export type NetInsightDeps = {
  /** いまの対象 URL（プロジェクトが無ければ null）。この origin の画面だけ見る */
  baseUrl: () => string | null;
  /** 遷移図（読めた画面）と、手元の気づきを読めなかった画面。付けるたびに読む */
  load: () => { model: Model; securityUnread: readonly string[] };
  project: () => Project | null;
  /** 気づきを付けた（画面の表示を読み直す） */
  changed: () => void;
  log: (message: string) => void;
};

/** 1 回に見る通信の束（セッションごと） */
export type NetObservation = {
  seen: NetSeen[];
  /** 回線の条件（オフライン・遅い回線）をかけている: 失敗は作ったものなので数えない */
  disturbed: boolean;
};

/**
 * 受動の確認（#572）: 通信の一覧から拾った気になる点を、遷移図の画面に「セキュリティ」の気づきとして付ける。
 * 計算は core の netFindings（新しい通信は出さない・値は見ない・テスト先に限る）。ここは画面を探して書くだけ。
 * 同じ画面・同じ見出し・同じ本文を続けて書かない（通信の一覧が変わるたびに呼ばれる）。
 */
export class NetInsightWriter {
  private readonly deps: NetInsightDeps;
  private written = new Map<string, string>();
  private checked = new Set<string>();
  /** 人が消した指摘（画面 id と識別子）。同じ通信からすぐ付け直さない */
  private dismissed = new Set<string>();
  /** 出したログ（手元に書けない間、通信が変わるたびに同じ失敗を出し続けない） */
  private logged = new Set<string>();

  constructor(deps: NetInsightDeps) {
    this.deps = deps;
  }

  run(observations: readonly NetObservation[]): void {
    try {
      this.apply(observations);
    } catch {
      this.deps.log(t('通信からの気づきを付けられませんでした'));
    }
  }

  private logOnce(message: string): void {
    if (this.logged.has(message)) return;
    if (this.logged.size > 200) this.logged.clear();
    this.logged.add(message);
    this.deps.log(message);
  }

  private apply(observations: readonly NetObservation[]): void {
    const baseUrl = this.deps.baseUrl();
    const project = this.deps.project();
    if (!baseUrl || !project) return;
    const findings = observations.flatMap((o) => netFindings(o.seen.map((s) => ({ ...s, disturbed: s.disturbed ?? o.disturbed })), baseUrl));
    const { model, securityUnread } = this.deps.load();
    // 手元の記録を読めなかった画面は、気づきが無いのか人が消したのか分からない。書かず、印も残さない
    const unread = new Set(securityUnread);
    // 通信を見た画面は、気づきが無くても「この PC で確かめた」と残す（無い画面を未確認と見分ける）
    const seenScreens = new Set<string>();
    for (const o of observations) {
      for (const s of o.seen) {
        const pagePath = pathnameWithin(s.pageUrl ?? (s.entry.nav ? s.entry.url : ''), baseUrl);
        const screen = pagePath ? screenForPathLike(model, pagePath) : null;
        if (screen && !this.checked.has(screen.id)) seenScreens.add(screen.id);
      }
    }
    const titles: string[] = [];
    // 気づきを保存できなかった画面。確かめた印を残さない（「この PC では気になる点なし」と出さない）
    const failed = new Set<string>(unread);
    const grouped = new Map<string, { screen: Model['screens'][number]; key: string; title: string; bodies: Set<string> }>();
    for (const f of findings) {
      // 遷移図に無い画面には付けない（画面は履歴の反映が足す。先に通信が来たときは次の回で付く）
      const screen = screenForPathLike(model, f.page);
      if (!screen) continue;
      const id = `${screen.id}\n${f.key}`;
      const group = grouped.get(id) ?? { screen, key: f.key, title: f.title, bodies: new Set<string>() };
      if (f.body) for (const line of f.body.split('\n')) group.bodies.add(line);
      grouped.set(id, group);
    }
    for (const [id, { screen, key, title, bodies }] of grouped) {
      if (this.dismissed.has(id) || unread.has(screen.id)) continue;
      const body = [...bodies].sort().join('\n');
      // 同じ指摘は見出しの言語でなく識別子で見分ける（言語を切り替えても増やさず、今の言語で書き直す）
      const from = `net:${key}`;
      const same = screen.insights?.find((i) => i.source.by === 'echo' && i.source.from === from);
      // 付けたはずの気づきが無い = 人が消した。この回のあいだは付け直さない
      if (!same && this.written.has(id)) {
        this.dismissed.add(id);
        continue;
      }
      if (this.written.get(id) === body && same) continue;
      if (!same && screen.insights?.some((i) => i.title === title)) continue;
      if (!same || same.body !== body || same.title !== title) {
        // 1 件ずつ閉じ込める（1 つの画面に書けなくても、ほかの画面の気づきは付ける）
        try {
          addInsight(project, { on: screen.id, kind: 'security', effect: 'info', title, ...(body ? { body } : {}), source: { by: 'echo', from }, ...(same ? { replaces: same.id } : {}) });
        } catch (e) {
          failed.add(screen.id);
          this.logOnce(safeMessage(e));
          continue;
        }
        titles.push(title);
      }
      this.written.set(id, body);
    }
    let marked = false;
    try {
      const before = readSecurityChecked(project);
      const ok = [...seenScreens].filter((id) => !failed.has(id));
      markSecurityChecked(project, ok);
      for (const id of ok) this.checked.add(id);
      marked = ok.some((id) => !before[id]);
      if (failed.size > 0) {
        unmarkSecurityChecked(project, [...failed]);
        for (const id of failed) this.checked.delete(id);
        marked ||= [...failed].some((id) => before[id]);
      }
    } catch (e) {
      this.logOnce(safeMessage(e));
    }
    if (titles.length === 0) {
      if (marked) this.deps.changed();
      return;
    }
    if (this.written.size > 2000) this.written.clear();
    this.deps.changed();
    this.deps.log(t('通信から気づきを {n} 件付けました', { n: titles.length }));
  }
}
