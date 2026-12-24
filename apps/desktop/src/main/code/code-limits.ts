/** コードを動かす箱の上限と、worker との受け渡しの形（worker も main も読む。依存なし） */

export type CodeLimits = {
  /** 実行時間 */
  timeMs: number;
  /** 箱のメモリ */
  memoryBytes: number;
  /** 出力の合計 */
  outputBytes: number;
  /** 出力のファイルの数 */
  maxFiles: number;
  /** ログの文字数 */
  logChars: number;
};

export const DEFAULT_CODE_LIMITS: CodeLimits = {
  timeMs: 60_000,
  memoryBytes: 512 * 1024 * 1024,
  outputBytes: 200 * 1024 * 1024,
  maxFiles: 20,
  logChars: 20_000,
};

/** AI が延ばせる実行時間の上限 */
export const MAX_CODE_TIME_MS = 120_000;

/** 作れるファイルの名前（フォルダは作らない。拡張子は要る） */
export const CODE_FILE_NAME = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}\.[A-Za-z0-9]{1,10}$/;

export type CodeRunFile = { name: string; bytes: number; lines: number };

export type CodeFailReason = 'timeout' | 'memory' | 'output' | 'files' | 'name' | 'error';

export type CodeWorkerInput = { code: string; outDir: string; limits: CodeLimits };
export type CodeWorkerOutput = { files: CodeRunFile[]; log: string; logCut: boolean; error?: { reason: CodeFailReason; message: string } };
