// 時刻のきっかけの「いつ」: 選ぶ形 ⇄ cron と、一覧の言い方。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeCron, describeOutcome, fromCron, toCron } from '../out-test/schedule-text.js';

test('選んだ形を cron にして、戻すと同じ形になる', () => {
  const cases = [
    [{ kind: 'daily', time: '02:30' }, '30 2 * * *'],
    [{ kind: 'weekdays', time: '09:00' }, '0 9 * * 1-5'],
    [{ kind: 'weekly', days: [4, 1], time: '18:05' }, '5 18 * * 1,4'],
    [{ kind: 'hourly', every: 1 }, '0 * * * *'],
    [{ kind: 'hourly', every: 3 }, '0 */3 * * *'],
  ];
  for (const [when, cron] of cases) {
    assert.equal(toCron(when), cron);
    const back = fromCron(cron);
    assert.deepEqual(back, when.kind === 'weekly' ? { ...when, days: [...when.days].sort() } : when);
  }
  assert.equal(toCron({ kind: 'weekly', days: [], time: '09:00' }), null);
});

test('一覧の言い方。この画面で作れない cron はそのまま出す', () => {
  assert.equal(describeCron('0 9 * * 1-5'), '平日 9:00');
  assert.equal(describeCron('30 2 * * *'), '毎日 2:30');
  assert.equal(describeCron('0 18 * * 1,4'), '毎週 月・木 18:00');
  assert.equal(describeCron('0 0 * * 7'), '毎週 日 0:00');
  assert.equal(describeCron('0 */6 * * *'), '6 時間ごと');
  assert.equal(describeCron('*/15 * * * *'), '*/15 * * * *');
  assert.equal(fromCron('0 9 1 * *'), null);
});

test('最後の回に起きたこと: 時刻どおり・遅れ・溜まった回・待った・始められない・走っている・終わりの記録なし', () => {
  const at = (d, h, mi = 0) => new Date(2026, 10, d, h, mi).toISOString();
  const ok = { passed: 3, failed: 0, skipped: 0, cancelled: false };
  // 時刻どおり（同じ分）は走らせた時刻だけ
  assert.deepEqual(describeOutcome({ due: at(4, 9), at: at(4, 9), times: 1, result: ok }), { when: '11/4(水) 09:00', what: '成功 3・失敗 0', tone: 'ok' });
  // 寝ていて遅れた 1 回（同じ日なら時刻だけ）
  assert.equal(describeOutcome({ due: at(4, 3), at: at(4, 9, 10), times: 1, result: ok }).when, '11/4(水) 03:00 の回を 09:10 に');
  // 日をまたいだら日付も
  assert.equal(describeOutcome({ due: at(3, 3), at: at(4, 9, 10), times: 1, result: ok }).when, '11/3(火) 03:00 の回を 11/4(水) 09:10 に');
  // 溜まった回は最初の時刻と回数
  assert.equal(describeOutcome({ due: at(1, 3), at: at(4, 9, 10), times: 3, result: ok }).when, '11/1(日) 03:00 からの 3 回を 11/4(水) 09:10 に 1 回');
  assert.equal(describeOutcome({ due: at(1, 3), at: at(4, 9, 10), times: 1000, result: ok }).when, '11/1(日) 03:00 からの 1000 回以上を 11/4(水) 09:10 に 1 回');
  // 実行が空くのを待った
  assert.equal(describeOutcome({ due: at(4, 3), at: at(4, 3, 40), times: 1, waited: true, result: ok }).when, '11/4(水) 03:00 の回を、空いてから 03:40 に');
  // 始められなかった理由は赤
  assert.deepEqual(describeOutcome({ due: at(4, 9), at: at(4, 9), times: 1, error: '実行できるテストがありません' }), { when: '11/4(水) 09:00', what: '実行できるテストがありません', tone: 'ng' });
  // 走っている間は状態を一語。人を待っていればその種類
  assert.equal(describeOutcome({ due: at(4, 9), at: at(4, 9), times: 1 }, { running: true }).what, '実行中');
  assert.equal(describeOutcome({ due: at(4, 9), at: at(4, 9), times: 1 }, { running: true, waiting: 'login' }).what, 'ログイン待ち');
  // 結果が無いまま（途中で echo が終わった）は成功とも実行中とも言わない
  assert.deepEqual(describeOutcome({ due: at(4, 9), at: at(4, 9), times: 1 }).what, '終わりの記録なし');
  // 失敗・飛ばし・中止
  assert.deepEqual(describeOutcome({ due: at(4, 9), at: at(4, 9), times: 1, result: { passed: 2, failed: 1, skipped: 1, cancelled: false } }).what, '成功 2・失敗 1・飛ばし 1');
  assert.equal(describeOutcome({ due: at(4, 9), at: at(4, 9), times: 1, result: { passed: 2, failed: 1, skipped: 1, cancelled: false } }).tone, 'ng');
  assert.equal(describeOutcome({ due: at(4, 9), at: at(4, 9), times: 1, result: { passed: 1, failed: 0, skipped: 0, cancelled: true } }).what, '中止：成功 1・失敗 0');
});
