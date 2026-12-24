// 端末どうしの設定・お気に入りの共有。サーバーは apps/server と同じ約束の偽物（世代つき）を手元に持つ
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  addBookmark,
  addBookmarkFolder,
  bookmarkOrder,
  listBookmarkFolders,
  listBookmarks,
  moveBookmark,
  removeBookmark,
  removeBookmarkFolder,
} from "@gnosis-echo/core";
import {
  AccountSync,
  SyncClient,
  bookmarksAfter,
  mergeDoc,
  acceptSetting,
  readSyncedSettings,
  sameServer,
  PREVIOUS_DEFAULT_SERVER_URL,
  type SyncFetch,
  type SyncStatus,
} from "./account-sync.ts";

/** apps/server の /v1/blobs と同じ約束の偽物 */
function fakeServer() {
  const blobs = new Map<string, { data: Buffer; generation: number }>();
  let gen = 0;
  let accept = (_token: string) => true;
  const reply = (
    status: number,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const data = Buffer.isBuffer(body)
      ? body
      : Buffer.from(body === undefined ? "" : JSON.stringify(body));
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
      arrayBuffer: async () =>
        data.buffer.slice(
          data.byteOffset,
          data.byteOffset + data.length,
        ) as ArrayBuffer,
      json: async () => JSON.parse(data.toString()),
    };
  };
  let discovery: unknown = { protocol: 1, features: ["blobs"] };
  const fetch: SyncFetch = async (url, init = {}) => {
    const u = new URL(url);
    if (u.pathname === "/.well-known/gnosis-echo")
      return discovery ? reply(200, discovery) : reply(404);
    const auth = init.headers?.authorization ?? "";
    if (!accept(auth.replace(/^Bearer /, ""))) return reply(401);
    const user = auth.replace(/^Bearer /, "");
    if (u.pathname === "/v1/blobs") {
      const prefix = `${user}/${u.searchParams.get("prefix")}/`;
      return reply(200, {
        items: [...blobs.entries()]
          .filter(([k]) => k.startsWith(prefix))
          .map(([k, v]) => ({
            name: k.slice(user.length + 1),
            generation: String(v.generation),
          })),
      });
    }
    const key = `${user}/${decodeURIComponent(u.pathname.slice("/v1/blobs/".length))}`;
    const cur = blobs.get(key);
    if ((init.method ?? "GET") === "GET")
      return cur
        ? reply(200, cur.data, { etag: `"${cur.generation}"` })
        : reply(404);
    const want =
      init.headers?.["if-none-match"] === "*"
        ? 0
        : Number(/\d+/.exec(init.headers?.["if-match"] ?? "")?.[0]);
    if ((cur?.generation ?? 0) !== want) return reply(412);
    blobs.set(key, {
      data: Buffer.from(init.body ?? new Uint8Array()),
      generation: ++gen,
    });
    return reply(200, { generation: String(gen) });
  };
  return {
    fetch,
    blobs,
    reject: (fn: (token: string) => boolean) => (accept = fn),
    declare: (d: unknown) => (discovery = d),
  };
}

/** 端末 1 台（userData のフォルダと settings） */
function device(
  server: ReturnType<typeof fakeServer>,
  user: { id: string | null },
  clock: { now: number },
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "echo-sync-"));
  let settings: Record<string, unknown> = {};
  let bookmarkEvents = 0;
  const removed: string[] = [];
  const statuses: SyncStatus[] = [];
  const at = { server, url: "https://server.test" };
  const sync = new AccountSync({
    serverUrl: () => at.url,
    user: () => user.id,
    token: async () => user.id,
    fetch: (u, i) => at.server.fetch(u, i),
    enabled: () => settings.sync !== false,
    dir,
    readSettings: () => settings,
    writeSettings: (p) => {
      settings = JSON.parse(JSON.stringify({ ...settings, ...p }));
    },
    onBookmarks: (r) => {
      bookmarkEvents++;
      removed.push(...r);
    },
    onChange: (s) => statuses.push(s),
    now: () => clock.now,
  });
  return {
    dir,
    sync,
    statuses,
    /** 向け先のサーバーを替える（ECHO_SERVER_URL・既定の変更） */
    move(to: ReturnType<typeof fakeServer>, url: string) {
      at.server = to;
      at.url = url;
    },
    get settings() {
      return settings;
    },
    set(p: Record<string, unknown>) {
      settings = JSON.parse(JSON.stringify({ ...settings, ...p }));
    },
    get bookmarkEvents() {
      return bookmarkEvents;
    },
    removed,
  };
}

test("項目ごとに、変わった側を採る（初めての端末はサーバーに従う）", () => {
  // 初めて: サーバーに無い項目だけ手元を出す
  const first = mergeDoc(
    { trackers: "block", language: "ja" },
    undefined,
    { v: 1, entries: { trackers: { at: 5, value: "send" } } },
    100,
  );
  assert.deepEqual(first.apply, { trackers: "send" });
  assert.equal(first.doc.entries.language.value, "ja");
  assert.equal(first.pushed, true);
  // 手元で変えた項目は手元、サーバーで変わった項目はサーバー
  const base = first.base;
  const remote = {
    v: 1 as const,
    entries: { ...first.doc.entries, language: { at: 200, value: "en" } },
  };
  const second = mergeDoc(
    { trackers: "block", language: "ja" },
    base,
    remote,
    300,
  );
  assert.deepEqual(second.apply, { language: "en" });
  assert.equal(second.doc.entries.trackers.value, "block");
  // 手元で消した項目は消したことを送る
  const third = mergeDoc({ trackers: "block" }, second.base, second.doc, 400);
  assert.equal(third.doc.entries.language.deleted, true);
  // 何も変わっていなければ送らない
  assert.equal(
    mergeDoc({ trackers: "block" }, third.base, third.doc, 500).pushed,
    false,
  );
});

test("AI の接続と PC ごとの設定は送らない", () => {
  const s = {
    language: "en",
    aiConnections: [
      {
        id: "c1",
        label: "Claude",
        kind: "anthropic",
        model: "m",
        apiKey: "sk-secret",
      },
    ],
    aiDefaultConnection: "c1",
    windowState: { x: 1 },
  };
  assert.deepEqual(readSyncedSettings(s), { language: "en" });
});

test("あなたの名前は共有し、空や長すぎるものは受け取らない", () => {
  assert.deepEqual(readSyncedSettings({ name: "間宮", hostLabel: "mac" }), { name: "間宮" });
  assert.equal(acceptSetting("name", "間宮"), true);
  assert.equal(acceptSetting("name", undefined), true);
  assert.equal(acceptSetting("name", "  "), false);
  assert.equal(acceptSetting("name", 1), false);
  assert.equal(acceptSetting("name", "x".repeat(201)), false);
  assert.equal(acceptSetting("hostLabel", "mac"), false);
  assert.deepEqual(readSyncedSettings({ name: "x".repeat(201), language: "en" }), { language: "en" });
});

test("お気に入りは届いた並びに従い、並びに無いものは足した順で後ろに、消えたものは外す", () => {
  const list = [
    { id: "a", title: "A", url: "https://a.test/", t: "2026-10-01T00:00:00Z" },
    { id: "b", title: "B", url: "https://b.test/", t: "2026-10-03T00:00:00Z" },
  ];
  const next = bookmarksAfter(list, {
    "bm:a": undefined,
    "bm:c": { title: "C", url: "https://c.test/", t: "2026-10-02T00:00:00Z" },
  });
  assert.deepEqual(
    next.map((b) => b.id),
    ["b", "c"],
  );
  const moved = bookmarksAfter(list, {
    order: ["f", "b", "a"],
    "fd:f": { title: "F", t: "2026-10-04T00:00:00Z" },
    "bm:a": {
      title: "A",
      url: "https://a.test/",
      t: "2026-10-01T00:00:00Z",
      folder: "f",
    },
  });
  assert.deepEqual(moved, [
    { id: "f", kind: "folder", title: "F", t: "2026-10-04T00:00:00Z" },
    list[1],
    { ...list[0], folder: "f" },
  ]);
});

test("2 台でフォルダと並びが行き来する", async () => {
  const server = fakeServer();
  const user = { id: "user_a" as string | null };
  const clock = { now: 1000 };
  const a = device(server, user, clock);
  const b = device(server, user, clock);
  const x = addBookmark(a.dir, { title: "X", url: "https://x.test/" });
  const y = addBookmark(a.dir, { title: "Y", url: "https://y.test/" });
  const f = addBookmarkFolder(a.dir, "Work");
  moveBookmark(a.dir, y.id, { folder: f.id, before: null });
  moveBookmark(a.dir, f.id, { folder: null, before: x.id });
  await a.sync.sync();
  await a.sync.idle();
  clock.now = 2000;
  await b.sync.sync();
  await b.sync.idle();
  assert.deepEqual(bookmarkOrder(b.dir), bookmarkOrder(a.dir));
  assert.equal(listBookmarks(b.dir).find((e) => e.id === y.id)?.folder, f.id);
  assert.deepEqual(
    listBookmarkFolders(b.dir).map((e) => e.title),
    ["Work"],
  );
  // B でフォルダを消すと、A でも中身が列に戻る
  clock.now = 3000;
  removeBookmarkFolder(b.dir, f.id);
  await b.sync.sync();
  await b.sync.idle();
  await a.sync.sync();
  await a.sync.idle();
  assert.deepEqual(listBookmarkFolders(a.dir), []);
  assert.equal(
    listBookmarks(a.dir).find((e) => e.id === y.id)?.folder,
    undefined,
  );
  assert.deepEqual(bookmarkOrder(a.dir), bookmarkOrder(b.dir));
});

test("2 台で設定とお気に入りが行き来し、同時に書いても失わない", async () => {
  const server = fakeServer();
  const user = { id: "user_a" as string | null };
  const clock = { now: 1000 };
  const a = device(server, user, clock);
  const b = device(server, user, clock);
  a.set({
    trackers: "send",
    windowState: { x: 1 },
    aiConnections: [
      {
        id: "c1",
        label: "Claude",
        kind: "anthropic",
        model: "m",
        apiKey: "sk-a",
      },
    ],
  });
  const bmA = addBookmark(a.dir, { title: "Mail", url: "https://mail.test/" });
  fs.writeFileSync(path.join(a.dir, "bookmarks", `${bmA.id}.png`), "PNG");
  const { setBookmarkIcon } = await import("@gnosis-echo/core");
  setBookmarkIcon(a.dir, bmA.id, `${bmA.id}.png`);
  b.set({ trackers: "block", language: "en" });
  await a.sync.sync();
  await a.sync.idle();
  // B は初めて: サーバーにある trackers は A に従い、サーバーに無い language は B から出す
  clock.now = 2000;
  await b.sync.sync();
  await b.sync.idle();
  assert.equal(b.settings.trackers, "send");
  assert.equal(b.settings.language, "en");
  assert.equal("windowState" in b.settings, false);
  // B の AI の接続は A のもので置き換わらない
  assert.equal("aiConnections" in b.settings, false);
  assert.deepEqual(
    listBookmarks(b.dir).map((x) => x.url),
    ["https://mail.test/"],
  );
  assert.equal(
    fs.readFileSync(path.join(b.dir, "bookmarks", `${bmA.id}.png`), "utf8"),
    "PNG",
  );
  assert.ok(b.bookmarkEvents > 0);
  // サーバーに AI の接続もキーも無い
  assert.equal(
    [...server.blobs.values()].some(
      (v) =>
        v.data.toString().includes("sk-a") ||
        v.data.toString().includes("aiConnections"),
    ),
    false,
  );
  // 同時に: A はお気に入りを足し、B は別のお気に入りを足して language を変える
  clock.now = 3000;
  addBookmark(a.dir, { title: "Chat", url: "https://chat.test/" });
  addBookmark(b.dir, { title: "Docs", url: "https://docs.test/" });
  b.set({ language: "ja" });
  await Promise.all([a.sync.sync(), b.sync.sync()]);
  await Promise.all([a.sync.idle(), b.sync.idle()]);
  clock.now = 4000;
  await a.sync.sync();
  await a.sync.idle();
  await b.sync.sync();
  await b.sync.idle();
  const urls = (d: { dir: string }) =>
    listBookmarks(d.dir)
      .map((x) => x.url)
      .sort();
  assert.deepEqual(urls(a), [
    "https://chat.test/",
    "https://docs.test/",
    "https://mail.test/",
  ]);
  assert.deepEqual(urls(b), urls(a));
  assert.equal(a.settings.language, "ja");
  // A で外すと B からも消える
  clock.now = 5000;
  removeBookmark(a.dir, bmA.id);
  await a.sync.sync();
  await a.sync.idle();
  await b.sync.sync();
  await b.sync.idle();
  assert.deepEqual(urls(b), ["https://chat.test/", "https://docs.test/"]);
  // B の常駐タブを閉じられるよう、外されたお気に入りを知らせる
  assert.deepEqual(b.removed, [bmA.id]);
  assert.equal(b.statuses.at(-1)?.state, "idle");
});

test("サインインしていない・切ってある・断られたとき", async () => {
  const server = fakeServer();
  const user = { id: null as string | null };
  const a = device(server, user, { now: 1 });
  await a.sync.sync();
  await a.sync.idle();
  assert.equal(a.statuses.at(-1)?.state, "off");
  assert.equal(server.blobs.size, 0);
  user.id = "user_a";
  a.set({ sync: false, trackers: "send" });
  await a.sync.sync();
  await a.sync.idle();
  assert.equal(a.statuses.at(-1)?.state, "off");
  assert.equal(server.blobs.size, 0);
  a.set({ sync: true });
  server.reject(() => false);
  await a.sync.sync();
  await a.sync.idle();
  assert.equal(a.statuses.at(-1)?.state, "error");
  assert.match(a.statuses.at(-1)?.error ?? "", /サインインを受け付けません/);
  // blobs を申告していない・版が新しすぎるサーバーには書かない
  server.reject(() => true);
  for (const d of [
    { protocol: 1, features: [] },
    { protocol: 3, features: ["blobs"] },
    null,
  ]) {
    server.declare(d);
    await a.sync.sync();
    await a.sync.idle();
    assert.equal(a.statuses.at(-1)?.state, "error");
    assert.match(a.statuses.at(-1)?.error ?? "", /対応していません/);
  }
  assert.equal(server.blobs.size, 0);
});

test("別のアカウントに切り替えたら共有は止まるだけ（切らない）。戻せば続き、「このアカウントで共有」でそのアカウントで始める", async () => {
  const server = fakeServer();
  const user = { id: "user_a" as string | null };
  const clock = { now: 1 };
  const a = device(server, user, clock);
  a.set({ trackers: "send" });
  addBookmark(a.dir, { title: "A only", url: "https://a-only.test/" });
  await a.sync.sync();
  await a.sync.idle();
  // user_b 側には別の値がある
  const other = device(server, { id: "user_b" }, clock);
  other.set({ trackers: "block" });
  await other.sync.sync();
  await other.sync.idle();
  user.id = "user_b";
  clock.now = 2;
  await a.sync.sync();
  await a.sync.idle();
  // user_a のお気に入りを user_b へ勝手に送らない。共有の設定は切らない
  assert.notEqual(a.settings.sync, false);
  assert.equal(a.settings.trackers, "send");
  const sentToB = () =>
    [...server.blobs.entries()].some(
      ([k, v]) =>
        k.startsWith("user_b/") && v.data.toString().includes("a-only"),
    );
  assert.equal(sentToB(), false);
  assert.equal(a.sync.status().state, "off");
  assert.equal(a.sync.status().otherAccount, true);
  // user_a に戻せば、そのまま続きから共有する
  user.id = "user_a";
  addBookmark(a.dir, { title: "A later", url: "https://a-later.test/" });
  await a.sync.sync();
  await a.sync.idle();
  assert.equal(a.sync.status().state, "idle");
  assert.equal(a.sync.status().otherAccount, undefined);
  assert.equal(
    [...server.blobs.entries()].some(
      ([k, v]) => k.startsWith("user_a/") && v.data.toString().includes("a-later"),
    ),
    true,
  );
  // user_b で「このアカウントで共有」を選んだら、user_b に従い、この端末のお気に入りを user_b と共有する
  user.id = "user_b";
  await a.sync.enable();
  await a.sync.idle();
  assert.equal(a.settings.trackers, "block");
  assert.equal(sentToB(), true);
  assert.equal(a.statuses.at(-1)?.state, "idle");
});

test("届いた文書の、共有していない設定・形の合わない値は受け取らない", async () => {
  const server = fakeServer();
  const user = { id: "user_a" as string | null };
  const doc = (entries: Record<string, unknown>) => ({
    data: Buffer.from(JSON.stringify({ v: 1, entries })),
    generation: 1,
  });
  server.blobs.set(
    "user_a/settings.json",
    doc({
      aiConnections: { at: 9, value: [] },
      telemetry: { at: 9, value: true },
      trackers: { at: 9, value: "evil" },
      language: { at: 9, value: "en" },
      notifications: { at: 9, value: { waiting: "x" } },
    }),
  );
  server.blobs.set(
    "user_a/bookmarks.json",
    doc({
      "bm:x": {
        at: 9,
        value: { title: "X", url: "javascript:alert(1)", t: "2026" },
      },
      "bm:../y": {
        at: 9,
        value: { title: "Y", url: "https://y.test/", t: "2026" },
      },
      "bm:z": {
        at: 9,
        value: {
          title: "Z",
          url: "https://z.test/",
          t: "2026",
          icon: "../../evil",
        },
      },
    }),
  );
  const a = device(server, user, { now: 10 });
  const conn = [
    {
      id: "c1",
      label: "Claude",
      kind: "anthropic",
      model: "m",
      apiKey: "sk-a",
    },
  ];
  a.set({ aiConnections: conn, trackers: "block" });
  await a.sync.sync();
  await a.sync.idle();
  assert.deepEqual(a.settings.aiConnections, conn);
  assert.equal(a.settings.trackers, "block");
  assert.equal(a.settings.language, "en");
  assert.equal("telemetry" in a.settings, false);
  assert.equal("notifications" in a.settings, false);
  assert.deepEqual(listBookmarks(a.dir), []);
});

test("届いたお気に入りは決まった項目だけで組み立て、アイコンはそのお気に入りの画像だけ", async () => {
  const server = fakeServer();
  const user = { id: "user_a" as string | null };
  const entry = (value: unknown) => ({ at: 9, value });
  server.blobs.set("user_a/bookmarks.json", {
    data: Buffer.from(
      JSON.stringify({
        v: 1,
        entries: {
          "bm:ok": entry({
            title: "OK",
            url: "https://ok.test/",
            t: "2026-01",
            icon: "ok.png",
            id: "../../evil",
            extra: 1,
          }),
          "bm:idx": entry({
            title: "I",
            url: "https://i.test/",
            t: "2026-02",
            icon: "index.json",
          }),
          "bm:other": entry({
            title: "O",
            url: "https://o.test/",
            t: "2026-03",
            icon: "ok.png",
          }),
        },
      }),
    ),
    generation: 1,
  });
  server.blobs.set("user_a/bookmarks/icons/ok.png", {
    data: Buffer.from("PNG"),
    generation: 2,
  });
  server.blobs.set("user_a/bookmarks/icons/index.json", {
    data: Buffer.from("[]"),
    generation: 3,
  });
  const a = device(server, user, { now: 10 });
  await a.sync.sync();
  await a.sync.idle();
  assert.deepEqual(listBookmarks(a.dir), [
    {
      id: "ok",
      title: "OK",
      url: "https://ok.test/",
      t: "2026-01",
      icon: "ok.png",
    },
  ]);
  assert.equal(
    fs.readFileSync(path.join(a.dir, "bookmarks", "ok.png"), "utf8"),
    "PNG",
  );
});

test("同期の途中でアカウントが替わったら、それ以上送らず当てない", async () => {
  const server = fakeServer();
  const user = { id: "user_a" as string | null };
  server.blobs.set("user_a/settings.json", {
    data: Buffer.from(
      JSON.stringify({ v: 1, entries: { language: { at: 9, value: "en" } } }),
    ),
    generation: 1,
  });
  const a = device(server, user, { now: 10 });
  a.set({ trackers: "block" });
  // 最初の通信（user_a の設定を読む）の後に user_b へ替わる
  const fetch = server.fetch;
  let calls = 0;
  (a.sync as unknown as { deps: { fetch: SyncFetch } }).deps.fetch = async (
    url,
    init,
  ) => {
    const r = await fetch(url, init);
    if (init?.headers?.authorization && ++calls === 1) user.id = "user_b";
    return r;
  };
  await a.sync.sync();
  await a.sync.idle();
  assert.equal("language" in a.settings, false);
  assert.equal(
    [...server.blobs.keys()].some((k) => k.startsWith("user_b/")),
    false,
  );
  assert.equal(
    a.statuses.some(
      (s) => s.state === "error" && !/別のアカウント/.test(s.error ?? ""),
    ),
    false,
  );
  // 初めての同期が途中で止まっても、次の同期で user_b へ送らずに止める（共有は切らず、止まっているだけ）
  await a.sync.sync();
  await a.sync.idle();
  assert.equal(a.sync.status().otherAccount, true);
  assert.equal(
    [...server.blobs.keys()].some((k) => k.startsWith("user_b/")),
    false,
  );
});

test("送っている間に手元で変えた値は、古いまとめで上書きしない", async () => {
  const server = fakeServer();
  const user = { id: "user_a" as string | null };
  server.blobs.set("user_a/settings.json", {
    data: Buffer.from(
      JSON.stringify({ v: 1, entries: { language: { at: 9, value: "en" } } }),
    ),
    generation: 1,
  });
  const clock = { now: 10 };
  const a = device(server, user, clock);
  a.set({ trackers: "block" });
  const fetch = server.fetch;
  let once = false;
  (a.sync as unknown as { deps: { fetch: SyncFetch } }).deps.fetch = async (
    url,
    init,
  ) => {
    const r = await fetch(url, init);
    // 設定を書き戻している間に、人が言語を変える
    if (init?.method === "PUT" && !once) {
      once = true;
      a.set({ language: "ja" });
    }
    return r;
  };
  await a.sync.sync();
  await a.sync.idle();
  assert.equal(a.settings.language, "ja");
  // 続けて走る同期で、手元の値を送る
  await a.sync.sync();
  await a.sync.idle();
  assert.equal(a.settings.language, "ja");
  const saved = JSON.parse(
    server.blobs.get("user_a/settings.json")!.data.toString(),
  );
  assert.equal(saved.entries.language.value, "ja");
  assert.equal(saved.entries.trackers.value, "block");
});

test("受け取らない項目（新しい版の項目など）は、当てずにそのまま残して書き戻す", async () => {
  const server = fakeServer();
  const clock = { now: 1000 };
  const a = device(server, { id: "u1" }, clock);
  const future = { at: 10, value: { anything: true } };
  server.blobs.set("u1/settings.json", { data: Buffer.from(JSON.stringify({ v: 1, entries: { futureSetting: future, trackers: { at: 10, value: "send" } } })), generation: 500 });
  a.set({ language: "en" });
  await a.sync.sync();
  await a.sync.idle();
  a.sync.stop();
  const doc = JSON.parse(server.blobs.get("u1/settings.json")!.data.toString());
  assert.deepEqual(doc.entries.futureSetting, future);
  assert.equal(doc.entries.language.value, "en");
  assert.equal(a.settings.futureSetting, undefined);
});

test("受信の非同期反映が終わるまで同期を確定せず、反映失敗を呼び出し側へ返す", async () => {
  const { syncDoc } = await import('./account-sync.ts');
  const remote = mergeDoc({ language: 'en' }, undefined, null, 1).doc;
  let entered!: () => void, release!: () => void;
  const began = new Promise<void>((r) => { entered = r; });
  const wait = new Promise<void>((r) => { release = r; });
  const store = { get: async () => ({ data: Buffer.from(JSON.stringify(remote)), generation: '1' }), put: async () => '2' };
  let finished = false;
  const pending = syncDoc(store, 'settings', { read: () => ({}), accept: () => true, apply: async () => { entered(); await wait; } }, undefined, () => 2).then(() => { finished = true; });
  await began;
  assert.equal(finished, false);
  release();
  await pending;
  assert.equal(finished, true);
  await assert.rejects(syncDoc(store, 'settings', { read: () => ({}), accept: () => true, apply: async () => { throw new Error('apply failed'); } }, undefined, () => 2), /apply failed/);
});

test("端末の承認を待つ間の速い確認は 10 分まで（承認しない端末がずっと 4 秒おきに来ない）。操作したら数え直す", async () => {
  const server = fakeServer();
  const clock = { now: 1_000 };
  const vault = { waiting: () => true, status: () => ({ state: "waiting" }), sync: async () => {}, request: () => {} };
  const sync = new AccountSync({
    serverUrl: () => "https://server.test",
    user: () => "u1",
    token: async () => "u1",
    fetch: server.fetch,
    enabled: () => true,
    dir: fs.mkdtempSync(path.join(os.tmpdir(), "echo-sync-")),
    readSettings: () => ({}),
    writeSettings: () => {},
    onBookmarks: () => {},
    onChange: () => {},
    now: () => clock.now,
    vault: vault as unknown as NonNullable<ConstructorParameters<typeof AccountSync>[0]["vault"]>,
  });
  const fast = () => (sync as unknown as { pairTimer: unknown }).pairTimer !== null;
  await sync.sync();
  assert.equal(fast(), true);
  clock.now += 9 * 60 * 1000;
  await sync.sync();
  assert.equal(fast(), true);
  clock.now += 2 * 60 * 1000;
  await sync.sync();
  assert.equal(fast(), false);
  // 人が承認の操作をしたら、また速く見に行く
  await sync.vaultAction({ type: "confirm", ok: true });
  assert.equal(fast(), true);
  sync.stop();
});

test("向け先のサーバーが替わったら、前回の記録を持ち越さず、手元の設定とお気に入りを新しいサーバーへ送る", async () => {
  const old = fakeServer();
  const user = { id: "user_a" as string | null };
  const clock = { now: 1000 };
  const a = device(old, user, clock);
  a.set({ trackers: "send", language: "en" });
  addBookmark(a.dir, { title: "Mail", url: "https://mail.test/" });
  await a.sync.sync();
  await a.sync.idle();
  // 空の新しいサーバーへ。手元は何も変えていない
  const fresh = fakeServer();
  a.move(fresh, "https://prod.test");
  clock.now = 2000;
  await a.sync.sync();
  await a.sync.idle();
  assert.equal(a.statuses.at(-1)?.state, "idle");
  // 新しいサーバーにだけつないだ端末にも届く
  const b = device(fresh, user, clock);
  b.move(fresh, "https://prod.test");
  clock.now = 3000;
  await b.sync.sync();
  await b.sync.idle();
  assert.equal(b.settings.trackers, "send");
  assert.equal(b.settings.language, "en");
  assert.deepEqual(listBookmarks(b.dir).map((x) => x.url), ["https://mail.test/"]);
});

test("前の版の記録（サーバーなし）は、これまでの既定のサーバーのものとして続ける", () => {
  assert.equal(sameServer(undefined, PREVIOUS_DEFAULT_SERVER_URL), true);
  assert.equal(sameServer(undefined, `${PREVIOUS_DEFAULT_SERVER_URL}/`), true);
  assert.equal(sameServer(undefined, "https://api.gnosis-echo.com"), false);
  assert.equal(sameServer("https://api.gnosis-echo.com", "https://api.gnosis-echo.com/"), true);
});

/** 一覧だけを返す偽の fetch。page(after) がそのページの本文 */
function listingFetch(page: (after: string, calls: number) => unknown, status = 200): SyncFetch {
  let calls = 0;
  return async (url) => {
    const after = new URL(url).searchParams.get("after") ?? "";
    const body = page(after, ++calls);
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => null },
      arrayBuffer: async () => new ArrayBuffer(0),
      json: async () => body,
    };
  };
}

test("1001 件の箱の一覧を、サーバーが切ったところから最後まで読む", async () => {
  const entries = Array.from({ length: 1001 }, (_, i) => ({
    name: `bookmarks/icons/${String(i).padStart(4, "0")}.png`,
    generation: "1",
  }));
  const cursor = entries[999].name;
  const asked: string[] = [];
  const client = new SyncClient({
    serverUrl: "https://sync.test",
    token: async () => "test-token",
    fetch: listingFetch((after) => {
      asked.push(after);
      return after
        ? { items: entries.slice(1000) }
        : { items: entries.slice(0, 1000), next: cursor };
    }),
  });
  assert.deepEqual(await client.list("bookmarks/icons"), entries);
  assert.deepEqual(asked, ["", cursor]);
});

test("続きが進まない・増え続けるサーバーでは一覧を使わず失敗にする", async () => {
  const stuck = new SyncClient({
    serverUrl: "https://sync.test",
    token: async () => "test-token",
    fetch: listingFetch(() => ({ items: [{ name: "a/b", generation: "1" }], next: "a/b" })),
  });
  await assert.rejects(stuck.list("a"), /同期のサーバーが失敗/);
  let calls = 0;
  const growing = new SyncClient({
    serverUrl: "https://sync.test",
    token: async () => "test-token",
    fetch: listingFetch((_after, n) => {
      calls = n;
      const name = `a/${String(n).padStart(7, "0")}`;
      return { items: [{ name, generation: "1" }], next: name };
    }),
  });
  await assert.rejects(growing.list("a"), /同期のサーバーが失敗/);
  assert.equal(calls, 1000);
});

test("箱の上限を超えた書き込みは、使えないアカウントと分けて伝える", async () => {
  const client = (error: string) =>
    new SyncClient({
      serverUrl: "https://sync.test",
      token: async () => "test-token",
      fetch: listingFetch(() => ({ error }), 403),
    });
  await assert.rejects(client("over_quota").put("a/b", new Uint8Array([1]), "0"), /いっぱい/);
  await assert.rejects(client("not_available").put("a/b", new Uint8Array([1]), "0"), /使えません/);
});
