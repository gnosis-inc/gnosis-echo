// アプリが外のブラウザで開こうとしたページを echo が受け取る（#1822）。本物の Electron の代わりに偽の app / shell にフックを当て、口は本物でつなぐ
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { APP_HOOK_SOURCE, AppHookLink } from './app-hook.ts';

const require = createRequire(import.meta.url);
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 250 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(ok());
};

/** フックを当てたアプリ。outside は OS に開かせた URL */
async function hookedApp(link: AppHookLink) {
  const port = await link.listen();
  const outside: string[] = [];
  const shell = { openExternal: async (url: string) => void outside.push(url) };
  const electron = {
    app: { on: () => undefined, focus: () => undefined, setActivationPolicy: () => undefined },
    BrowserWindow: { getAllWindows: () => [] },
    shell,
  };
  const fakeProcess = { env: { GNOSIS_ECHO_APP_HOOK: `${port}:${link.token}` } as Record<string, string>, platform: 'linux' };
  new Function('require', 'process', APP_HOOK_SOURCE)((id: string) => (id === 'electron' ? electron : require(id)), fakeProcess);
  await until(() => Boolean((link as unknown as { peer: unknown }).peer));
  return { shell, outside };
}

test('映している間の http(s) は echo が開き、OS には渡さない', async () => {
  const asked: string[] = [];
  const link = new AppHookLink(async (url) => asked.push(url) > 0);
  try {
    const { shell, outside } = await hookedApp(link);
    await shell.openExternal('https://accounts.example.com/login?state=a%20b');
    assert.deepEqual(asked, ['https://accounts.example.com/login?state=a%20b']);
    assert.deepEqual(outside, []);
  } finally {
    link.close();
  }
});

test('http(s) 以外・echo が開けなかったもの・「窓で触る」の間は、OS に開かせる', async () => {
  const asked: string[] = [];
  const link = new AppHookLink(async (url) => {
    asked.push(url);
    if (url.includes('broken')) throw new Error('開けない');
    return false;
  });
  try {
    const { shell, outside } = await hookedApp(link);
    await shell.openExternal('mailto:a@example.com');
    await shell.openExternal('https://no.example.com/');
    await shell.openExternal('https://broken.example.com/');
    assert.deepEqual(asked, ['https://no.example.com/', 'https://broken.example.com/']);
    link.setShown(true);
    await new Promise((r) => setTimeout(r, 100));
    await shell.openExternal('https://window.example.com/');
    assert.equal(asked.length, 2);
    assert.deepEqual(outside, ['mailto:a@example.com', 'https://no.example.com/', 'https://broken.example.com/', 'https://window.example.com/']);
  } finally {
    link.close();
  }
});

test('返事を待つ間に echo が閉じても、アプリの頼みは待ち続けない', async () => {
  let asked = false;
  const link = new AppHookLink(() => {
    asked = true;
    return new Promise(() => undefined);
  });
  const { shell, outside } = await hookedApp(link);
  const done = shell.openExternal('https://late.example.com/');
  await until(() => asked);
  link.close();
  await done;
  assert.deepEqual(outside, ['https://late.example.com/']);
});
