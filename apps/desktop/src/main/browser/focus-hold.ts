import type { WebContents } from 'electron';

/** 焦点を持たせたままにするページ（WebContents のうち使う所だけ） */
export type HoldPage = Pick<WebContents, 'isDestroyed'> & {
  readonly focusedFrame: { url: string } | null;
  readonly mainFrame: { url: string };
  debugger: Pick<WebContents['debugger'], 'isAttached' | 'attach' | 'sendCommand'>;
};

type Target = { targetId: string; parentId?: string; url: string };

/**
 * 右上の「Issue」に重ねてから写し終えるまで、ページに焦点が外れたことを伝えない（#1664）。
 * 伝わると、開いていたメニューなどをページが閉じてしまい、写しに残らない。
 * ずっと伝えないと、焦点が外れたときのページの動き（下書きの保存など）を試せなくなるので、この間だけにする
 */
export class FocusHold {
  private held: { page: HoldPage; frames: string[] } | null = null;

  /** 焦点のあるページを渡す（無ければ null。焦点の無いページに使うと、逆に焦点が来たと伝わってしまう） */
  start(page: HoldPage | null): void {
    if (page && page === this.held?.page) return;
    this.stop();
    if (!page || page.isDestroyed()) return;
    const held = { page, frames: [] };
    this.held = held;
    // 効かなくても（つなげないページなど）、いまの見た目のまま写せる
    void this.hold(held).catch(() => undefined);
  }

  /** やめる。焦点が外れたままなら、ここでページに伝わる */
  stop(): void {
    const held = this.held;
    this.held = null;
    // つなぎが切れていれば、伝えない設定も一緒に消えている
    if (!held || held.page.isDestroyed() || !held.page.debugger.isAttached()) return;
    this.send(held.page, false);
    for (const id of held.frames) this.release(held.page, id);
  }

  private async hold(held: { page: HoldPage; frames: string[] }): Promise<void> {
    const { page } = held;
    const dbg = page.debugger;
    if (!dbg.isAttached()) dbg.attach('1.3');
    this.send(page, true);
    // 別のサイトの iframe は別のプロセスにあり、ページへの命令が届かない。焦点のある iframe には別に送る
    const frame = page.focusedFrame;
    if (!frame || frame === page.mainFrame) return;
    const { targetInfo } = (await dbg.sendCommand('Target.getTargetInfo')) as { targetInfo: Target };
    const { targetInfos } = (await dbg.sendCommand('Target.getTargets', { filter: [{ type: 'iframe' }] })) as { targetInfos: Target[] };
    const byId = new Map(targetInfos.map((x) => [x.targetId, x]));
    // ほかのタブにある同じ URL の iframe は選ばない
    const inPage = (x: Target | undefined): boolean => Boolean(x?.parentId) && (x!.parentId === targetInfo.targetId || inPage(byId.get(x!.parentId!)));
    for (const { targetId } of targetInfos.filter((x) => x.url === frame.url && inPage(x))) {
      if (this.held !== held) return;
      const { sessionId } = (await dbg.sendCommand('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
      // つないでいる間にやめていたら、すぐ外す
      if (this.held !== held) return this.release(page, sessionId);
      held.frames.push(sessionId);
      this.send(page, true, sessionId);
    }
  }

  private send(page: HoldPage, enabled: boolean, sessionId?: string): void {
    void page.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled }, sessionId).catch(() => undefined);
  }

  private release(page: HoldPage, sessionId: string): void {
    if (page.isDestroyed() || !page.debugger.isAttached()) return;
    this.send(page, false, sessionId);
    void page.debugger.sendCommand('Target.detachFromTarget', { sessionId }).catch(() => undefined);
  }
}
