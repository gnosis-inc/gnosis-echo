/**
 * 初回起動の状態（規約への同意・宣誓・URL ごとの確認・「あなたについて」（アンケートとサインアップ）・推奨設定を入れたか）。
 *
 * settings.json とは別ファイル（userData/onboarding.json）にするのは、identity.json と同じく
 * アプリと CLI が同じものを読み書きするため（CLI の accept-terms も同じ記録を残す）。
 * 本文は packages/core/legal/*.md。版は日付＋任意の改訂番号（例: 2026-10-27.1）。版を上げたら下の定数も上げる（core のテストが突き合わせる）。
 */
import { t } from './i18n';
import fs from 'node:fs';
import path from 'node:path';

/** 利用規約の版。上げると全員にもう一度同意を求める。 */
export const TERMS_VERSION = '2026-10-27.1';
/** プライバシーポリシーの版。上げても同意は取り直さず、お知らせだけ出す。 */
export const PRIVACY_VERSION = '2026-11-04';
export const TERMS_URL = 'https://gnosis-echo.com/terms/';
export const PRIVACY_URL = 'https://gnosis-echo.com/privacy/';
/** 運営会社（合同会社gnosis）のサイト */
export const COMPANY_URL = 'https://www.gnosis-tech.net/';

/** 画面から開ける本文・会社のサイト。画面は種類だけを渡し、URL は渡さない（知らない種類は規約） */
export const legalUrl = (which: unknown): string => (which === 'privacy' ? PRIVACY_URL : which === 'company' ? COMPANY_URL : TERMS_URL);

export const ONBOARDING_FILE = 'onboarding.json';

/** どこで使うか（推奨設定の質問）。 */
export type UsePlace = 'personal' | 'work' | 'restricted';

export type OnboardingState = {
  terms?: {
    version: string;
    privacyVersion: string;
    acceptedAt: string;
    /** 自分が管理しているか、検証する権限を持つサービスだけを検証する、と宣誓した */
    pledge: true;
    via: 'app' | 'cli';
  };
  /** お知らせを見たプライバシーポリシーの版（同意の後に改定されたもの） */
  privacySeen?: string;
  /** 「検証する権限があります」を確かめたオリジン（scheme + host + port） */
  origins?: string[];
  /** 「あなたについて」（アンケートとサインアップの案内）を済ませた。surveySent は答えを受け口に送ったか */
  aboutDoneAt?: string;
  surveySent?: boolean;
  /** 推奨設定（PC を見て決めた値）を入れた。画面では聞かず、規約に同意したときに黙って入れる */
  setupDoneAt?: string;
  /** はじめるページ（gnosis-echo.com/start/）をテスト先「gnosis-echo」として作って開いた。初回起動の後に 1 回だけ */
  tryOpenedAt?: string;
  /** チュートリアル（試すページを開いている間の帯と印）を最後まで進めたか飛ばした。新しく入れた人だけに出す */
  tutorialEndedAt?: string;
};

export function readOnboarding(userDataDir: string): OnboardingState {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(userDataDir, ONBOARDING_FILE), 'utf8')) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as OnboardingState) : {};
  } catch {
    return {};
  }
}

export function onboardingExists(userDataDir: string): boolean {
  return fs.existsSync(path.join(userDataDir, ONBOARDING_FILE));
}

export function writeOnboarding(userDataDir: string, patch: Partial<OnboardingState>): OnboardingState {
  const next = { ...readOnboarding(userDataDir), ...patch };
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.writeFileSync(path.join(userDataDir, ONBOARDING_FILE), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

/** 今の版の利用規約に同意済みか。 */
export function termsAccepted(s: OnboardingState): boolean {
  return s.terms?.version === TERMS_VERSION && s.terms.pledge === true;
}

/** 同意した後にプライバシーポリシーが改定され、まだお知らせを見ていない。 */
export function privacyUpdated(s: OnboardingState): boolean {
  if (!termsAccepted(s)) return false;
  return (s.privacySeen ?? s.terms!.privacyVersion) !== PRIVACY_VERSION;
}

export function acceptTerms(userDataDir: string, via: 'app' | 'cli', now = new Date()): OnboardingState {
  return writeOnboarding(userDataDir, {
    terms: { version: TERMS_VERSION, privacyVersion: PRIVACY_VERSION, acceptedAt: now.toISOString(), pledge: true, via },
    privacySeen: PRIVACY_VERSION,
  });
}

/**
 * echo の機能を一通り触る試すページ（apps/site の /try/）。はじめるページから進む。
 * 自社のページなので、オリジンは規約に同意したときに確認済みにする（テスト先にしても聞かない）
 */
export const TRY_PAGE_ORIGIN = 'https://gnosis-echo.com';
export const tryPageUrl = (lang: 'ja' | 'en'): string => `${TRY_PAGE_ORIGIN}${lang === 'en' ? '/en' : ''}/try/`;

/** はじめるページ（apps/site の /start/）。つなぐもの → 触ってみる（試すページ）→ 自分のサービス、の順に案内する。初回起動の後に開く */
export const startPageUrl = (lang: 'ja' | 'en'): string => `${TRY_PAGE_ORIGIN}${lang === 'en' ? '/en' : ''}/start/`;

/** 初回起動で次に見せる画面。null ならいつもの起動。 */
export type OnboardingStep = 'terms' | 'telemetry';

export function onboardingStep(s: OnboardingState): OnboardingStep | null {
  return pendingSteps(s)[0] ?? null;
}

/**
 * 済んでいない段を、出す順に。開いたらすぐ使えるよう、聞くのは規約と任意の利用状況送信だけ。
 * askTelemetry は送信への同意が未回答か（答えは settings.json にあるので呼ぶ側が見る）。既に使っている人にも聞く
 */
export function pendingSteps(s: OnboardingState, opts: { askTelemetry?: boolean } = {}): OnboardingStep[] {
  const out: OnboardingStep[] = [];
  if (!termsAccepted(s)) out.push('terms');
  if (opts.askTelemetry) out.push('telemetry');
  return out;
}

/** URL のオリジン。http(s) 以外・読めないものは null。 */
export function originOf(url: string): string | null {
  try {
    const u = new URL(url.trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
  } catch {
    return null;
  }
}

/** 手元のこの PC で動いているサーバー（localhost・127.x・::1）。自分で立ち上げたものなので権限は聞かない */
export function isLoopbackOrigin(origin: string): boolean {
  const host = new URL(origin).hostname;
  return host === 'localhost' || host.endsWith('.localhost') || /^127(\.\d{1,3}){3}$/.test(host) || host === '[::1]';
}

/** その URL のオリジンを「検証する権限があります」と確かめ済みか。URL が空・読めないもの、手元のサーバーは聞かない。 */
export function originConfirmed(s: OnboardingState, url: string): boolean {
  const o = originOf(url);
  return o === null || isLoopbackOrigin(o) || (s.origins ?? []).includes(o);
}

/** 確かめたオリジンを足す。 */
export function confirmOrigins(userDataDir: string, urls: string[]): OnboardingState {
  const current = readOnboarding(userDataDir);
  const set = new Set(current.origins ?? []);
  for (const u of urls) {
    const o = originOf(u);
    if (o) set.add(o);
  }
  if (set.size === (current.origins ?? []).length) return current;
  return writeOnboarding(userDataDir, { origins: [...set].sort() });
}

/** 確かめていない URL を断るときの文（main・CLI で同じ文を出す）。 */
export const ORIGIN_NOT_CONFIRMED = t('このサービスを検証する権限があるか、まだ確かめていません');
