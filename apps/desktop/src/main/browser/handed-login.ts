/**
 * 保存したログインのコードの欄を人に渡したあと（handed）の見立て。Electron に触らない純粋な部分だけ。
 */

/**
 * コードの入力待ちの間、ログイン画面でなく対象のログインの印もあるときに「ログインできた」と見てよいか。
 * - field: 渡したコードの欄がいまのページにあるか（null = 探せない）。あるうち・探せないうちは待つ
 * - seen: 渡したあと、そのコードの欄をページで一度でも見たか。見てから消えたなら、人がコードを入れて先へ進んだ
 * - before / now: 渡したときといまのログインの印（Cookie・localStorage・IndexedDB）。欄を見ていなくても、印が変わっていれば進んだ
 *   （欄を見ないまま消えていて印も同じなら、パスワードを送った直後の途中の画面かもしれないので待つ）
 */
export function handedLoginDone(o: { field: boolean | null; seen: boolean; before: string | null; now: string | null }): boolean {
  if (o.field !== false) return false;
  if (o.seen) return true;
  return o.before !== null && o.now !== null && o.now !== o.before;
}

/**
 * コードの入力待ちの間に、渡したサイトの最初のログイン画面へ戻されたか（待ちをやめて、また流してよいか）。
 * - field / onLogin: コードの画面そのものがログイン画面に見えるサイト（URL に login の語・パスワード欄が残る）もあるので、
 *   見えているコードの欄が無く（false）、いまログイン画面のときだけ
 * - seen: 欄を一度も見ていなければ、パスワードを送った直後の途中の画面かもしれないので待つ
 * - start: 最初のログインの欄（パスワード・ユーザー名だけの画面）が見えるか。コードを送ったあと欄を隠して確かめている途中の画面（URL は login のまま）では流し直さない
 */
export function handedBounced(o: { field: boolean | null; seen: boolean; onLogin: boolean | null; start: boolean | null }): boolean {
  return o.field === false && o.seen && o.onLogin === true && o.start === true;
}
