// 手の相手が載っている画面（ランナーが「対象が画面を飛ばした」ときに開き直す先）を、行き方を入れるときに付ける
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { screenOfStep, withRoutes } from '../dist/index.js';

const pick = (name) => ({ action: 'click', role: 'button', name, exact: true, describe: `${name}を選ぶ` });
function model() {
  return {
    screens: [
      {
        id: 's-select',
        title: '会社を選ぶ',
        path: '/select',
        start: true,
        controls: [{ role: 'button', name: '会社A' }, { role: 'button', name: '会社B' }, { role: 'button', name: '保存' }],
        hands: [],
      },
      { id: 's-select2', title: '会社を選ぶ（撮り直し）', path: '/select', controls: [{ role: 'button', name: '会社A' }], hands: [] },
      {
        id: 's-home',
        title: 'ホーム',
        path: '/',
        controls: [{ role: 'button', name: '保存' }, { role: 'button', name: '閉じる' }],
        // 直近の会社を覚えていると / はホームに直行する。手は「/ を開いて会社A を選ぶ」
        hands: [{ id: 'h-a', kind: 'move', title: '会社A で入る', to: 's-home', steps: [{ action: 'goto', path: '/', describe: 'トップを開く' }, pick('会社A')] }],
      },
      { id: 's-dialog', title: '確認', path: '/', kind: 'dialog', controls: [{ role: 'button', name: '閉じる' }], hands: [] },
      { id: 's-item', title: '項目', path: '/items/{{id}}', controls: [{ role: 'button', name: '項目だけ' }], hands: [] },
      { id: 's-far', title: '外', path: '//evil.example/x', controls: [{ role: 'button', name: '外だけ' }], hands: [] },
      { id: 's-far2', title: '外2', path: '/\\evil.example/x', controls: [{ role: 'button', name: '外だけ2' }], hands: [] },
      { id: 's-login', title: 'ログイン', path: '/login', controls: [{ role: 'textbox', name: 'メール' }], hands: [] },
      { id: 's-admin', title: '管理', path: '/admin', accounts: ['admin'], controls: [{ role: 'button', name: '管理だけ' }], hands: [] },
    ],
  };
}

test('相手が載っている画面の path が 1 つに決まれば付ける（同じ path の撮り直しは 1 つと数える）', () => {
  assert.deepEqual(screenOfStep(model(), pick('会社A'), 'default'), { id: 's-select', path: '/select', title: '会社を選ぶ' });
  assert.equal(screenOfStep(model(), pick('会社B'), 'default')?.path, '/select');
});

test('別の path の画面にも同じ相手があれば、開き直す先を決められないので付けない', () => {
  assert.equal(screenOfStep(model(), pick('保存'), 'default'), undefined);
});

test('名前の無い手・selector だけの手・入れる手・確かめる手・goto には付けない', () => {
  const m = model();
  // 入れる手: ログイン済みで飛ばされたログイン画面を開き直すと再ログインになる
  assert.equal(screenOfStep(m, { action: 'fill', role: 'textbox', name: 'メール', value: 'x', describe: '入れる' }, 'default'), undefined);
  assert.equal(screenOfStep(m, { action: 'click', role: 'button', describe: '押す' }, 'default'), undefined);
  assert.equal(screenOfStep(m, { action: 'click', selector: '#a', describe: '押す' }, 'default'), undefined);
  assert.equal(screenOfStep(m, { action: 'expectVisible', role: 'button', name: '会社A', describe: '出る' }, 'default'), undefined);
  assert.equal(screenOfStep(m, { action: 'goto', path: '/', describe: '開く' }, 'default'), undefined);
});

test('ダイアログ・値の入る path・そのアカウントに開かれていない画面は、開き直す先にしない', () => {
  const m = model();
  // 「閉じる」はホームとダイアログにある。ダイアログは数えず、ホームだけに決まる
  assert.equal(screenOfStep(m, pick('閉じる'), 'default')?.id, 's-home');
  m.screens = m.screens.filter((s) => s.id !== 's-home');
  assert.equal(screenOfStep(m, pick('閉じる'), 'default'), undefined);
  assert.equal(screenOfStep(m, pick('項目だけ'), 'default'), undefined);
  // 別のホストへ出る path
  assert.equal(screenOfStep(m, pick('外だけ'), 'default'), undefined);
  assert.equal(screenOfStep(m, pick('外だけ2'), 'default'), undefined);
  assert.equal(screenOfStep(m, pick('管理だけ'), 'default'), undefined);
  assert.equal(screenOfStep(m, pick('管理だけ'), 'admin')?.path, '/admin');
});

test('行き方を入れるとき、手の相手の画面を手ごとに付ける', () => {
  const m = model();
  const hand = m.screens[2].hands[0];
  const u = {
    key: 'op', title: hand.title, kind: 'op', account: 'default', after: [],
    steps: hand.steps.map((step) => ({ step, sourceNode: hand.id, sourceTitle: hand.title })),
    cleanup: [], makes: {}, source: { test: 't', node: 'op', op: hand.id },
  };
  const [out] = withRoutes([u], m, []);
  assert.deepEqual(out.steps.map((f) => f.screen?.path), [undefined, '/select']);
});
