/**
 * AI まわり: AI の呼び出し（Claude・OpenAI・Azure・互換・ChatGPT プラン）、指示文（システムプロンプト）、
 * テストの実行中の判断（expectAi・時間切れの延長・タスクの節・失敗の判定）。electron に依存しない。
 * アプリ（main）と CLI の両方から使う（CLI はアプリ無しで回すとき。設計: Notion「アプリ無しで回す: echo の鍵 1 本で秘密を取る」）
 */
export * from './ai-provider.ts';
export * from './ai-attachments.ts';
export * from './ai-claude.ts';
export * from './ai-openai.ts';
export * from './ai-chat-completions.ts';
export * from './ai-agent.ts';
export * from './chatgpt-plan-protocol.ts';
export * from './chatgpt-plan.ts';
export * from './ai-cloud.ts';
export * from './ai-google-aws.ts';
export * from './ai-connections.ts';
export * from './ai-fallback.ts';
export * from './ai-history.ts';
export * from './echo-ai.ts';
export * from './ai-key-seal.ts';
export * from './system-prompts.ts';
export * from './system-prompt-messages.ts';
export * from './check-judge.ts';
export * from './progress-judge.ts';
export * from './failure-diagnosis.ts';
export * from './limits.ts';
export { t as aiT, AI_PARTS, type Lang } from './i18n.ts';
