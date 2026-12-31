import type { Page } from 'playwright';
import type { LoginInput } from '@gnosis-echo/core';

/** ページごとの移動（nav）の通し番号。戻るの見張りが古くなったことを知るため */
const navSeq = new WeakMap<Page, number>();

/**
 * アプリに映した画面での操作を、ランナーのブラウザのページに伝える（相談中・手動のステップ）。
 * 値（パスワードを含む）はページに渡すだけで、ログにもイベントにも出さない。
 */
export async function applyInput(page: Page, input: LoginInput, fallback: { width: number; height: number }) {
  const vp = page.viewportSize() ?? fallback;
  const at = (x: number, y: number) =>
    [Math.round(Math.min(1, Math.max(0, x)) * vp.width), Math.round(Math.min(1, Math.max(0, y)) * vp.height)] as const;
  switch (input.kind) {
    case 'mouse': {
      const [x, y] = at(input.x, input.y);
      await page.mouse.move(x, y);
      if (input.event === 'down') await page.mouse.down({ button: input.button, clickCount: input.clickCount });
      if (input.event === 'up') await page.mouse.up({ button: input.button, clickCount: input.clickCount });
      return;
    }
    case 'wheel': {
      const [x, y] = at(input.x, input.y);
      await page.mouse.move(x, y);
      await page.mouse.wheel(input.dx, input.dy);
      return;
    }
    case 'key':
      if (input.event === 'up') {
        await page.keyboard.up(input.key).catch(() => undefined);
        return;
      }
      try {
        await page.keyboard.down(input.key);
      } catch {
        // 配列に無い文字（記号・他言語の文字）はキーとしては押せないので、文字として入れる
        if ([...input.key].length === 1) await page.keyboard.insertText(input.key);
      }
      return;
    case 'text':
      await page.keyboard.insertText(input.text);
      return;
    case 'nav': {
      // 読み込みの終わりは待たない（待つと後ろに並んだ操作が止まる）。戻れない時（履歴が無い）は何もしない
      const opts = { timeout: 30_000, waitUntil: 'commit' as const };
      // この移動の通し番号。戻るの見張りは、その間に別の移動が始まっていたら何もしない（goForward が二重に走らない）
      const seq = (navSeq.get(page) ?? 0) + 1;
      navSeq.set(page, seq);
      if (input.action === 'back') {
        const from = page.url();
        // goBack が終わったか（終わらない＝通知が来ないこともあるので、見張りの終わりは別に決める）
        let settled = false;
        void page
          .goBack(opts)
          .catch(() => undefined)
          .finally(() => {
            settled = true;
          });
        // 開いた時の空ページ（about:blank）まで戻ると真っ白になるので、最初の画面に留める。
        // Playwright の「着いた」通知（goBack の完了・waitForURL）は about:blank への履歴の移動で来ないことがあるので、
        // ページの location を直接見て、about:blank なら history.forward() で戻す（どちらも通知に頼らない）。
        // 見張るのは、goBack が終わってから少しの間まで（移動が遅くても着くまで待つ）。終わらなければ 10 秒で諦める
        void (async () => {
          const hardDeadline = Date.now() + 10_000;
          let graceUntil: number | null = null;
          while (Date.now() < hardDeadline) {
            await new Promise((r) => setTimeout(r, 50));
            // その間に別の移動が始まっていたら、そちらに任せる
            if (navSeq.get(page) !== seq) return;
            if (settled && graceUntil === null) graceUntil = Date.now() + 500;
            if (graceUntil !== null && Date.now() > graceUntil) return;
            let href: string;
            try {
              href = String(await page.evaluate('location.href'));
            } catch {
              continue; // 移動の最中（実行コンテキストが入れ替わる）
            }
            // 場所を読んでいる間に別の移動が始まっていたら、ここでも手を出さない
            if (navSeq.get(page) !== seq) return;
            if (href === 'about:blank') {
              await page.evaluate('history.forward()').catch(() => undefined);
              return;
            }
            if (href !== from) return; // 前の画面に着いた
          }
        })();
        return;
      }
      void (input.action === 'forward' ? page.goForward(opts) : page.reload(opts)).catch(() => undefined);
      return;
    }
  }
}
