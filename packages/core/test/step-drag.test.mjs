// drag（掴んで別の要素へ落とす）の手の形。落とす先（to）の要素指定が必須で、JSON Schema にも載る。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Step, stepJsonSchema, viaChangesState } from '../dist/index.js';

test('drag: 掴む要素と落とす先（to）の指定で通る。edge は 4 方向だけ', () => {
  const ok = Step.safeParse({ action: 'drag', describe: 'りんごをぶどうへ', text: 'りんご', exact: true, to: { text: 'ぶどう', exact: true } });
  assert.equal(ok.success, true);
  const byRole = Step.safeParse({ action: 'drag', describe: 'カードを列へ', role: 'button', name: '課題 1', to: { role: 'region', name: '完了' }, edge: 'top' });
  assert.equal(byRole.success, true);
  assert.equal(Step.safeParse({ action: 'drag', describe: 'x', text: 'りんご', to: { text: 'ぶどう' }, edge: 'middle' }).success, false);
});

test('drag: 落とす先の指定が無い・掴む要素の指定が無いと通らない', () => {
  const noTo = Step.safeParse({ action: 'drag', describe: 'x', text: 'りんご' });
  assert.equal(noTo.success, false);
  const emptyTo = Step.safeParse({ action: 'drag', describe: 'x', text: 'りんご', to: {} });
  assert.equal(emptyTo.success, false);
  assert.match(emptyTo.error.issues.map((i) => i.message).join(' '), /落とす先/);
});

test('drag: JSON Schema（LLM に渡す形）に to と edge つきで載る', () => {
  const schema = stepJsonSchema();
  const json = JSON.stringify(schema);
  assert.match(json, /"drag"/);
  assert.match(json, /"edge"/);
  assert.match(json, /"to"/);
});

test('drag を含む行き方は状態を変える扱い（辿り直すと並びが変わるかもしれない）', () => {
  assert.equal(viaChangesState([{ action: 'drag', describe: 'x', text: 'a', to: { text: 'b' } }]), true);
  assert.equal(viaChangesState([{ action: 'hover', describe: 'x', text: 'a' }]), false);
});
