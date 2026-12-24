import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampNoticePlace, noticeLimits, DEFAULT_NOTICE_PLACE } from '../out-test/notice-place.js';

test('noticeLimits: ふつうは決まった幅、狭い本文では縁を残して縮める', () => {
  assert.deepEqual(noticeLimits({ width: 1200, height: 800 }), { width: 440, maxHeight: 480 });
  assert.equal(noticeLimits({ width: 300, height: 800 }).width, 276);
  assert.equal(noticeLimits({ width: 0, height: 0 }).width, 0);
});

test('clampNoticePlace: 置いた場所はそのまま、はみ出す分だけ戻す', () => {
  const area = { width: 1000, height: 600 };
  const size = { width: 440, height: 40 };
  assert.deepEqual(clampNoticePlace(DEFAULT_NOTICE_PLACE, area, size), DEFAULT_NOTICE_PLACE);
  assert.deepEqual(clampNoticePlace({ left: 900, bottom: 900 }, area, size), { left: 560, bottom: 560 });
  assert.deepEqual(clampNoticePlace({ left: -5, bottom: -5 }, area, size), { left: 0, bottom: 0 });
  // 通知の方が大きくても負にしない
  assert.deepEqual(clampNoticePlace({ left: 10, bottom: 10 }, { width: 100, height: 20 }, size), { left: 0, bottom: 0 });
});
