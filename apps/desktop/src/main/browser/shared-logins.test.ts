// 共通のログインの渡し合い。Electron の Cookie の置き場だけ偽物にして、ブラウザを何枚か並べる。
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { ElectronCookie, ElectronCookieSet, SharedLoginChange } from '@gnosis-echo/core';
import { SharedLogins, type CookieJar } from './shared-logins.ts';

const SITE = 'example.com';

class Jar implements CookieJar {
  all = new Map<string, ElectronCookie>();
  onChange: (domain: string) => void = () => undefined;
  refuse = '';
  async get() {
    return [...this.all.values()];
  }
  async set(c: ElectronCookieSet) {
    if (c.name === this.refuse) throw new Error('refused');
    const host = new URL(c.url).hostname;
    const domain = c.domain ?? host;
    this.all.set(`${c.name} ${domain}`, { ...c, domain, hostOnly: !c.domain, session: !c.expirationDate });
    this.onChange(domain);
  }
  /** Electron と同じく、その URL に送られる同じ名前の Cookie を（親ドメインのものも）まとめて消す */
  async remove(url: string, name: string) {
    const host = new URL(url).hostname;
    for (const [id, c] of this.all) {
      const domain = c.domain!.replace(/^\./, '');
      if (c.name === name && (host === domain || (!c.hostOnly && host.endsWith(`.${domain}`)))) this.drop(id);
    }
  }
  drop(id: string) {
    const c = this.all.get(id)!;
    this.all.delete(id);
    this.onChange(c.domain!);
  }
  put(name: string, value: string, more: Partial<ElectronCookieSet> = {}) {
    return this.set({ url: `https://${SITE}/`, domain: `.${SITE}`, secure: true, name, value, ...more });
  }
  value(name: string, domain = `.${SITE}`) {
    return this.all.get(`${name} ${domain}`)?.value;
  }
}

type Browser = { jar: Jar; shared: SharedLogins };

async function browsers(n: number, seed: (jar: Jar) => Promise<void>, before?: () => void) {
  const list: Browser[] = [];
  const sent: SharedLoginChange[] = [];
  const logs: string[] = [];
  for (let i = 0; i < n; i++) {
    const jar = new Jar();
    await seed(jar);
    const shared: SharedLogins = new SharedLogins({
      jar,
      sites: [SITE],
      send: async (site, change) => {
        before?.();
        sent.push(change);
        await Promise.all(list.filter((b) => b.shared !== shared).map((b) => b.shared.receive(site, change)));
      },
      log: (m) => logs.push(m),
    });
    await shared.start();
    jar.onChange = (domain) => shared.changed(domain);
    list.push({ jar, shared });
  }
  return { list, sent, logs };
}

/** 時計を進めながら、間の await も流す */
async function pass(t: TestContext, ms: number) {
  for (let i = 0; i < ms; i += 100) {
    t.mock.timers.tick(100);
    await new Promise((r) => setImmediate(r));
  }
}
const values = (list: Browser[], name: string) => list.map((b) => b.jar.value(name));

test('ログインした直後に、ほかのブラウザから少し前の Cookie が返ってきて上書きされない（#1575）', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { list, sent } = await browsers(3, async (jar) => { await jar.put('session', 'expired'); await jar.put('bm', '0'); });
  await list[0]!.jar.put('bm', '1');
  await pass(t, 1200);
  await list[0]!.jar.put('session', 'fresh');
  await pass(t, 6000);
  assert.deepEqual(values(list, 'session'), ['fresh', 'fresh', 'fresh']);
  assert.deepEqual(values(list, 'bm'), ['1', '1', '1']);
  assert.equal(sent.length, 2, '受け取った側は送り返さない');
});

test('2 つのブラウザが同じころに別の Cookie を変えても、どちらも残る', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { list } = await browsers(2, async (jar) => { await jar.put('session', 'expired'); await jar.put('bm', '0'); });
  await list[1]!.jar.put('bm', 'b');
  await pass(t, 500);
  await list[0]!.jar.put('session', 'fresh');
  await pass(t, 5000);
  assert.deepEqual(values(list, 'session'), ['fresh', 'fresh']);
  assert.deepEqual(values(list, 'bm'), ['b', 'b']);
});

test('同じ Cookie を同時に変えて同時に渡しても、全部のブラウザが同じ値にそろう', async () => {
  const { list } = await browsers(3, async (jar) => jar.put('session', 'expired'));
  await list[0]!.jar.put('session', 'a');
  await list[1]!.jar.put('session', 'b');
  await Promise.all(list.map((b) => b.shared.flush()));
  assert.deepEqual(values(list, 'session'), ['b', 'b', 'b']);
});

test('ログアウトはほかへ渡り、期限切れは渡らない。同じ名前の親ドメインの Cookie は巻き添えにしない', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { list } = await browsers(2, async (jar) => {
    await jar.put('session', 'parent');
    await jar.put('session', 'child', { url: `https://dash.${SITE}/`, domain: undefined });
    await jar.put('short', 'x', { expirationDate: Math.floor(Date.now() / 1000) - 1 });
  });
  const [a, b] = list as [Browser, Browser];
  a.jar.drop(`short .${SITE}`);
  a.jar.drop(`session dash.${SITE}`);
  await pass(t, 5000);
  assert.equal(b.jar.value('session', `dash.${SITE}`), undefined);
  assert.deepEqual(values(list, 'session'), ['parent', 'parent']);
  assert.equal(b.jar.value('short'), 'x');
});

test('入れられなかった Cookie を、ログアウトとして元のブラウザへ返さない', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { list, logs } = await browsers(2, async (jar) => jar.put('bm', '0'));
  const [a, b] = list as [Browser, Browser];
  b.jar.refuse = 'session';
  await a.jar.put('session', 'fresh');
  await pass(t, 2000);
  await b.jar.put('bm', '1');
  await pass(t, 3000);
  assert.equal(a.jar.value('session'), 'fresh');
  assert.deepEqual(values(list, 'bm'), ['1', '1']);
  assert.equal(logs.length, 1);
});

test('渡せなかった分は、次に変わったときに一緒に渡る。flush は待たずに渡す', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let broken = true;
  const { list, logs } = await browsers(2, async (jar) => jar.put('bm', '0'), () => { if (broken) throw new Error('disk'); });
  await list[0]!.jar.put('session', 'fresh');
  await pass(t, 1500);
  assert.deepEqual([values(list, 'session')[1], logs.length], [undefined, 1]);
  broken = false;
  await list[0]!.jar.put('bm', '1');
  await list[0]!.shared.flush();
  assert.deepEqual([values(list, 'session')[1], values(list, 'bm')[1]], ['fresh', '1']);
});
