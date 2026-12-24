import { t } from '../i18n.ts';
import fs from 'node:fs';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  PRIVACY_VERSION,
  TRY_PAGE_ORIGIN,
  TERMS_VERSION,
  acceptTerms,
  cleanSurvey,
  confirmOrigins,
  onboardingExists,
  originConfirmed,
  pendingSteps,
  privacyUpdated,
  readOnboarding,
  recommendSetup,
  termsAccepted,
  writeOnboarding,
  type MachineInfo,
  type OnboardingStep,
  type RecommendedSetup,
  type SurveyAnswers,
} from '@gnosis-echo/core';

const run = promisify(execFile);

// ---- 初回起動（規約と宣誓・任意の利用状況送信 → お試し）と URL ごとの確認 ----
// 開いたらすぐブラウザを使えるよう、新規の人は同じ画面で選べる。推奨設定は PC を見て黙って入れ（設定で変えられる）、
// AI の接続は初めて AI を使うときに聞く。状態は userData/onboarding.json（core の agreement.ts。CLI と共有）。

export type OnboardingView = {
  step: OnboardingStep | null;
  /** 残っている段（画面の「1 / 2」用）。最初に出した段の数を画面が覚えておく */
  pending: OnboardingStep[];
  termsVersion: string;
  privacyVersion: string;
  /** 同意の後にプライバシーポリシーが改定された（お知らせを出す） */
  privacyUpdated: boolean;
  /** チュートリアルを出すか（新しく入れた人で、まだ終えても飛ばしてもいない）。帯は試すページを見ている間だけ */
  tutorial: boolean;
};

export type OnboardingDeps = {
  userData: string;
  /** 既に使っている人か（前回のプロジェクト・最近のプロジェクトがある） */
  existingUser: () => boolean;
  /** 既に使っている人が開いていた対象の URL（更新の後で止めないよう確認済みにする） */
  knownUrls: () => string[];
  /** 利用状況の送信への同意を聞くか（未回答で、送信先があるとき） */
  askTelemetry: () => boolean;
  /** アンケートの答えを受け口へ送る（届かなければ投げる） */
  sendSurvey: (answers: SurveyAnswers) => Promise<void>;
  /** PC を見て決めた推奨値を入れる（同時に走らせる数・記録の上限・名前） */
  applySetup: (s: RecommendedSetup) => Promise<void>;
};

export class Onboarding {
  private readonly deps: OnboardingDeps;
  constructor(deps: OnboardingDeps) {
    this.deps = deps;
  }

  /**
   * 起動時に 1 回。onboarding.json が無いのに使っていた形跡がある人（この機能より前からの利用者）は、
   * 推奨設定を入れた扱いにし（今の設定を変えない）、開いていた対象は確認済みにする。試すページもチュートリアルも出さない。
   * 規約への同意記録があり、既にテスト先を持つ人にも出さない。初回の途中終了なら再開する
   */
  migrate(): void {
    const now = new Date().toISOString();
    if (onboardingExists(this.deps.userData)) {
      const s = readOnboarding(this.deps.userData);
      if (s.terms && !s.tryOpenedAt && this.deps.existingUser()) writeOnboarding(this.deps.userData, { tryOpenedAt: now, tutorialEndedAt: now });
      return;
    }
    if (!this.deps.existingUser()) return;
    writeOnboarding(this.deps.userData, { setupDoneAt: now, tryOpenedAt: now, tutorialEndedAt: now });
    confirmOrigins(this.deps.userData, this.deps.knownUrls());
  }

  view(): OnboardingView {
    const s = readOnboarding(this.deps.userData);
    const pending = pendingSteps(s, { askTelemetry: this.deps.askTelemetry() });
    return { step: pending[0] ?? null, pending, termsVersion: TERMS_VERSION, privacyVersion: PRIVACY_VERSION, privacyUpdated: privacyUpdated(s), tutorial: termsAccepted(s) && !s.tutorialEndedAt };
  }

  /** 規約に同意して宣誓した（両方のチェックが入っていないと断る）。初めての人には推奨設定をここで黙って入れる */
  async accept(agreed: boolean, pledge: boolean): Promise<OnboardingView> {
    if (!agreed || !pledge) throw new Error(t('利用規約への同意と、検証する権限の確認の両方が必要です'));
    acceptTerms(this.deps.userData, 'app');
    confirmOrigins(this.deps.userData, [TRY_PAGE_ORIGIN]);
    if (!readOnboarding(this.deps.userData).setupDoneAt) {
      try {
        await this.deps.applySetup(recommendSetup('personal', await machineInfo(this.deps.userData)));
      } catch {
        // 入れられなくても始められる（設定から変えられる）
      }
      writeOnboarding(this.deps.userData, { setupDoneAt: new Date().toISOString() });
    }
    return this.view();
  }

  /** 規約がまだか。更新の確認は同意が済むまで始めない */
  pendingBeforeUpdates(): boolean {
    return this.view().step === 'terms';
  }

  /**
   * 「あなたについて」を済ませる。答えが 1 つでもあれば受け口へ送る（届かなければ投げ、済ませない）。
   * null は答えずに進む。サインアップは同じ画面のボタンで別に進む（ここでは見ない）
   */
  async finishAbout(answers: unknown): Promise<OnboardingView> {
    const cleaned = answers === null ? null : cleanSurvey(answers);
    if (cleaned) await this.deps.sendSurvey(cleaned);
    writeOnboarding(this.deps.userData, { aboutDoneAt: new Date().toISOString(), surveySent: cleaned !== null });
    return this.view();
  }

  /**
   * 初回起動を終えたときに 1 回。規約が済んでいて、まだ試すページを開いていなければ true を返して印を付ける。
   * 呼んだ側が試すページをテスト先「gnosis-echo」として作って開く（消しても二度とは作らない。ヘルプから作り直せる）
   */
  takeTryTarget(): boolean {
    const s = readOnboarding(this.deps.userData);
    if (!termsAccepted(s) || s.tryOpenedAt) return false;
    writeOnboarding(this.deps.userData, { tryOpenedAt: new Date().toISOString() });
    return true;
  }

  /** チュートリアルを最後まで進めた・飛ばした。二度とは出さない（ヘルプの「echo を試す」でまた出せる） */
  endTutorial(): OnboardingView {
    writeOnboarding(this.deps.userData, { tutorialEndedAt: new Date().toISOString() });
    return this.view();
  }

  /** ヘルプの「echo を試す」。終えた・飛ばしたチュートリアルをもう一度出す */
  restartTutorial(): void {
    writeOnboarding(this.deps.userData, { tutorialEndedAt: undefined });
  }

  privacySeen(): OnboardingView {
    writeOnboarding(this.deps.userData, { privacySeen: PRIVACY_VERSION });
    return this.view();
  }

  originConfirmed(url: string): boolean {
    return originConfirmed(readOnboarding(this.deps.userData), url);
  }

  /** 対象に自分から触ってよいか（規約に同意済みで、その URL のオリジンを確かめてある）。裏の探検の前に見る */
  allowsTarget(url: string): boolean {
    const s = readOnboarding(this.deps.userData);
    return termsAccepted(s) && originConfirmed(s, url);
  }

  confirmOrigin(url: string): void {
    confirmOrigins(this.deps.userData, [url]);
  }
}

async function machineInfo(userData: string): Promise<MachineInfo> {
  let freeMB: number | undefined;
  try {
    const st = fs.statfsSync(userData);
    freeMB = Math.floor((st.bavail * st.bsize) / 2 ** 20);
  } catch {
    /* 測れなければ既定 */
  }
  let gitName: string | undefined;
  try {
    const { stdout } = await run('git', ['config', '--global', 'user.name'], { timeout: 3000 });
    gitName = stdout.trim() || undefined;
  } catch {
    /* git が無い・未設定 */
  }
  return { cpus: os.cpus().length, memGB: os.totalmem() / 2 ** 30, freeMB, gitName };
}
