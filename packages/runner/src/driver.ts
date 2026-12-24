import type { CaseResult, FlatTest, RunnerEvent, OpenConfig } from '@gnosis-echo/core';
import type { Page } from 'playwright';
import { t } from './i18n';

export type Emit = (event: RunnerEvent) => void;

/**
 * awaitUser ステップで親からの「続行」を待つ。page を渡すと、待っている間に親から届いた
 * 画面での操作（user:screen）をそのページに伝える。
 */
export type WaitForUser = (page?: Page) => Promise<void>;

/**
 * awaitUserInput ステップで親から値（2段階認証コード等）を受け取る。
 * 受け取った値は入力に使うだけで、イベント・記録には出さない。
 */
export type WaitForInput = (timeoutMs: number) => Promise<string>;

/** 人が「中止」を押したときに、待っていたステップの error に入る文。 */
export const CANCELLED_MESSAGE = t('人が中止しました');

export interface DriverArgs {
  /** テストノード1件ぶん。木の経路は core 側で平坦化済み（実行は常に独立・クリーン）。 */
  test: FlatTest;
  config: OpenConfig;
  /** runs/<runId>/<caseId>/ */
  outDir: string;
  /** upload ステップの file を解決する基準ディレクトリ（<project>/files/）。 */
  filesDir: string;
  /**
   * 保存済みログイン状態（Playwright storageState の JSON）。存在すれば
   * ブラウザコンテキストに読み込み、テストはログイン済みから始まる。
   * MFA 等で毎回の自動ログインができないサービス（example-app）への対応。
   */
  storageState?: string;
  /**
   * 人が見ている実行（デスクトップ）。失敗した時にログイン画面で止まっていたら
   * login:wall を出して終わり、親が人にログインを頼んでやり直す。
   */
  askLogin?: boolean;
  /**
   * 親が実況を映し、awaitUser の間の操作を user:screen で送ってくる（デスクトップ）。
   * 手動のステップがあってもブラウザの窓は開かない。
   */
  screen?: boolean;
  /** 実況の画面の写し（frame）を流すか。映す人のいない親（CLI）は false（無ければ流す） */
  live?: boolean;
  emit: Emit;
  waitForUser: WaitForUser;
  waitForInput: WaitForInput;
  /** 人が「中止」を押したか。true になったら残りのステップは走らせない。 */
  isCancelled?: () => boolean;
  /** 自動の打ち切りと人の中止を記録で区別する。 */
  cancellationReason?: () => string;
  /** 中止が来た瞬間に呼ばれる（進行中の操作を打ち切るためにページを閉じる等）。 */
  onCancel?: (handler: () => void) => void;
}

/**
 * 対象システム種別ごとの実行器。
 *
 * 制約では対象を Webアプリ / API / CLI / モバイル の4種としつつ
 * 「最初期はWebのみ」としている。実装はWebだけだが境界はここで切っておく。
 * これを後付けにすると Playwright 前提のコードが全体に染み出す。
 */
export interface TargetDriver {
  readonly kind: string;
  run(args: DriverArgs): Promise<CaseResult>;
}
