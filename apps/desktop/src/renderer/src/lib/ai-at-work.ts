/**
 * 見えているタブを AI が動かしている間、ページの外側に枠と「AI が操作しています」の札を出す（#1517）。
 * どの AI がどのタブを動かしているかは、左の欄「AI」の行と同じ配列から引く（左の欄と札を食い違わせない）。
 */

/** 左の欄の AI の行のうち、ここで使うところ */
export type AiWorkRow = {
  id: string;
  running: boolean;
  /** 人の手を待っている（その間は人が触る番なので札を出さない） */
  waiting?: boolean;
  now: string;
  /** echo のタブで動いているならそのタブ */
  tabId?: string;
  /** テストの実行（札の言葉を「テストが操作しています」にする） */
  run?: boolean;
  /**
   * 会話の AI・CLI がいま何をしているか（act = 手を起こしている・read = 画面を読んでいる・think = 手と手の間で考えている）。
   * 無ければ区別しない（テスト・探検・仕事の行）
   */
  doing?: AiDoing;
  /** 止める口（無ければ札に止めるを出さない） */
  halt?: (() => void) | null;
};

export type AiDoing = 'act' | 'read' | 'think';
export type AiAtWork = { run: boolean; now: string; doing?: AiDoing; halt: (() => void) | null };

/** 会話の AI・CLI が見えているタブを動かしているときの行の id（タブを指さないときは、ペイン A の見えているタブが相手） */
export const PAGE_AI_ROW = 'page';
/** 並んで動くと複数になるので、行の id は「page:だれ:タブ」 */
export const isPageAiRow = (id: string): boolean => id === PAGE_AI_ROW || id.startsWith(`${PAGE_AI_ROW}:`);

/**
 * このタブを今 AI が動かしているか。tab.ai = タブを借りている AI の行（テスト・探検・仕事）。
 * visibleOfA = このタブがペイン A の見えているタブ（タブを指さない会話の AI・CLI の相手）
 */
export function aiAtWork(tab: { id: string; ai?: string } | null | undefined, rows: readonly AiWorkRow[], visibleOfA: boolean): AiAtWork | null {
  if (!tab) return null;
  const row = rows.find(
    (x) => x.running && !x.waiting && (x.tabId === tab.id || (tab.ai !== undefined && x.id === tab.ai) || (isPageAiRow(x.id) && !x.tabId && visibleOfA)),
  );
  return row ? { run: Boolean(row.run), now: row.now, ...(row.doing ? { doing: row.doing } : {}), halt: row.halt ?? null } : null;
}
