/**
 * gnosis-echo のデスクトップとサーバーの約束ごと。
 *
 * デスクトップ（このリポジトリ）は公開、gnosis が運営するサーバーは非公開の別リポジトリ。
 * 利用者が頑張れば自前のサーバーを作れるように、サーバーとの話し方はすべてここに書く。
 * デスクトップはここに無いことをサーバーに求めない。サーバーを変えるときは先にここを変える。
 * 適合テスト（check.ts）はどのサーバーにも当てられ、gnosis のサーバーもその CI で同じものを通す。
 *
 * 文章での説明は README.md。
 */
export * from './spec';
export { checkServer, type CheckOptions, type CheckResult } from './check';
export * from './code-review';
export type { CodeReviewCheckOptions } from './check-code-review';
export * from './mail';
export type { MailCheckOptions } from './check-mail';
export * from './ai';
export type { AiCheckOptions } from './check-ai';
