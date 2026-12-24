// `npm test -w @gnosis-echo/desktop`。探検の操作の列（AI の欄に出す）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MapLiveLog } from './map-live.ts';

const ctl = (name: string) => ({ role: 'link', name, selector: `a:${name}` });
const state = (id: string, title: string, via: Array<{ fromId: string; control: ReturnType<typeof ctl> }> = []) => ({
  id,
  url: `http://x/${id}`,
  path: `/${id}`,
  title,
  depth: via.length,
  fingerprint: id,
  ariaExcerpt: '',
  controls: [],
  via,
  storage: { cookies: [], localStorage: {}, sessionStorage: {} },
});

test('押す → 結果（新しい画面・既にある画面・飛ばし・変わらなかった）', () => {
  const log = new MapLiveLog('admin');
  log.feed({ type: 'map:state', state: state('top', 'トップ') });
  log.feed({ type: 'map:act', stateId: 'top', control: ctl('設定') });
  log.feed({ type: 'map:state', state: state('set', '設定', [{ fromId: 'top', control: ctl('設定') }]) });
  log.feed({ type: 'map:edge', edge: { from: 'top', to: 'set', control: ctl('設定') } });
  log.feed({ type: 'map:act', stateId: 'top', control: ctl('ヘルプ') });
  log.feed({ type: 'map:act', stateId: 'top', control: ctl('戻る') });
  log.feed({ type: 'map:edge', edge: { from: 'top', to: 'top2', control: ctl('戻る') } });
  log.feed({ type: 'map:act', stateId: 'set', control: ctl('壊れ') });
  log.feed({ type: 'map:skipped', stateId: 'set', control: ctl('壊れ'), reason: '押せなかった' });
  // 押していない手の辺・飛ばしは載せない
  assert.equal(log.feed({ type: 'map:skipped', stateId: 'set', control: ctl('削除'), reason: '変更を起こしうる操作' }), false);
  const v = log.view();
  assert.deepEqual(
    v.ops.map((o) => [o.at, o.label, o.result, o.kind]),
    [
      ['トップ', '「設定」を押す', '新しい画面「設定」', 'new'],
      ['トップ', '「ヘルプ」を押す', '変わらなかった', 'same'],
      ['トップ', '「戻る」を押す', '「top2」へ', 'known'],
      ['設定', '「壊れ」を押す', '押せなかった', 'skip'],
    ],
  );
  assert.equal(v.running, true);
  log.feed({ type: 'map:done', partial: false, loginWall: false, elapsedMs: 1 });
  assert.equal(log.view().running, false);
});
