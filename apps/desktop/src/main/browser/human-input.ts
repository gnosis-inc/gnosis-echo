/**
 * テストが動かしている echo のタブで、記録スクリプトから届いた手が「人の手」かを見分ける。
 *
 * テストの入力（Playwright → CDP の Input）もページには本物の入力として届くので、ページの側では見分けられない。
 * main で見える違いを使う（Electron 44 で確かめた）:
 * - キー: CDP の Input.dispatchKeyEvent では before-input-event が来ない。来たら人のキー
 * - マウス: CDP の Input.dispatchMouseEvent でも before-mouse-event が来る。中継がテストのマウスを通している間（aiInput）に
 *   来たものはテストの分、それ以外は人のマウス
 * - 文字の入力（Input.insertText）はどちらも来ない = テスト
 *
 * 手の種類ごとに、その手の元になる人の入力があったかで決める。人の入力 1 回は手 1 つにだけ数える。
 * - 押す系: 2 秒以内の人のマウス。テストのマウスが始まったら、まだ手になっていない人のマウスは捨てる
 *   （人が入力欄を押しただけ = 手にならない押下のすぐ後のテストの押下を、人の手にしない）
 * - 入力欄（fill）: 前の入力欄の手からあと、人が文字を打った。欄を離れたときに届くので猶予は長め
 * - キー（press）: 同じキーを人が 2 秒以内に押した（入力欄の Enter は fill と press が続けて届く。両方とも人の手）
 * electron に依存しない。
 */

/** 押す系・キーの手が届くまでの、人の入力からの猶予 */
export const HUMAN_POINTER_MS = 2_000;
/** 入力欄・選ぶ手が届くまでの猶予（欄を離れたときに届くので長め） */
export const HUMAN_FIELD_MS = 60_000;

/** 文字を打つキーのほかに、入力として数えるキー */
const EDIT_KEYS = new Set(['Backspace', 'Delete', 'Enter', 'Process']);
/** 修飾キーそのもの（押しただけでは何もしない） */
const MODIFIERS = new Set(['Shift', 'Control', 'Meta', 'Alt', 'CapsLock']);
const EITHER = new Set(['select', 'upload']);

export type KeyInput = { key: string; control?: boolean; meta?: boolean; alt?: boolean };

export class HumanInput {
  /** 中継がいま通しているテストのマウスの数 */
  private aiPointer = 0;
  /** まだ手になっていない人のマウスの時刻（0 = 無い） */
  private mouseAt = 0;
  /** 人が文字を打った時刻と、それより前の入力欄の手の時刻 */
  private typedAt = 0;
  private lastFill = 0;
  /** 人が押したキー（press と突き合わせる。古いものから落とす） */
  private keys: Array<{ key: string; at: number }> = [];

  /**
   * 中継がテストの入力を通した。pointer = マウス（通し始めた・終えた）。text = 文字・キー（通したら、人が打った印を捨てる。
   * 人が打ったあと欄を離れる前にテストが同じ欄を書き換えると、届く値はテストのもの）
   */
  aiInput(on: boolean, kind: 'pointer' | 'text' = 'pointer'): void {
    if (kind === 'text') {
      this.typedAt = 0;
      this.keys = [];
      return;
    }
    this.aiPointer = Math.max(0, this.aiPointer + (on ? 1 : -1));
    if (on) this.mouseAt = 0;
  }

  /** before-mouse-event の押した（回した・動かしただけは数えない。眺めているだけの人の手でテストの手を取り違えない）。人の手なら true */
  mouse(now = Date.now()): boolean {
    if (this.aiPointer !== 0) return false;
    this.mouseAt = now;
    return true;
  }

  /**
   * before-input-event のキー。文字を打つ・消す・確定するキーだけを「打った」に数える（Esc・矢印・⌘F で、
   * そのあとのテストの入力を人の手にしない）。press と突き合わせるのは修飾キーそのもの以外の全部
   */
  key(input: KeyInput, now = Date.now()): void {
    if (MODIFIERS.has(input.key)) return;
    this.keys = [...this.keys.filter((k) => now - k.at <= HUMAN_POINTER_MS), { key: input.key.toLowerCase(), at: now }];
    // 貼り付け・切り取りは打ったのと同じ（人が値を貼って直す）
    if ((input.control || input.meta) && !input.alt && ['v', 'x'].includes(input.key.toLowerCase())) {
      this.typedAt = now;
      return;
    }
    if (input.control || input.meta || input.alt) return;
    if (input.key.length !== 1 && !EDIT_KEYS.has(input.key)) return;
    this.typedAt = now;
  }

  /** 記録スクリプトから手が届いた。人の手なら true。press は押したキー（Control+Enter なら Enter で突き合わせる） */
  step(action: string, now = Date.now(), pressKey?: string): boolean {
    if (action === 'fill') {
      const typed = this.typedAt > this.lastFill && now - this.typedAt <= HUMAN_FIELD_MS;
      this.lastFill = now;
      return typed;
    }
    if (action === 'press') {
      const want = (pressKey ?? '').split('+').pop()?.toLowerCase() ?? '';
      const i = this.keys.findIndex((k) => k.key === want && now - k.at <= HUMAN_POINTER_MS);
      if (i < 0) return false;
      this.keys.splice(i, 1);
      return true;
    }
    if (EITHER.has(action)) {
      // 選択肢の窓・ファイルを選ぶ窓はマウスの通知が来ないので、猶予は長め。キーで選んでもよい
      const recent = this.mouseAt > 0 && now - this.mouseAt <= HUMAN_FIELD_MS;
      const typed = this.typedAt > this.lastFill && now - this.typedAt <= HUMAN_FIELD_MS;
      this.mouseAt = 0;
      this.lastFill = now;
      return recent || typed;
    }
    const recent = this.mouseAt > 0 && now - this.mouseAt <= HUMAN_POINTER_MS;
    this.mouseAt = 0;
    return recent;
  }
}
