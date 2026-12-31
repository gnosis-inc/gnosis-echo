import { addPicked, hasPicked, listChanges, newChange, saveChange } from './changes.ts';
import { changeUrl } from './github.ts';
import type { ReviewPr } from './types.ts';

/** 1 回に足す行の上限（しばらく離れていた分で一覧を埋めない）。開いたときに始める AI の確認の上限も同じ */
export const AWAY_LIMIT = 8;

export type AwayTips = { repo: string; branch: string | null; head: string | null; target: string | null; targetHead: string | null };
export type AwayDeps = {
  /** 見張るテスト先（開いているものも含む） */
  targets: () => Array<{ root: string; baseUrl: string }>;
  /** いま開いているテスト先か（開いている方は CommitWatch と RemoteWatch が見るので、先頭を覚えるだけにする） */
  isCurrent: (root: string) => boolean;
  tips: (root: string) => Promise<AwayTips | null>;
  /** リモートを取得する。auth = 認証で失敗した */
  fetch: (root: string) => Promise<{ auth: boolean }>;
  /** from の後から to まで（新しい順）。from が to の祖先でなければ to だけ。known に入っているコミットは除く */
  commits: (root: string, from: string, to: string, limit: number, known?: string) => Promise<Array<{ sha: string; at: string; parent: string }>>;
  read: (root: string, sha: string) => Promise<ReviewPr>;
  /** 行が増えた */
  onFound: (root: string) => void;
};

/**
 * 開いていないテスト先のコミットを拾う（#1688）。登録したテスト先を 1 つずつ順に見て、手元の先頭と追うブランチの先頭が
 * 進んでいたら、そのテスト先の「変更」に行を足す。作業フォルダは動かさない（追いつくのは開いたとき）。AI もここでは流さない（流すのは background.ts）。
 * git は同時に 1 つだけ動かす（テスト先が多くても PC を重くしない）
 */
export class AwayWatch {
  private readonly last = new Map<string, { head: string | null; target: string | null; targetHead: string | null }>();
  /** 最後に取得した時刻（リポジトリごと）。認証で失敗したものは休む */
  private readonly fetched = new Map<string, number>();
  private readonly paused = new Set<string>();
  private running: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private readonly deps: AwayDeps;
  private readonly fetchMs: number;
  constructor(deps: AwayDeps, fetchMs = 5 * 60_000) { this.deps = deps; this.fetchMs = fetchMs; }

  start(everyMs = 60_000): void {
    this.stop();
    void this.check();
    this.timer = setInterval(() => void this.check(), everyMs);
    this.timer.unref?.();
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** ひと回り見る。前の回がまだなら、それを待つ */
  check(): Promise<void> {
    this.running ??= this.round().finally(() => { this.running = null; });
    return this.running;
  }

  private async round(): Promise<void> {
    const targets = this.deps.targets();
    // 初めて見るテスト先は、どれかを取得する前の先頭を基準にする（同じリポジトリのテスト先が 2 つあると、先の取得で両方の先頭が進む）。
    // 閉じていた間にリモートに入った分も、これで拾う
    for (const { root } of targets) {
      if (this.last.has(root)) continue;
      const tips = await this.deps.tips(root).catch(() => null);
      if (tips) this.last.set(root, { head: tips.head, target: tips.target, targetHead: tips.targetHead });
    }
    for (const target of targets) {
      // 1 つが読めなくても（消された・壊れた）ほかは見る
      try { await this.one(target.root, target.baseUrl); } catch { /* 次の回でまた見る */ }
    }
  }

  private async one(root: string, baseUrl: string): Promise<void> {
    let tips = await this.deps.tips(root);
    const before = this.last.get(root);
    if (!tips || !before) return;
    // 開いたら（人がログインし直せるので）認証の休みを解く
    if (this.deps.isCurrent(root)) this.paused.delete(tips.repo);
    else if (tips.target && !this.paused.has(tips.repo) && Date.now() - (this.fetched.get(tips.repo) ?? 0) >= this.fetchMs) {
      this.fetched.set(tips.repo, Date.now());
      if ((await this.deps.fetch(root)).auth) this.paused.add(tips.repo);
      tips = (await this.deps.tips(root)) ?? tips;
    }
    if (!this.deps.isCurrent(root)) {
      let found = 0;
      // 追うブランチを替えたとき（trackBranch）は、別のブランチとの差を新しいコミットと読まない
      if (tips.targetHead && before.targetHead && before.target === tips.target && tips.targetHead !== before.targetHead) {
        found += await this.add(root, baseUrl, before.targetHead, tips.targetHead, tips.target!.slice(tips.target!.indexOf('/') + 1));
      }
      if (tips.head && before.head && tips.head !== before.head) {
        // 追うブランチに入っているコミットは上で足している（手元が追いついただけ・古いブランチへ戻っただけでは足さない）
        found += await this.add(root, baseUrl, before.head, tips.head, tips.branch ?? '', tips.targetHead ?? undefined);
      }
      if (found > 0) this.deps.onFound(root);
    }
    // 足し終えてから覚える（途中で失敗したら次の回でやり直す。足した行は二重にならない）
    this.last.set(root, { head: tips.head, target: tips.target, targetHead: tips.targetHead });
  }

  private async add(root: string, baseUrl: string, from: string, to: string, branch: string, known?: string): Promise<number> {
    let n = 0, covered = false;
    for (const [i, commit] of (await this.deps.commits(root, from, to, AWAY_LIMIT, known)).entries()) {
      const pr = await this.deps.read(root, commit.sha);
      // 既定のブランチのコミットは親との差（取り込み 1 つ分）。それ以外は分かれた所からの差なので、一番新しい 1 つに全部入っている
      const whole = pr.ancestor !== commit.parent;
      // 取り込んだ PR / MR は、既定でないブランチ（develop など）でもそれぞれ別の変更。新しいコミットに含まれていても 1 件ずつ残す（#1683）
      if (covered && (whole || !pr.change?.ref)) continue;
      const rows = listChanges(root);
      if (!hasPicked(root, commit.sha) && !rows.some((c) => c.url === changeUrl(commit.sha))) {
        const change = newChange(pr, root, baseUrl, 'watch');
        // git の時刻は秒までなので、同じ秒のコミット（rebase・まとめて push）も並びが崩れないよう、古いものほど 1 ミリ秒ずつ前にする
        const at = Date.parse(commit.at);
        if (Number.isFinite(at)) change.at = new Date(at - i).toISOString();
        change.branch ||= branch.slice(0, 200);
        change.away = 'new';
        if (whole && change.branch) {
          // 前に見つけて、まだ誰も触っていない途中の版は置き換える
          for (const old of rows) {
            if (old.away && !old.run && !old.superseded && old.branch === change.branch && !/^[#!]/.test(old.label)) saveChange(root, { ...old, superseded: { head: change.head, at: change.at } });
          }
        }
        saveChange(root, change);
        addPicked(root, commit.sha);
        n++;
      }
      if (whole) covered = true;
    }
    return n;
  }
}

/** 裏で確認が終わり、まだ一覧で見ていない変更の数（#1750）。左上のアイコンに出す */
export const unreadCount = (root: string): number => listChanges(root).filter((c) => c.unread && !c.superseded).length;

/** 一覧を見た: 件数から外す。keep = 開いたときに AI の確認を始める変更か（番を待つ印を残す）。変わったら true */
export function seeAway(root: string, keep: (label: string) => boolean): boolean {
  let changed = false;
  for (const { away, unread, ...change } of listChanges(root)) {
    const stay = keep(change.label);
    if (!unread && (!away || (stay && away === 'seen'))) continue;
    saveChange(root, stay && away ? { ...change, away: 'seen' } : change);
    changed = true;
  }
  return changed;
}

/** 左上のアイコンに出す件数。自動の確認が無効なテスト先・読めないテスト先には出さない（0） */
export function shownCount(root: string, auto: (root: string) => boolean): number {
  try { return auto(root) ? unreadCount(root) : 0; } catch { return 0; }
}
