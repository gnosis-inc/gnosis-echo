import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BrowserState } from '../browser/browser-host.ts';
import { besideTabs, type TabPlace } from './beside-tabs.ts';

/** AI の確認が、始めのタブのほかにタブを開いて切り替える（#1797） */
function setup() {
  const pages = new Map<string, { url: string; loading: boolean }>([['t1', { url: 'https://app.test/b', loading: false }], ['human', { url: 'https://app.test/', loading: false }]]);
  const place: TabPlace = { tab: 't1', at: 't1', extra: [] };
  const closed: string[] = [];
  let n = 1, land: (url: string) => string = (url) => url;
  const tabs = besideTabs<TabPlace>({
    first: () => { if (!pages.has('t1')) throw new Error('first closed'); return place; },
    current: () => place,
    tabState: (id) => { const p = pages.get(id); return p ? ({ ...p, title: id } as BrowserState) : null; },
    problem: (_p, _tab, state) => (state.url.startsWith('https://app.test/') ? null : 'outside'),
    refuse: (_p, url) => (url.startsWith('https://app.test/') ? null : 'refused'),
    openBeside: (_tab, url) => {
      const id = `t${++n}`;
      pages.set(id, { url: '', loading: true });
      setTimeout(() => { if (pages.has(id)) pages.set(id, { url: land(url), loading: false }); }, 20);
      return id;
    },
    close: (id) => { closed.push(id); pages.delete(id); },
  });
  return { tabs, place, pages, closed, landOn: (url: string) => { land = () => url; } };
}
const go = () => false;

test('別のタブを開くと移り、始めのタブに戻れる。人のタブは一覧に出ず、選べない', async () => {
  const { tabs, closed } = setup();
  assert.equal(await tabs.open('https://app.test/a', go), null);
  assert.equal(tabs.at(), 't2');
  assert.deepEqual(tabs.list().map((x) => [x.id, x.url, x.first, x.current]), [['t1', 'https://app.test/b', true, false], ['t2', 'https://app.test/a', false, true]]);
  assert.match(tabs.use('human') ?? '', /ありません/);
  assert.equal(tabs.use('t1'), null);
  assert.equal(tabs.at(), 't1');
  tabs.end();
  assert.deepEqual(closed, ['t2'], '始めのタブは閉じない');
  assert.equal(tabs.list().length, 1);
});

test('テスト先の外は開かず、開いた後に外へ飛ばされたタブは閉じて、始めのタブのまま続ける', async () => {
  const { tabs, closed, place, landOn } = setup();
  assert.equal(await tabs.open('https://evil.test/', go), 'refused');
  assert.deepEqual(closed, []);
  landOn('https://evil.test/');
  assert.equal(await tabs.open('https://app.test/go', go), 'outside');
  assert.deepEqual(closed, ['t2']);
  assert.equal(tabs.at(), 't1');
  assert.deepEqual(place.extra, []);
});

test('開いたタブを人が閉じたら、1 度だけ知らせて始めのタブに戻る。始めのタブが閉じたら止まる', async () => {
  const { tabs, pages } = setup();
  await tabs.open('https://app.test/a', go);
  pages.delete('t2');
  assert.throws(() => tabs.at(), /始めのタブに戻しました/);
  assert.equal(tabs.at(), 't1');
  pages.delete('t1');
  assert.throws(() => tabs.at(), /first closed/);
});

test('開いている間に止められたら、開いたタブを残さない', async () => {
  const { tabs, closed } = setup();
  assert.match(await tabs.open('https://app.test/a', () => true) ?? '', /停止/);
  assert.deepEqual(closed, ['t2']);
});
