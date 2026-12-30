import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { FocusHold, type HoldPage } from './focus-hold.ts';

const TARGETS = [
  { targetId: 'kid', parentId: 'page', url: 'https://kid.example/' },
  { targetId: 'grandkid', parentId: 'kid', url: 'https://menu.example/' },
  { targetId: 'other-tab', parentId: 'other', url: 'https://menu.example/' },
];

function fakePage(o: { attachFails?: boolean; frame?: string } = {}) {
  const s = { attached: false, destroyed: false, sent: [] as string[] };
  const mainFrame = { url: 'https://page.example/' };
  const page = {
    isDestroyed: () => s.destroyed,
    mainFrame,
    focusedFrame: o.frame ? { url: o.frame } : mainFrame,
    debugger: {
      isAttached: () => s.attached,
      attach: () => {
        if (o.attachFails) throw new Error('already attached');
        s.attached = true;
      },
      sendCommand: async (method: string, p: Record<string, unknown> = {}, session?: string) => {
        if (method === 'Target.getTargetInfo') return { targetInfo: { targetId: 'page', url: mainFrame.url } };
        if (method === 'Target.getTargets') return { targetInfos: TARGETS };
        if (method === 'Target.attachToTarget') {
          s.sent.push(`attach ${p.targetId}`);
          return { sessionId: `s-${p.targetId}` };
        }
        if (method === 'Target.detachFromTarget') s.sent.push(`detach ${p.sessionId}`);
        else s.sent.push(`${p.enabled ? 'on' : 'off'} ${session ?? 'page'}`);
        return {};
      },
    },
  } as unknown as HoldPage;
  return { s, page };
}

test('始めてからやめるまでの間だけ、焦点が外れたことを伝えない', () => {
  const { s, page } = fakePage();
  const hold = new FocusHold();
  hold.start(page);
  hold.start(page);
  assert.deepEqual(s.sent, ['on page'], '同じページに二度は送らない');
  hold.stop();
  hold.stop();
  assert.deepEqual(s.sent, ['on page', 'off page']);
});

test('別のページで始めたら、前のページは元に戻す', () => {
  const a = fakePage();
  const b = fakePage();
  const hold = new FocusHold();
  hold.start(a.page);
  hold.start(b.page);
  assert.deepEqual(a.s.sent, ['on page', 'off page']);
  hold.start(null);
  assert.deepEqual(b.s.sent, ['on page', 'off page'], '焦点のあるページが無ければ、やめるだけ');
});

test('焦点が別のサイトの iframe にあれば、そこにも伝えない（ほかのタブの同じ iframe には触らない）', async () => {
  const { s, page } = fakePage({ frame: 'https://menu.example/' });
  const hold = new FocusHold();
  hold.start(page);
  await sleep(5);
  assert.deepEqual(s.sent, ['on page', 'attach grandkid', 'on s-grandkid']);
  hold.stop();
  assert.deepEqual(s.sent.slice(3), ['off page', 'off s-grandkid', 'detach s-grandkid']);
});

test('iframe につないでいる間にやめたら、つないだものを残さない', async () => {
  const { s, page } = fakePage({ frame: 'https://kid.example/' });
  const send = page.debugger.sendCommand;
  const hold = new FocusHold();
  page.debugger.sendCommand = async (m, p, id) => {
    const r = await send(m, p, id);
    if (m === 'Target.attachToTarget') hold.stop();
    return r;
  };
  hold.start(page);
  await sleep(5);
  assert.deepEqual(s.sent, ['on page', 'attach kid', 'off page', 'off s-kid', 'detach s-kid']);
});

test('閉じたページ・つなげないページでも投げない', async () => {
  const closed = fakePage();
  const hold = new FocusHold();
  hold.start(closed.page);
  closed.s.destroyed = true;
  hold.stop();
  assert.deepEqual(closed.s.sent, ['on page']);
  const busy = fakePage({ attachFails: true });
  hold.start(busy.page);
  await sleep(5);
  hold.stop();
  assert.deepEqual(busy.s.sent, []);
});
