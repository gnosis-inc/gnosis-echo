/** コードを入れられるまで待つ（wait = 残りの ms。0 で終わり）。待機中も中止・画面移動を確かめる。 */
export async function waitForTotp(
  wait: () => number, check: () => void,
  clock = { now: () => Date.now(), sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)) },
): Promise<void> {
  for (;;) {
    check();
    const remaining = wait();
    if (remaining <= 0) return;
    await clock.sleep(Math.min(remaining, 250));
  }
}
