import fs from 'node:fs';
import path from 'node:path';
import { readResult, type CodeReviewRecord } from '@gnosis-echo/code-review/results';
import { fetchSharedAsync, readFile, readShot, sharesResults } from '@gnosis-echo/code-review/shared';
import { screenFile, validScreen, type ScreenRecord } from '@gnosis-echo/code-review/screen';
import { CHANGE_SCHEME } from './github.ts';
import { t } from '../i18n.ts';
import { changesDir } from './changes.ts';
import { readSummary, writeSummary } from './summary-store.ts';
import { assessFile, readAssessment, writeAssessment, type ChangeAssessment } from './assess.ts';
import { addPicked, hasPicked, changeView, findChange, listChanges, newChange, readChange, removeChange, samePath, saveChange, type ChangeTrigger, type ReviewChange, type ReviewChangeView } from './changes.ts';
import type { ReviewPr, ReviewRun } from './types.ts';
import type { SourceSpent } from './automatic.ts';
import { ReviewTurns } from './turns.ts';
import { AWAY_LIMIT } from './away-watch.ts';

export type ChangeFlowDeps = {
  /** next のコミットが prev の続きか（prev を含むか）。書き直し（amend・rebase）なら false。無ければ続きとみなさない */
  continues?: (root: string, prev: string, next: string) => Promise<boolean>;
  root: () => string;
  epoch: () => number;
  baseUrl: () => string;
  /** 参照（sha・HEAD・PR / MR の URL）から変更の中身を読む */
  fetch: (ref: string, root: string) => Promise<ReviewPr>;
  /** AI のタブを開き、見えているタブにして、そのタブの id を返す（同じ変更のタブがあればそこへ移る）。開けなければ投げる */
  /** run: そのタブに結果を出す AI の確認（右の欄がその確認を出す）。無ければ確認項目 */
  /** account: 開くアカウント。無ければ見えているタブのもの */
  openTab: (pr: ReviewPr, run?: string, account?: string) => Promise<string>;
  /** 見えているタブのアカウント（頼まれたときに覚え、順番が来たときに人が別のアカウントを見ていてもこれで開く）。始められないタブなら投げる */
  tabAccount?: () => string;
  /** AI の確認の順番待ち。右の欄の「続きから確認させる」と同じ列（無ければ自分だけの列） */
  turns?: ReviewTurns;
  /** その変更のタブを見せる。無ければ false */
  /** run: 見つけたタブにも付ける AI の確認 */
  showTab: (url: string, run?: string) => boolean;
  activeTab: () => string | null;
  activateTab: (id: string) => void;
  /** いま開いているタブの id（確認のために新しく開いたか、もとからあったかを見分ける） */
  tabIds?: () => string[];
  /** 自動の確認が裏で開いたタブ: 始まり（覚える）と終わり（人が見ていなければ閉じる） */
  beginAutoTab?: (id: string) => void;
  endAutoTab?: (id: string) => void;
  /** PR 確認の AI の確認を始める（review:autoStart と同じ）。tabId のタブに縛る（見えているタブではなく、開いた AI のタブ）。source = そのテスト先で読んだばかりの変更（読み直さない） */
  autoStart: (url: string, tabId: string, source: { pr: ReviewPr; root: string; spent?: SourceSpent }) => Promise<ReviewRun>;
  /** きっかけ「手元のコミット」（本人の許可。アプリの保存領域にテスト先ごと） */
  auto: () => boolean;
  setAuto: (on: boolean) => void;
  owns: (runId: string) => boolean;
  busy: () => boolean;
  stop: (reason?: string) => void;
  readRun: (root: string, id: string) => ReviewRun | null;
  /** 終わった確認の画面を、確認したときのアカウントのその変更のタブ（無ければ開く）だけで開く */
  lookTab: (run: ReviewRun, target: ReviewRun['targets'][number]) => Promise<string | void>;
  /** 手元の最近のコミット（新しい順）。url は echo-change:<sha> */
  recent?: (root: string, limit: number) => Promise<Array<{ sha: string; url: string; at: string }>>;
  /** 変更の一覧が変わった（画面が読み直す） */
  changed: () => void;
  /** 共有のコードレビューの結果（refs/echo/reviews）を取ってくる。失敗しても投げない */
  fetchShared?: (root: string) => Promise<unknown>;
  /** 変更の要約（使う人から見た 2〜3 文）を AI に頼む。AI が無ければ null */
  summarize?: (pr: ReviewPr) => Promise<{ text: string; lang: string } | null>;
  /** 影響とセキュリティの見立て（コードレビューの記録が無い変更に）を AI に頼む。AI が無ければ null */
  assess?: (pr: ReviewPr) => Promise<{ assessment: ChangeAssessment; lang: string } | null>;
  lang?: () => string;
};
export type StartOptions = {
  /** AI を流す（false なら行を足すだけ） */
  flow: boolean;
  /** 行の時刻（拾ったコミットはコミットの時刻。一覧は新しい順なので、拾った順に並べない） */
  at?: string;
  /** 同じブランチの前の変更を置き換えない（過去のコミットを拾うとき。新しい方が置き換わって古いものを拾い直さない） */
  keepOthers?: boolean;
  /** すでに流し始めている変更なら何もしない（hook・監視からの重複） */
  onlyIfNew?: boolean;
  /** 流し始めるのを待たずに返す（hook は Claude Code を待たせない） */
  background?: boolean;
  /** AI のタブを前に出す（false なら人が見ていたタブに戻す。自動のトリガーは人の画面を奪わない） */
  foreground?: boolean;
};
export type StartResult = { change: ReviewChangeView; started: boolean; reason?: string };

/**
 * 変更の流れ（開発中の自動起動 #758）: コミット・PR を変更にし、AI のタブを開いて PR 確認と同じ AI の確認を流す。
 * 同じブランチに新しいコミットが来たら、前の変更を置き換える（連続コミットで確認が積み重ならない）。ただし確かめている最中の確認は、
 * 続きのコミットでは止めずに最後まで流し、新しい方が順番を待つ（取り込みの続くブランチで、どの確認も終わらなくなる #1683）。
 * 取り込んだ PR / MR はそれぞれ別の変更なので、置き換えない（開いていない間に見つけて、確認の番を待っているもの #1688 も）。書き直し（amend・rebase）なら前の確認は止める。
 * 状態は確認の保存（_local/reviews/）から読み、ここは「いま確認項目を作っている変更」だけを持つ。
 */
export class ChangeFlow {
  /** 確認項目を作っている最中の変更。stop = 止める・止めて自分で触ると立ち、開く・始める前に確かめる。started = この変更の autoStart を呼んだ（止めるなら AI も止める） */
  private readonly planning = new Map<string, { stop: boolean; started: boolean; waiting: boolean; since: string }>();
  private readonly turns: ReviewTurns;
  /** 裏で開いたタブ（確認の id ごと）。確認が終わったら片付ける */
  private readonly autoTabs = new Map<string, string>();
  private readonly deps: ChangeFlowDeps;
  /** 共有のコードレビューの結果を最後に取ってきた時刻（テスト先ごと） */
  private readonly fetchedShared = new Map<string, number>();
  /** 確認項目づくりの上限（テストで短くする） */
  planLimitMs = 4 * 60_000;
  constructor(deps: ChangeFlowDeps) { this.deps = deps; this.turns = deps.turns ?? new ReviewTurns(deps.busy); }

  settings(): { auto: boolean } { return { auto: this.deps.auto() }; }
  setAuto(on: boolean): { auto: boolean } { this.deps.setAuto(on); this.deps.changed(); return { auto: this.deps.auto() }; }

  list(): ReviewChangeView[] {
    const root = this.deps.root();
    return listChanges(root).filter((c) => !c.superseded).map((c) => this.view(root, c));
  }
  view(root: string, change: ReviewChange): ReviewChangeView {
    let run = change.run ? this.deps.readRun(root, change.run) : null;
    // 保存上は「実行中」でも、この起動の AI が持っていなければ中断されたもの（アプリを閉じた・落ちた）
    if (run?.automation?.status === 'running' && !this.deps.owns(run.id)) run = { ...run, automation: { ...run.automation, status: 'stopped', message: t('自動確認が中断されました。続きから再開できます') } };
    const token = this.planning.get(change.id);
    // 流し直している間は、前に始められなかった理由を出さない
    const view = changeView(token ? { ...change, error: undefined } : change, run, token?.since ?? false, root);
    if (!token?.waiting && !(run && this.turns.waiting(run.id))) return view;
    const { planningSince: _since, ...rest } = view;
    return { ...rest, state: 'queued', message: t('ほかの AI の操作かテストが終わったら、自動で始めます') };
  }

  /** 変更を作る（あれば使う）。flow なら AI を流し始める */
  async start(ref: string, trigger: ChangeTrigger, opts: StartOptions): Promise<StartResult> {
    const root = this.deps.root(), epoch = this.deps.epoch();
    const fetchStarted = Date.now();
    const pr = await this.deps.fetch(ref, root);
    const fetchSec = Math.round((Date.now() - fetchStarted) / 100) / 10;
    if (root !== this.deps.root() || epoch !== this.deps.epoch()) throw new Error(t('テスト先が変更されました'));
    // 押した直後に画面が「変わったファイル」を取りに来る（files）。読んだばかりの同じ版を使わせる（#873）
    this.remember(pr);
    let change = findChange(root, pr.url);
    if (!change) {
      change = newChange(pr, root, this.deps.baseUrl(), trigger);
      if (opts.at && Number.isFinite(Date.parse(opts.at))) change.at = new Date(opts.at).toISOString();
      // 先に保存する（置き換えを決めるあいだ git を待つ。その間に同じコミットが来ても行を 2 つ作らない）
      saveChange(root, change);
      if (!opts.keepOthers) await this.supersede(root, change, pr);
      this.deps.changed();
    } else if (opts.flow && trigger === 'watch' && !change.superseded) {
      // 「拾う」が先に行にしただけの変更を監視が流すときも、同じブランチの古い変更を置き換える。監視が流すのは今の HEAD（そのブランチで一番新しい版）。
      // 行の at は拾った行ならコミットの時刻、ほかは行を作った時刻で、比べても前後は決まらないので使わない
      if (await this.supersede(root, change, pr)) this.deps.changed();
    }
    // 置き換えを決めるあいだ git を待つので、その間にテスト先が替わっていたら始めない
    if (root !== this.deps.root() || epoch !== this.deps.epoch()) throw new Error(t('テスト先が変更されました'));
    if (!opts.flow) return { change: this.view(root, change), started: false, reason: t('まだ確かめていません') };
    if (this.planning.has(change.id)) return { change: this.view(root, change), started: false, reason: t('確認対象を準備中') };
    if (opts.onlyIfNew && change.run && !change.error) return { change: this.view(root, change), started: false, reason: t('この変更はもう確かめ始めています') };
    const alreadyRunning = change.run ? this.deps.readRun(root, change.run) : null;
    if (alreadyRunning && (this.turns.waiting(alreadyRunning.id) || (!change.error && this.deps.owns(alreadyRunning.id)))) return { change: this.view(root, change), started: false, reason: t('この変更はもう確かめ始めています') };
    if (change.away) { delete change.away; saveChange(root, change); }
    const work = this.flow(root, epoch, change, pr, opts.foreground !== false, fetchSec);
    if (opts.background) {
      work.catch(() => { /* 失敗は変更に残る */ });
      return { change: this.view(root, change), started: true };
    }
    await work;
    return { change: this.view(root, readChange(root, change.id)), started: true };
  }

  /**
   * 最近のコミットを、まだ行が無いものだけ行にする（AI は流さない）。変更の画面を開いたときに一覧が空のままにならないための「拾う」。
   * 手元の git だけを読む（PR / MR は candidates から足すので、ここでは通信しない）。拾えた数を返す
   */
  async pickRecent(limit = 8): Promise<number> {
    const root = this.deps.root();
    if (!this.deps.recent) return 0;
    let picked = 0;
    for (const ref of (await this.deps.recent(root, limit)).slice(0, limit)) {
      if (root !== this.deps.root()) break;
      // 一度拾ったものは、人が消しても拾い直さない
      if (hasPicked(root, ref.sha)) continue;
      // すでに行がある（監視・手動で作った）ものも覚える。あとで人が消しても拾い直さない
      if (listChanges(root).some((c) => c.url === ref.url)) { addPicked(root, ref.sha); continue; }
      try { await this.start(ref.sha, 'ui', { flow: false, keepOthers: true, at: ref.at }); addPicked(root, ref.sha); picked++; } catch { /* 読めないコミットは飛ばす */ }
    }
    return picked;
  }

  /**
   * テスト先を開いた: 開いていない間に見つけた変更（#1688）を、きっかけ「手元のコミット」が on なら古い順に 1 つずつ確かめる。
   * 別のテスト先に替わったらそこで止め、残りは次に開いたときに続ける
   */
  async opened(root: string): Promise<void> {
    try {
      const epoch = this.deps.epoch();
      if (!this.settings().auto) return;
      for (const { url } of listChanges(root).filter((c) => c.away && !c.superseded && !c.run).slice(0, AWAY_LIMIT).reverse()) {
        if (epoch !== this.deps.epoch() || !this.settings().auto) return;
        // 待っている間に人が確かめた・消したものは飛ばす
        if (!findChange(root, url)?.away) continue;
        await this.start(url, 'ui', { flow: true, onlyIfNew: true, foreground: false }).catch(() => { /* 理由は変更の行に残る */ });
      }
    } catch { /* テスト先を閉じた */ }
  }

  /** 監視が拾ったコミット。行を足し、きっかけ「手元のコミット」が on なら流す。人のタブは奪わない */
  async detected(root: string, sha: string): Promise<void> {
    try {
      if (!samePath(root, this.deps.root())) return;
      // もう行のある sha（ブランチの切り替え・rebase で戻った HEAD）は拾い直さない。新しい行を作るのは初めて見るコミットだけ
      // （「拾う」が先に行にしただけで、まだ流していない行は、自動が on なら流す）
      const existing = findChange(root, `${CHANGE_SCHEME}${sha}`);
      if (existing && !(existing.trigger === 'ui' && !existing.run && !existing.error && this.settings().auto)) return;
      await this.start(sha, 'watch', { flow: this.settings().auto, onlyIfNew: true, background: true, foreground: false });
    } catch { /* 読めないコミット・テスト先を閉じた・切り替え中。次のコミットで拾う */ }
  }

  /** 同じブランチの別の変更を置き換える。置き換えた数を返す。残すもの・止めるものはクラスの説明のとおり */
  private async supersede(root: string, change: ReviewChange, pr: ReviewPr): Promise<number> {
    const branch = pr.change?.branch;
    if (!branch) return 0;
    let n = 0;
    for (const listed of listChanges(root)) {
      if (listed.superseded || listed.url === pr.url || listed.branch !== branch || !samePath(listed.root, root)) continue;
      const next = await this.deps.continues?.(root, listed.head, pr.head) ?? false;
      // git を待つ間に確認が始まる・行が消えることがあるので、読み直してから決める
      let old: ReviewChange;
      try { old = readChange(root, listed.id); } catch { continue; }
      if (next && (this.checking(old) || (/^[#!]/.test(old.label) && (old.run || this.planning.has(old.id) || (old.away && this.settings().auto))))) continue;
      this.cancel(old, t('同じブランチの別の版に替わったので、自動確認を止めました'));
      old.superseded = { head: pr.head, at: change.at };
      saveChange(root, old);
      n++;
    }
    return n;
  }

  /** 準備中でも流している最中でも、その変更の AI を止める。まだ AI を呼んでいない（待っているだけの）変更は印だけ立て、ほかの確認を止めない */
  private cancel(change: ReviewChange, reason?: string): void {
    const planning = this.planning.get(change.id);
    if (planning) { planning.stop = true; if (!this.turns.cancel(change.id) && planning.started) this.deps.stop(reason); }
    if (change.run && !this.turns.cancel(change.run) && this.deps.owns(change.run)) this.deps.stop(reason);
  }

  /** AI が確かめている最中か（確認項目を作っている間も含む。順番を待っているだけなら false） */
  private checking(change: ReviewChange): boolean {
    const planning = this.planning.get(change.id);
    return Boolean(planning && !this.turns.waiting(change.id)) || Boolean(change.run && this.deps.owns(change.run));
  }

  private async flow(root: string, epoch: number, change: ReviewChange, pr: ReviewPr, foreground: boolean, fetchSec: number): Promise<void> {
    const token = { stop: false, started: false, waiting: false, since: new Date().toISOString() };
    this.planning.set(change.id, token);
    const stopped = () => { if (token.stop) throw new Error(t('自動確認を停止しました')); };
    try {
      const account = this.deps.tabAccount?.(), asked = Date.now();
      // 待っている間にテスト先が替わっていたら、替わった先にタブを開かない
      const check = () => { stopped(); if (root !== this.deps.root() || epoch !== this.deps.epoch()) throw new Error(t('テスト先が変更されました')); };
      // ほかの確認・会話・テストが動いていれば、断らずに順番を待つ（置き換えた確認が止まるのもここで待つ）
      const turn = this.turns.take(change.id, async () => {
        // しばらく待った後は、押した人がもう別のことをしている。見ているタブを奪わない（置き換えた確認が止まるまでの一瞬は待ったうちに入れない）
        const waited = Date.now() - asked > 3000;
        if (token.waiting) { token.waiting = false; token.since = new Date().toISOString(); this.deps.changed(); }
        await this.run(root, epoch, change, pr, foreground && !waited, fetchSec, token, account);
      }, check);
      token.waiting = this.turns.waiting(change.id);
      this.deps.changed();
      await turn;
    } catch (e) {
      // 人が止めた（止めて自分で触る・changes stop）のは失敗ではない。行に誤りを残さず、状態は run の側（stopped）か「まだ確かめていません」に戻る
      if (token.stop) return;
      try {
        const current = readChange(root, change.id);
        current.error = (e instanceof Error ? e.message : String(e)).slice(0, 8000);
        saveChange(root, current);
      } catch { /* テスト先が閉じた */ }
      throw e;
    } finally {
      this.planning.delete(change.id);
      this.deps.changed();
    }
  }

  /** 順番が来た変更の AI のタブを開き、確認項目を作らせる（失敗は flow が行に残す） */
  private async run(root: string, epoch: number, change: ReviewChange, pr: ReviewPr, foreground: boolean, fetchSec: number, token: { stop: boolean; started: boolean }, account?: string): Promise<void> {
    const stopped = () => { if (token.stop) throw new Error(t('自動確認を停止しました')); };
    const previous = this.deps.activeTab();
    const before = new Set(this.deps.tabIds?.() ?? []);
    const tabStarted = Date.now();
    const tab = await this.deps.openTab(pr, undefined, account);
    const spent = { fetch: fetchSec, tab: Math.round((Date.now() - tabStarted) / 100) / 10 };
    if (root !== this.deps.root() || epoch !== this.deps.epoch()) throw new Error(t('テスト先が変更されました'));
    // 自動の確認なら、見ていたタブにすぐ戻す（人の画面を奪わない）
    const behind = !foreground && previous && previous !== tab;
    if (behind) this.deps.activateTab(previous);
    // 前からあったタブ（人が開いた）は片付けない
    const auto = behind && !before.has(tab);
    if (auto) this.deps.beginAutoTab?.(tab);
    // タブを開いている間に止められた: 開いたタブを残さない
    if (token.stop && auto) this.deps.endAutoTab?.(tab);
    stopped();
    // 縛るタブは開いた AI のタブ（見えているタブではない）。この後で人のタブに戻してよい。止めたら autoStart の側（stop）で止まる
    token.started = true;
    const started = this.deps.autoStart(pr.url, tab, { pr, root, spent });
    started.catch(() => { /* 上限で先に諦めたときの後からの失敗 */ });
    // 確認項目づくり（AI に差分を 1 回で読ませる）が返らないまま「作成中」で止まらないよう、上限を切る。超えたら AI を止めて理由を残す
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(t('AI が {n} 分たっても確認項目を返しませんでした。差分が大きいと時間がかかります。もう一度確かめるか、AI の接続を替えてください', { n: Math.round(this.planLimitMs / 60_000) }))), this.planLimitMs); });
    let run: ReviewRun;
    try { run = await Promise.race([started, limit]); }
    catch (e) { if (!token.stop) this.deps.stop(); if (auto) this.deps.endAutoTab?.(tab); throw e; }
    finally { clearTimeout(timer); }
    if (auto) this.autoTabs.set(run.id, tab);
    const current = readChange(root, change.id);
    current.run = run.id;
    delete current.error;
    saveChange(root, current);
    if (token.stop) this.deps.stop();
    // 確かめる画面が無いなど、返ってきた時点でもう終わっている
    if (!this.deps.owns(run.id)) this.ended(run.id);
  }

  /** AI の確認が終わった・止まった: 裏で開いたタブを片付ける（取り込みの多いブランチで、変更の数だけタブが積み上がらないように） */
  ended(runId: string): void {
    const tab = this.autoTabs.get(runId);
    if (!tab) return;
    this.autoTabs.delete(runId);
    this.deps.endAutoTab?.(tab);
  }

  /** その変更のタブを見せる（無ければ開く。AI は流さない） */
  async open(id: string): Promise<void> {
    const root = this.deps.root(), change = readChange(root, id);
    // ゴミ箱へ移した確認の id は付けない（右の欄が読めない確認を読みに行く）
    let run: string | undefined;
    try { run = change.run && this.deps.readRun(root, change.run) ? change.run : undefined; } catch { run = undefined; }
    if (this.deps.showTab(change.url, run)) return;
    await this.deps.openTab(await this.deps.fetch(change.url, root), run);
  }

  /**
   * その変更のコードレビューの結果（gnosis-echo code-review が git の共有フォルダに残したもの）。同じ版が無ければ、前の版の一番新しい回を
   * sameHead: false で返す（画面に「前の版」と出す）。無ければ・読めなければ null
   */
  codeReview(id: string): { record: CodeReviewRecord; sameHead: boolean } | null {
    const change = readChange(this.deps.root(), id);
    this.refreshShared(change);
    return readCodeReview(change);
  }

  /**
   * AI が画面で確かめた結果（npm run review -- screen が共有の ref に残したもの #1271）。その版が無ければ、コードレビューの結果の版
   * （前の版）のものを sameHead: false で。無ければ・読めなければ null。共有の ref の取り直しは codeReview と同じ
   */
  screenCheck(id: string): { record: ScreenRecord; sameHead: boolean } | null {
    const change = readChange(this.deps.root(), id);
    this.refreshShared(change);
    const read = (head: string): ScreenRecord | null => {
      try {
        const r: unknown = JSON.parse(readFile(change.root, change.url, screenFile(head)) ?? 'null');
        return validScreen(r) && r.url === change.url && r.head === head ? r : null;
      } catch {
        return null; // git でないテスト先・壊れた記録
      }
    };
    const exact = read(change.head);
    if (exact) return { record: exact, sameHead: true };
    const reviewed = readCodeReview(change)?.record.head;
    const previous = reviewed && reviewed !== change.head ? read(reviewed) : null;
    return previous ? { record: previous, sameHead: false } : null;
  }

  /** 紙芝居のスクショ 1 枚（data URL）。中身が名前と合わない・無ければ null */
  screenShot(id: string, name: string): string | null {
    const change = readChange(this.deps.root(), id);
    if (typeof name !== 'string' || !/^[0-9a-f]{32}\.png$/.test(name)) return null;
    try {
      const body = readShot(change.root, change.url, name);
      return body ? `data:image/png;base64,${Buffer.from(body).toString('base64')}` : null;
    } catch {
      return null;
    }
  }

  /**
   * 別の PC・チームが残した結果（refs/echo/reviews）を裏で取ってくる。共有する設定（docs/review/config.yaml の shareResults）の
   * テスト先の PR / MR だけ、同じテスト先は 1 分に 1 回まで。手元の分はすぐ出し、取ってきて変わったら画面に読み直させる
   */
  private refreshShared(change: ReviewChange): void {
    if (!/^https:\/\//.test(change.url) || !sharesResults(change.root)) return;
    if (Date.now() - (this.fetchedShared.get(change.root) ?? 0) <= 60_000) return;
    this.fetchedShared.set(change.root, Date.now());
    const before = JSON.stringify(readCodeReview(change));
    void (this.deps.fetchShared ?? fetchSharedAsync)(change.root)
      .then(() => { if (JSON.stringify(readCodeReview(change)) !== before) this.deps.changed(); })
      .catch(() => { /* 取れなければ手元の分のまま */ });
  }

  /** 見に行く: 変わった画面を開く。AI が流している間はそのタブを見せるだけ（AI が握っている）。終わった確認は確認したアカウントのその変更のタブで */
  async look(id: string, targetId: string): Promise<string | void> {
    const root = this.deps.root(), change = readChange(root, id);
    const run = change.run ? this.deps.readRun(root, change.run) : null;
    const target = run?.targets.find((x) => x.id === targetId);
    if (!run || !target) throw new Error(t('その画面はこの変更にありません'));
    if (this.planning.has(change.id) || this.deps.owns(run.id)) { await this.open(id); return; }
    return this.deps.lookTab(run, target);
  }

  /** 止めて自分で触る: AI を止め、そのタブを人が引き取る */
  intervene(id: string): ReviewChangeView {
    const root = this.deps.root(), change = readChange(root, id);
    this.cancel(change);
    this.deps.showTab(change.url);
    this.deps.changed();
    return this.view(root, change);
  }

  /** 止める（タブは見せない。CLI の changes stop） */
  stop(id: string): ReviewChangeView {
    const root = this.deps.root(), change = readChange(root, id);
    this.cancel(change);
    this.deps.changed();
    return this.view(root, change);
  }

  /**
   * 変わったファイル（AI を使わない。押してすぐ出す分）。コミットなら手元の git、PR / MR なら取得した差分。
   * 同じ版は覚えておく（開くたびに取りに行かない）
   */
  async files(id: string): Promise<{ files: Array<{ path: string; status: string; previous?: string; patch?: string }>; body: string }> {
    const root = this.deps.root(), change = readChange(root, id);
    const key = `${change.url}@${change.head}`;
    let pr = this.prs.get(key);
    if (!pr) {
      pr = await this.deps.fetch(change.url, root);
      this.remember(pr);
    }
    // 差分も返す（変更の画面の「コード」）。大きすぎる差分は画面を重くするので、ファイルごと・合計で切る（切ったファイルは差分なし）
    let budget = 3_000_000;
    const files = pr.files.map((f) => {
      const patch = f.patch && f.patch.length <= 300_000 && f.patch.length <= budget ? f.patch : undefined;
      if (patch) budget -= patch.length;
      return { path: f.path, status: f.status, ...(f.previous ? { previous: f.previous } : {}), ...(patch ? { patch } : {}) };
    });
    return { files, body: (pr.body ?? '').slice(0, 4000) };
  }
  private readonly prs = new Map<string, ReviewPr>();
  private readonly summaryFailed = new Map<string, number>();
  private readonly summarizing = new Map<string, Promise<string | null>>();

  /**
   * 使う人から見た要約（2〜3 文）。AI の確認とは別に、題・本文・変わったファイルだけを読んで作る（確認を待たない）。
   * 同じ版・同じ言語なら保存したものを返す。AI が無い・失敗なら null（画面は要約の枠を出さない）
   */
  summary(id: string): Promise<string | null> {
    const root = this.deps.root(), change = readChange(root, id);
    const saved = readSummary(changesDir(root), change.id);
    if (saved && saved.head === change.head && (!this.deps.lang || saved.lang === this.deps.lang())) return Promise.resolve(saved.text);
    const summarize = this.deps.summarize;
    if (!summarize) return Promise.resolve(null);
    const key = `${change.id}@${change.head}`;
    const running = this.summarizing.get(key);
    if (running) return running;
    // 失敗した版は 5 分は頼み直さない（開き直すたびに AI の利用量が増えないように）
    if (Date.now() - (this.summaryFailed.get(key) ?? 0) < 5 * 60_000) return Promise.resolve(null);
    const work = (async () => {
      let pr = this.prs.get(`${change.url}@${change.head}`);
      if (!pr) { pr = await this.deps.fetch(change.url, root); this.remember(pr); }
      // 取り直した版が変更の版と違えば（PR が更新された）、別の版の説明になるので作らない・保存しない
      if (pr.head !== change.head) return null;
      const made = await summarize(pr);
      if (!made) return null;
      if (root === this.deps.root()) writeSummary(changesDir(root), change.id, { head: change.head, lang: made.lang, text: made.text });
      return made.text;
    })().catch((e) => { this.summaryFailed.set(key, Date.now()); throw e; }).finally(() => this.summarizing.delete(key));
    this.summarizing.set(key, work);
    return work;
  }
  private readonly assessFailed = new Map<string, number>();
  private readonly assessing = new Map<string, Promise<ChangeAssessment | null>>();

  /**
   * 影響とセキュリティの見立て。その版のコードレビューの記録（ユースケース・担当の見立てつき）があれば作らず null（画面は記録を出す）。
   * 無ければ要約と同じく、題・本文・変わったファイルだけを読んで 1 回だけ作り、版・言語ごとに保存する。失敗した版は 5 分は頼み直さない
   */
  assessment(id: string): Promise<ChangeAssessment | null> {
    const root = this.deps.root(), change = readChange(root, id);
    const review = readCodeReview(change);
    if (review?.sameHead && (review.record.useCases?.length || review.record.opinions?.length)) return Promise.resolve(null);
    const saved = readAssessment(changesDir(root), change.id);
    if (saved && saved.head === change.head && (!this.deps.lang || saved.lang === this.deps.lang())) return Promise.resolve(saved.assessment);
    const assess = this.deps.assess;
    if (!assess) return Promise.resolve(null);
    const key = `${change.id}@${change.head}`;
    const running = this.assessing.get(key);
    if (running) return running;
    if (Date.now() - (this.assessFailed.get(key) ?? 0) < 5 * 60_000) return Promise.resolve(null);
    const work = (async () => {
      let pr = this.prs.get(`${change.url}@${change.head}`);
      if (!pr) { pr = await this.deps.fetch(change.url, root); this.remember(pr); }
      if (pr.head !== change.head) return null;
      const made = await assess(pr);
      if (!made) return null;
      if (root === this.deps.root()) writeAssessment(changesDir(root), change.id, { head: change.head, lang: made.lang, assessment: made.assessment });
      return made.assessment;
    })().catch((e) => { this.assessFailed.set(key, Date.now()); throw e; }).finally(() => this.assessing.delete(key));
    this.assessing.set(key, work);
    return work;
  }
  private remember(pr: ReviewPr): void {
    this.prs.set(`${pr.url}@${pr.head}`, pr);
    if (this.prs.size > 50) this.prs.delete(this.prs.keys().next().value!);
  }

  /** 変わった画面（AI の確認の対象）と「見た」の印 */
  screens(id: string): Array<{ id: string; name: string; path: string; seen: boolean }> {
    const root = this.deps.root(), change = readChange(root, id);
    const run = change.run ? this.deps.readRun(root, change.run) : null;
    const seen = new Set(change.seen ?? []);
    return (run?.targets ?? []).map((x) => ({ id: x.id, name: x.name, path: x.path, seen: seen.has(x.id) }));
  }

  /** 変わった画面を「見た」にする・戻す（人の印。AI の確認の結果は変えない）。その変更に無い画面は断る（外すのは残っていれば常にできる） */
  see(id: string, target: string, on: boolean): ReviewChangeView {
    const root = this.deps.root(), change = readChange(root, id);
    if (on && !this.screens(id).some((x) => x.id === target)) throw new Error(t('その画面はこの変更にありません'));
    const seen = new Set(change.seen ?? []);
    if (on) seen.add(target); else seen.delete(target);
    const saved = saveChange(root, { ...change, seen: [...seen] });
    this.deps.changed();
    return this.view(root, saved);
  }

  remove(id: string): void {
    const root = this.deps.root(), change = readChange(root, id);
    if (this.planning.has(change.id) || (change.run && (this.deps.owns(change.run) || this.turns.waiting(change.run)))) throw new Error(t('確かめている最中の変更は消せません。先に止めてください'));
    removeChange(root, id);
    fs.rmSync(path.join(changesDir(root), `${change.id}.summary.json`), { force: true });
    fs.rmSync(path.join(changesDir(root), assessFile(change.id)), { force: true });
    this.deps.changed();
  }
}

/** その変更の版の結果。無ければ前の版の一番新しい回を sameHead: false で。無ければ・読めなければ null */
function readCodeReview(change: ReviewChange): { record: CodeReviewRecord; sameHead: boolean } | null {
  try {
    const exact = readResult(change.root, change.url, change.head);
    if (exact) return { record: exact, sameHead: true };
    const latest = readResult(change.root, change.url);
    return latest ? { record: latest, sameHead: false } : null;
  } catch {
    return null; // git でないテスト先・置き場が読めない
  }
}
