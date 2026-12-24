import {
  cookiesFromElectron,
  cookiesToElectron,
  sharedCookieId,
  sharedLoginChange,
  sharedSiteOf,
  type ElectronCookie,
  type ElectronCookieSet,
  type SharedLoginChange,
  type StorageCookie,
} from '@gnosis-echo/core';
import { t } from '../i18n.ts';

/** 共通のサイトの Cookie が変わってから、ほかへ渡すまで（ログインの途中の連続する変更を 1 回に） */
export const SHARE_DEBOUNCE_MS = 800;

/** Electron の session.cookies のうち使うもの */
export type CookieJar = {
  get: (filter: object) => Promise<ElectronCookie[]>;
  set: (cookie: ElectronCookieSet) => Promise<void>;
  remove: (url: string, name: string) => Promise<void>;
};

/**
 * 渡すのは echo の中で 1 つずつ（全ブラウザで 1 列）。2 つが同じ Cookie を同時に変えても、後の番のブラウザは自分の変更を
 * まだ渡していないので残し、番が来たら渡す。同時に渡し合うと、値が入れ替わって食い違ったままになる
 */
let turn: Promise<void> = Promise.resolve();

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * 共通のログインを、ほかのブラウザと渡し合う 1 つのブラウザの側（#1575）。
 * 渡すのは、最後に渡した・受け取った状態（known）から、このブラウザが変えた分だけ。受け取った分は known に入れるので送り返さない。
 * そのサイトの Cookie を全部渡すと、ほかが今ログインしたばかりの Cookie を、こちらの古いもので消してしまう
 */
export class SharedLogins {
  private readonly o: { jar: CookieJar; sites: string[]; send: (site: string, change: SharedLoginChange) => Promise<void>; log: (message: string) => void };
  private known = new Map<string, StorageCookie[]>();
  private timers = new Map<string, NodeJS.Timeout>();
  /** 読む・入れるを 1 つずつ。この中では、ほかのブラウザを待たない（互いに待って止まらないように） */
  private work: Promise<unknown> = Promise.resolve();
  /** 最後に頼んだ「渡す」が終わるまで */
  private sending: Promise<void> = Promise.resolve();

  constructor(o: SharedLogins['o']) {
    this.o = o;
  }

  /** 開いたときの状態を覚える（ここからの変わりを渡す） */
  start(): Promise<void> {
    return this.serial(async () => {
      for (const site of this.o.sites) this.known.set(site, await this.read(site));
    });
  }

  /** Cookie が変わった */
  changed(domain: string): void {
    const site = sharedSiteOf(domain, this.o.sites);
    if (!site) return;
    clearTimeout(this.timers.get(site));
    const timer = setTimeout(() => void this.share(site), SHARE_DEBOUNCE_MS);
    timer.unref?.();
    this.timers.set(site, timer);
  }

  /** 待っている分をいま渡し、渡し終わるまで待つ */
  async flush(): Promise<void> {
    await Promise.all([...this.timers.keys()].map((site) => this.share(site)));
    await this.sending;
  }

  /** 待っている分を渡さずにやめる */
  stop(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  /** ほかのブラウザが変えた分を入れる。このブラウザも変えていてまだ渡していないものは、こちらを残す（次に渡る） */
  receive(site: string, change: SharedLoginChange): Promise<void> {
    if (!this.o.sites.includes(site)) return Promise.resolve();
    return this.serial(async () => {
      const before = await this.read(site);
      const known = new Map((this.known.get(site) ?? []).map((c) => [sharedCookieId(c), c]));
      const mine = sharedLoginChange([...known.values()], before);
      const unsent = new Set([...mine.set, ...mine.remove].map(sharedCookieId));
      const current = new Map(before.map((c) => [sharedCookieId(c), c]));
      const agreed = [...change.set.filter((c) => current.get(sharedCookieId(c))?.value === c.value), ...change.remove.filter((c) => !current.has(sharedCookieId(c)))];
      const settled = new Set(agreed.map(sharedCookieId));
      const take = (c: StorageCookie) => !settled.has(sharedCookieId(c)) && !unsent.has(sharedCookieId(c));
      const remove = change.remove.filter(take);
      const set = change.set.filter(take);
      if (remove.length > 0) await this.remove(site, before, remove);
      for (const c of set) await this.put(c);

      const after = new Map((await this.read(site)).map((c) => [sharedCookieId(c), c]));
      for (const c of [...agreed, ...remove, ...set]) {
        const id = sharedCookieId(c);
        // 入らなかった Cookie を覚えると、次に「消した」としてほかへ渡してしまう
        if (after.has(id) && !remove.includes(c)) known.set(id, c);
        else known.delete(id);
      }
      this.known.set(site, [...known.values()]);
    });
  }

  private share(site: string): Promise<void> {
    clearTimeout(this.timers.get(site));
    this.timers.delete(site);
    turn = turn.then(() => this.shareNow(site));
    this.sending = turn;
    return turn;
  }

  private async shareNow(site: string): Promise<void> {
    let sent: { before: StorageCookie[]; change: SharedLoginChange } | null = null;
    try {
      sent = await this.serial(async () => {
        const before = this.known.get(site) ?? [];
        const now = await this.read(site);
        this.known.set(site, now);
        return { before, change: sharedLoginChange(before, now) };
      });
      if (sent.change.set.length > 0 || sent.change.remove.length > 0) await this.o.send(site, sent.change);
    } catch (e) {
      if (sent) this.unsend(site, sent.before, sent.change);
      this.o.log(t('共通のログインをほかのブラウザへ渡せませんでした: {error}', { error: errorText(e) }));
    }
  }

  /** 渡せなかった分を、まだ渡していないことに戻す（次に変わったときに一緒に渡る） */
  private unsend(site: string, before: StorageCookie[], change: SharedLoginChange): void {
    const ids = new Set([...change.set, ...change.remove].map(sharedCookieId));
    const rest = (this.known.get(site) ?? []).filter((c) => !ids.has(sharedCookieId(c)));
    this.known.set(site, [...rest, ...before.filter((c) => ids.has(sharedCookieId(c)))]);
  }

  private async read(site: string): Promise<StorageCookie[]> {
    return cookiesFromElectron(await this.o.jar.get({})).filter((c) => sharedSiteOf(c.domain, this.o.sites) === site);
  }

  private async put(c: StorageCookie): Promise<void> {
    for (const e of cookiesToElectron([c])) {
      await this.o.jar.set(e).catch((error) => this.o.log(t('Cookie を入れられませんでした（{cookie}）: {error}', { cookie: `${c.name}@${e.url}`, error: errorText(error) })));
    }
  }

  /** Electron は URL と名前で消すので、同じ名前の別の Cookie（親ドメインのものなど）まで消える。巻き添えは入れ直す */
  private async remove(site: string, before: StorageCookie[], cookies: StorageCookie[]): Promise<void> {
    for (const c of cookies) {
      const host = c.domain.replace(/^\./, '');
      await this.o.jar.remove(`${c.secure ? 'https' : 'http'}://${host}${c.path || '/'}`, c.name).catch(() => undefined);
    }
    const gone = new Set(cookies.map(sharedCookieId));
    const left = new Set((await this.read(site)).map(sharedCookieId));
    for (const c of before) if (!gone.has(sharedCookieId(c)) && !left.has(sharedCookieId(c)) && !(c.expires > 0 && c.expires <= Date.now() / 1000)) await this.put(c);
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.work.then(work, work);
    this.work = run.catch(() => undefined);
    return run;
  }
}
