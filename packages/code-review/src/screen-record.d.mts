/** 画面での確かめの記録（screen.mjs）。echo の「変更を開く」画面が読む（#1271） */
export type ScreenFrame = {
  action: string;
  describe: string;
  status: 'passed' | 'failed' | 'skipped';
  by?: 'ai' | 'human';
  why?: string;
  error?: string;
  target?: { x: number; y: number; w: number; h: number };
  /** 共有の ref の shots/ の下のスクショの名前 */
  shot?: string;
  /** その手のときに開いていた画面（origin と path だけ） */
  url?: string;
  /** その手のときの画面の名前（遷移図の画面名・見出し・題・path。URL の変わらないアプリでも辿れるように） */
  screen?: string;
};
/** AI の振り返り。審判は AI が終えたときの最後の画面を見て判断する。stuck.hand は AI の手の何手目（0 始まり） */
export type ScreenReview = {
  verdict?: { ok: boolean; reason: string };
  impression?: string;
  stuck?: Array<{ hand: number; kind: string; note: string; screen?: string }>;
  path?: string[];
};
export type ScreenItem = {
  change: string;
  result: 'done' | 'not-done' | 'not-judged';
  note: string;
  project?: string;
  offScreen?: true;
  /** AI が確かめるのに要る前提を画面で作れないと答えた（判断できなかった。マージは止めない） */
  cannotSetUp?: true;
  tested?: true;
  tests?: string[];
  story?: { frames: ScreenFrame[] } & ScreenReview;
};
export type ScreenRecord = { version: 1; url: string; head: string; at: string; projects: string[]; items: ScreenItem[] };
export function screenFile(head: string): string;
export function validScreen(record: unknown): record is ScreenRecord;
