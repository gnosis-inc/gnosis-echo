// Google ドライブのファイルを選ぶ画面を echo のタブに出す扱い（Google には繋がない。core の流れは差し替える）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { insideAuthFlow, markerOf, pickDriveFiles, type PickFlow, type PickerTabs } from './drive-picker.ts';
import { isHumanOnlyTab, noteNavigation } from '../browser/human-only-tabs.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** core の流れの偽物。open に渡す cancel が呼ばれたら pick を null で返す（本物と同じ見え方） */
function fakeFlow(body: (open: (url: string) => Promise<void>) => Promise<string[] | null>): PickFlow & { cancelled: number } {
  const flow = {
    cancelled: 0,
    cancelAll: () => {},
    stop: null as null | (() => void),
    pick: (deps: { open: (url: string, cancel: () => void) => Promise<void> | void }) =>
      Promise.race([
        body(async (url) => void (await deps.open(url, () => (flow.cancelled++, flow.stop?.())))),
        new Promise<null>((r) => (flow.stop = () => r(null))),
      ]),
  };
  return flow;
}

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth?trigger_onepick=true&state=s7a7e_xyz';

/** タブの偽物。open で id を払い出し（browser-host と同じく読み込みの前に noteNavigation）、has / show / close を記録する */
function fakeTabs(openable = true) {
  const tabs = new Map<string, string>();
  const log: string[] = [];
  let n = 0;
  const api: PickerTabs = {
    open: async (url) => {
      if (!openable) return null;
      const id = `t${++n}`;
      noteNavigation(id, url);
      log.push(`open ${id} held=${isHumanOnlyTab(id)}`);
      tabs.set(id, url);
      return id;
    },
    has: (id) => tabs.has(id),
    url: (id) => tabs.get(id) ?? null,
    show: (id) => void log.push(`show ${id}`),
    close: (id) => {
      tabs.delete(id);
      log.push(`close ${id}`);
    },
  };
  return { api, tabs, log };
}

test('認可の URL をタブに開き、選び終えたらタブを閉じて id を返す。空なら null。読み込みの前から、そのタブは人だけのもの', async () => {
  const { api, log } = fakeTabs();
  const ids = await pickDriveFiles(
    api,
    fakeFlow(async (open) => {
      await open(AUTH_URL);
      assert.equal(isHumanOnlyTab('t1'), true);
      // 同じ認可の URL を別のタブに開いても（CLI の open）守られる
      noteNavigation('t9', AUTH_URL);
      assert.equal(isHumanOnlyTab('t9'), true);
      return ['a', 'b'];
    }),
  );
  assert.equal(isHumanOnlyTab('t1'), false);
  assert.equal(isHumanOnlyTab('t9'), false);
  assert.deepEqual(ids, ['a', 'b']);
  assert.deepEqual(log, ['open t1 held=true', 'close t1']);
  assert.equal(
    await pickDriveFiles(
      api,
      fakeFlow(async (open) => {
        await open(AUTH_URL);
        return [];
      }),
    ),
    null,
  );
});

test('タブを閉じたら「やめた」として流れを止め、null を返す', async () => {
  const { api, tabs, log } = fakeTabs();
  const flow = fakeFlow(async (open) => {
    await open(AUTH_URL);
    // 人がタブを閉じた。戻りは来ない
    tabs.clear();
    log.push('user closed');
    await sleep(1_500);
    return ['late'];
  });
  const ids = await pickDriveFiles(api, flow);
  assert.equal(ids, null);
  assert.equal(flow.cancelled, 1);
  assert.deepEqual(log, ['open t1 held=true', 'user closed']);
});

test('開いている間の 2 回目は、今のタブを見せるだけで null。ブラウザを開けなければ null', async () => {
  const { api, log } = fakeTabs();
  let release!: () => void;
  const first = pickDriveFiles(
    api,
    fakeFlow(async (open) => {
      await open(AUTH_URL);
      await new Promise<void>((r) => (release = r));
      return ['a'];
    }),
  );
  await sleep(10);
  assert.equal(await pickDriveFiles(api), null);
  release();
  assert.deepEqual(await first, ['a']);
  assert.deepEqual(log, ['open t1 held=true', 'show t1', 'close t1']);
  const closed = fakeTabs(false);
  assert.equal(
    await pickDriveFiles(
      closed.api,
      fakeFlow(async (open) => {
        await open(AUTH_URL);
        return ['a'];
      }),
    ),
    null,
  );
  assert.deepEqual(closed.log, []);
});

test('Google の外のページへ移ったら「やめた」にし、そのタブは閉じない', async () => {
  const { api, tabs, log } = fakeTabs();
  const flow = fakeFlow(async (open) => {
    await open(AUTH_URL);
    tabs.set('t1', 'https://drive.google.com/picker');
    await sleep(700);
    tabs.set('t1', 'https://example.com/');
    await sleep(1_500);
    return ['late'];
  });
  assert.equal(await pickDriveFiles(api, flow), null);
  assert.equal(flow.cancelled, 1);
  assert.deepEqual(log, ['open t1 held=true']);
  assert.equal(isHumanOnlyTab('t1'), false);
});

test('insideAuthFlow: Google の各画面と 127.0.0.1 の戻り、読み込み中は中。ほかは外', () => {
  for (const u of ['https://accounts.google.com/o/oauth2/v2/auth?x=1', 'https://drive.google.com/picker', 'https://lh3.googleusercontent.com/a', 'http://127.0.0.1:5000/oauth/callback?code=x', '', 'about:blank']) {
    assert.equal(insideAuthFlow(u), true, u);
  }
  for (const u of ['https://example.com/', 'https://notgoogle.com/', 'https://google.com.evil.example/', null, 'not a url']) assert.equal(insideAuthFlow(u), false, String(u));
});

test('markerOf: 認可の URL の state を印にする', () => {
  assert.equal(markerOf(AUTH_URL), 's7a7e_xyz');
  assert.equal(markerOf('not a url'), 'not a url');
});
