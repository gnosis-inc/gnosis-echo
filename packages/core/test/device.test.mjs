// 端末（スマホ・タブレットとして開く）: 設定、ブラウザに渡す画面の指定、テストの節の on と実行の 1 件の名前。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEVICES,
  Project,
  WorkspaceConfig,
  contextScreen,
  parseRunItemKey,
  planTest,
  runDevices,
  runItemKey,
  screenSize,
  setTestDevices,
  writeTestGraph,
} from '../dist/index.js';

const base = { baseUrl: 'https://example.test', viewport: { width: 1280, height: 720 } };

test('試す端末の既定は PC だけ。同じ端末を 2 回は書けず、知らない端末名は読まない', () => {
  assert.deepEqual(WorkspaceConfig.parse(base).devices, ['pc']);
  assert.deepEqual(WorkspaceConfig.parse({ ...base, devices: ['pc', 'iPhone 15'] }).devices, ['pc', 'iPhone 15']);
  assert.throws(() => WorkspaceConfig.parse({ ...base, devices: ['pc', 'pc'] }));
  assert.throws(() => WorkspaceConfig.parse({ ...base, devices: ['Nokia 3310'] }));
  assert.throws(() => WorkspaceConfig.parse({ ...base, devices: [] }));
});

test('PC は viewport の大きさで開く', () => {
  const config = { ...WorkspaceConfig.parse(base), device: 'pc' };
  assert.deepEqual(screenSize(config), { width: 1280, height: 720 });
  assert.deepEqual(contextScreen(config), { viewport: { width: 1280, height: 720 } });
});

test('スマホは端末の大きさ・名乗り・タッチで開く', () => {
  const config = { ...WorkspaceConfig.parse(base), device: 'iPhone 15' };
  assert.deepEqual(screenSize(config), DEVICES['iPhone 15'].viewport);
  const opts = contextScreen(config);
  assert.deepEqual(opts.viewport, DEVICES['iPhone 15'].viewport);
  assert.match(opts.userAgent, /iPhone/);
  assert.equal(opts.isMobile, true);
  assert.equal(opts.hasTouch, true);
});

test('firefox はスマホ扱いを受け付けないので付けない', () => {
  const opts = contextScreen({ ...WorkspaceConfig.parse({ ...base, browser: 'firefox' }), device: 'Pixel 7' });
  assert.equal(opts.isMobile, undefined);
  assert.equal(opts.hasTouch, true);
});

test('実行の 1 件の名前: PC と端末に依らないテストはテストの id のまま、ほかは「テスト@端末」', () => {
  assert.equal(runItemKey('post', 'pc'), 'post');
  assert.equal(runItemKey('post', undefined), 'post');
  assert.equal(runItemKey('post', 'iPhone 15'), 'post@iPhone 15');
  assert.deepEqual(parseRunItemKey('post@iPhone 15'), { test: 'post', device: 'iPhone 15' });
  assert.deepEqual(parseRunItemKey('post'), { test: 'post' });
});

function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-device-plan-'));
  const p = new Project(dir);
  p.writeConfig({ name: 'x', ...base, devices: ['pc', 'iPhone 15', 'Pixel 7'], accounts: [{ id: 'admin', label: 'A' }, { id: 'member', label: 'B' }] });
  return { p, dir };
}

test('節の on は同じアカウントが続く間だけ引き継ぎ、as で別の人に替わったら実行の端末に戻る', () => {
  const { p, dir } = project();
  try {
    writeTestGraph(p, {
      id: 'post',
      title: 'スマホで投稿して PC で見る',
      purpose: 'p',
      features: ['投稿'],
      nodes: [
        { id: 'b1', as: 'member', on: 'iPhone 15', steps: [{ action: 'goto', path: '/', describe: '開く' }] },
        { id: 'b2', after: ['b1'], steps: [{ action: 'click', text: '投稿', describe: '投稿する' }] },
        { id: 'a1', after: ['b2'], as: 'admin', steps: [{ action: 'goto', path: '/', describe: '開く' }] },
        { id: 'c1', after: ['a1'], check: { confirms: '投稿', causedBy: 'b2', steps: [{ action: 'expectVisible', text: '投稿', describe: '出る' }] } },
      ],
    });
    const { plan, problems } = planTest(p, 'post');
    assert.deepEqual(problems, []);
    assert.deepEqual(Object.fromEntries(plan.units.map((u) => [u.key, `${u.account}:${u.device ?? '-'}`])), {
      b1: 'member:iPhone 15',
      b2: 'member:iPhone 15',
      a1: 'admin:-',
      c1: 'admin:-',
    });
    // 端末を決めていない節があっても、テストに流す端末が無ければ主の端末だけ（プロジェクトの端末で増えない #981）
    assert.deepEqual(runDevices(plan, ['pc', 'iPhone 15', 'Pixel 7']), ['pc']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('全部の節が端末を決めているテストは 1 回だけ走る', () => {
  const { p, dir } = project();
  try {
    writeTestGraph(p, {
      id: 'cross',
      title: 'PC で投稿してスマホで見る',
      purpose: 'p',
      features: ['投稿'],
      nodes: [
        { id: 'a1', as: 'admin', on: 'pc', steps: [{ action: 'goto', path: '/', describe: '開く' }] },
        { id: 'c1', after: ['a1'], on: 'Pixel 7', check: { confirms: '投稿', causedBy: 'a1', steps: [{ action: 'expectVisible', text: '投稿', describe: '出る' }] } },
      ],
    });
    const { plan } = planTest(p, 'cross');
    assert.deepEqual(plan.units.map((u) => u.device), ['pc', 'Pixel 7']);
    assert.deepEqual(runDevices(plan, ['pc', 'iPhone 15']), [undefined]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// #981: プロジェクトに端末を足しても、既存のテストが黙ってその端末でも流れない
const pcTest = (extra = {}) => ({
  id: 'pc-only',
  title: 'PC 用のテスト',
  purpose: 'p',
  features: ['開く'],
  nodes: [{ id: 'a1', steps: [{ action: 'goto', path: '/', describe: '開く' }] }],
  ...extra,
});

test('プロジェクトに iPhone を足しても、流す端末を書いていないテストは PC だけで流れる', () => {
  const { p, dir } = project();
  try {
    writeTestGraph(p, pcTest());
    const { plan } = planTest(p, 'pc-only');
    assert.equal(plan.devices, undefined);
    assert.deepEqual(runDevices(plan, ['pc', 'iPhone 15']), ['pc']);
    // 主の端末がスマホなら、それだけ
    assert.deepEqual(runDevices(plan, ['iPhone 15', 'pc']), ['iPhone 15']);
    // CLI の --device・「テスト@端末」は今どおりその端末で
    assert.deepEqual(runDevices(plan, ['pc'], 'Pixel 7'), ['Pixel 7']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('テストに流す端末を書けば、その端末ごとに流れる。同じ端末 2 回・知らない端末は読まない', () => {
  const { p, dir } = project();
  try {
    writeTestGraph(p, pcTest({ devices: ['pc', 'iPhone 15'] }));
    const { plan } = planTest(p, 'pc-only');
    assert.deepEqual(plan.devices, ['pc', 'iPhone 15']);
    assert.deepEqual(runDevices(plan, ['pc', 'iPhone 15', 'Pixel 7']), ['pc', 'iPhone 15']);
    assert.throws(() => writeTestGraph(p, pcTest({ devices: ['pc', 'pc'] })));
    assert.throws(() => writeTestGraph(p, pcTest({ devices: ['Nokia 3310'] })));
    assert.throws(() => writeTestGraph(p, pcTest({ devices: [] })));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('全部の節が端末を決めているテストは、流す端末を書いても 1 回だけ', () => {
  const { p, dir } = project();
  try {
    writeTestGraph(p, pcTest({ devices: ['pc', 'Pixel 7'], nodes: [{ id: 'a1', on: 'iPhone 15', steps: [{ action: 'goto', path: '/', describe: '開く' }] }] }));
    const { plan } = planTest(p, 'pc-only');
    assert.deepEqual(runDevices(plan, ['pc', 'iPhone 15']), [undefined]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('流す端末の付け外しは devices の項だけを書き換え、主の端末だけになったら項を消す', () => {
  const { p, dir } = project();
  try {
    writeTestGraph(p, pcTest());
    const file = path.join(dir, 'tests', 'pc-only.yaml');
    fs.writeFileSync(file, `# 手で書いたコメント\n${fs.readFileSync(file, 'utf8')}`);
    // 並びは端末の一覧の順にそろえる
    assert.deepEqual(setTestDevices(p, 'pc-only', ['iPhone 15', 'pc'], 'pc'), ['pc', 'iPhone 15']);
    let text = fs.readFileSync(file, 'utf8');
    assert.match(text, /^# 手で書いたコメント/);
    assert.match(text, /devices: \[ pc, iPhone 15 \]/);
    assert.deepEqual(planTest(p, 'pc-only').plan.devices, ['pc', 'iPhone 15']);
    // iPhone だけでも書ける
    assert.deepEqual(setTestDevices(p, 'pc-only', ['iPhone 15'], 'pc'), ['iPhone 15']);
    assert.deepEqual(runDevices(planTest(p, 'pc-only').plan, ['pc', 'iPhone 15']), ['iPhone 15']);
    // 主の端末だけ = 書かない
    assert.deepEqual(setTestDevices(p, 'pc-only', ['pc'], 'pc'), []);
    text = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /devices/);
    assert.match(text, /^# 手で書いたコメント/);
    assert.throws(() => setTestDevices(p, 'pc-only', ['Nokia 3310'], 'pc'), /Nokia 3310/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Electron のアプリが対象なら、流す端末に PC 以外は書けない', () => {
  const { p, dir } = project();
  try {
    p.writeConfig({ name: 'x', target: { kind: 'electron', cwd: '.', args: ['.'] } });
    writeTestGraph(p, pcTest({ devices: ['pc', 'iPhone 15'] }));
    const { problems } = planTest(p, 'pc-only');
    assert.ok(problems.some((m) => m.includes('iPhone 15')), problems.join('\n'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('closeTab（タブを閉じて戻る）は Web では書けて、Electron のアプリでは断る（#1406）', () => {
  const { p, dir } = project();
  try {
    const withClose = pcTest({ nodes: [{ id: 'a1', steps: [{ action: 'goto', path: '/', describe: '開く' }, { action: 'closeTab', describe: '別窓を閉じて戻る' }] }] });
    writeTestGraph(p, withClose);
    assert.ok(!planTest(p, 'pc-only').problems.some((m) => m.includes('closeTab')));
    p.writeConfig({ name: 'x', target: { kind: 'electron', cwd: '.', args: ['.'] } });
    const { problems } = planTest(p, 'pc-only');
    assert.ok(problems.some((m) => m.includes('closeTab')), problems.join('\n'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
