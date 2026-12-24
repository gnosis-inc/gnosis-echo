// 秘密の共有（vault.ts）。サーバーは /v1/blobs と同じ約束の偽物を手元に持ち、端末 2〜3 台で承認・外す・すり替えを確かめる
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AccountSync, type SyncFetch } from "./account-sync.ts";
import { Vault, type SecretSource, type VaultDeps, type VaultStatus } from "./vault.ts";
import { loginSecretSources } from "../browser/login-sync.ts";
import { replaceHostCookies, sessionSecretSource } from "../browser/session-sync.ts";
import { addAuthenticator, commonLoginPath, listAuthenticators, readSharedLogin, writeSharedLogin, type LoginSecretStore, type StorageState } from "@gnosis-echo/core";
import { aiSecretSource } from "../ai/ai-sync.ts";
import crypto from "node:crypto";
import { deviceMac, newDeviceKeys, newNonce, pairCommit, sealItem, wrapDataKey, decodeEchoKey, openEchoBox, EchoBoxError, type CiBox } from "@gnosis-echo/core";
import type { AiConnection, AiSettings } from "@gnosis-echo/ai";

function fakeServer() {
  const blobs = new Map<string, { data: Buffer; generation: number }>();
  /** 共有を読むだけのトークン（token → { id, user, device }） */
  const vaultTokens = new Map<string, { id: string; user: string; box: string }>();
  let gen = 0;
  const reply = (status: number, body?: unknown, headers: Record<string, string> = {}) => {
    const data = Buffer.isBuffer(body) ? body : Buffer.from(body === undefined ? "" : JSON.stringify(body));
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
      arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.length) as ArrayBuffer,
      json: async () => JSON.parse(data.toString()),
    };
  };
  const fetch: SyncFetch = async (url, init = {}) => {
    const u = new URL(url);
    if (u.pathname === "/.well-known/gnosis-echo") return reply(200, { protocol: 1, features: ["blobs"] });
    let user = (init.headers?.authorization ?? "").replace(/^Bearer /, "");
    if (user.startsWith("echo_vault_")) {
      // 読むだけのトークン: vault/ の下の GET だけ
      const vt = vaultTokens.get(user);
      const path = u.pathname === "/v1/blobs" ? `${u.searchParams.get("prefix")}/` : decodeURIComponent(u.pathname.slice("/v1/blobs/".length));
      if (!vt || (init.method ?? "GET") !== "GET" || !u.pathname.startsWith("/v1/blobs") || !path.startsWith(`vault/ci/${vt.box}/`)) return reply(401);
      user = vt.user;
    } else if (u.pathname === "/v1/vault-tokens" && init.method === "POST") {
      const body = JSON.parse(Buffer.from(init.body ?? new Uint8Array()).toString());
      const id = crypto.randomBytes(6).toString("hex");
      const token = `echo_vault_${crypto.randomBytes(18).toString("base64url")}`;
      vaultTokens.set(token, { id, user, box: body.box });
      return reply(201, { id, token, box: body.box, label: body.label, createdAt: new Date().toISOString() });
    } else if (u.pathname.startsWith("/v1/vault-tokens/") && init.method === "DELETE") {
      const id = u.pathname.slice("/v1/vault-tokens/".length);
      for (const [k, v] of vaultTokens) if (v.id === id && v.user === user) vaultTokens.delete(k);
      return reply(204);
    }
    if (u.pathname === "/v1/blobs") {
      const prefix = `${user}/${u.searchParams.get("prefix")}/`;
      return reply(200, {
        items: [...blobs.entries()].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => ({ name: k.slice(user.length + 1), generation: String(v.generation) })),
      });
    }
    const key = `${user}/${decodeURIComponent(u.pathname.slice("/v1/blobs/".length))}`;
    const cur = blobs.get(key);
    const method = init.method ?? "GET";
    if (method === "GET") return cur ? reply(200, cur.data, { etag: `"${cur.generation}"` }) : reply(404);
    if (method === "DELETE") {
      if (!cur) return reply(404);
      if (Number(/\d+/.exec(init.headers?.["if-match"] ?? "")?.[0]) !== cur.generation) return reply(412);
      blobs.delete(key);
      return reply(204);
    }
    const want = init.headers?.["if-none-match"] === "*" ? 0 : Number(/\d+/.exec(init.headers?.["if-match"] ?? "")?.[0]);
    if ((cur?.generation ?? 0) !== want) return reply(412);
    blobs.set(key, { data: Buffer.from(init.body ?? new Uint8Array()), generation: ++gen });
    return reply(200, { generation: String(gen) });
  };
  return { fetch, blobs, vaultTokens };
}

/** OS の鍵の代わり（印を付けて裏返すだけ。開けないものは null） */
const crypt = {
  encrypt: (plain: string) => Buffer.from(`sealed:${plain}`),
  decrypt: (data: Buffer) => (data.toString().startsWith("sealed:") ? data.toString().slice(7) : null),
};
const KEY_MARK = "k!";

function device(server: ReturnType<typeof fakeServer>, name: string, user = "user-1", extra?: (dir: string) => SecretSource[], ciContent?: VaultDeps["ciContent"]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "echo-vault-"));
  let settings: AiSettings & { secrets?: boolean } = { secrets: true };
  const vault = new Vault({
    dir,
    crypt,
    deviceName: () => name,
    sources: () =>
      settings.secrets
        ? [
            aiSecretSource({
              read: () => settings,
              write: (p) => (settings = { ...settings, ...p }),
              open: (s) => (s.startsWith(KEY_MARK) ? s.slice(KEY_MARK.length) : null),
              seal: (p) => KEY_MARK + p,
            }),
            ...(extra?.(dir) ?? []),
          ]
        : [],
    ciContent,
  });
  let s: VaultStatus | undefined;
  const at = { server, url: "https://server.test" };
  const sync = new AccountSync({
    serverUrl: () => at.url,
    user: () => user,
    token: async () => user,
    fetch: (u, i) => at.server.fetch(u, i),
    enabled: () => true,
    dir,
    readSettings: () => ({}),
    writeSettings: () => {},
    onBookmarks: () => {},
    onChange: (st) => (s = st.vault),
    vault,
  });
  return {
    dir,
    sync,
    get vault() {
      return s!;
    },
    get settings() {
      return settings;
    },
    set settings(v) {
      settings = v;
    },
    async run() {
      await sync.sync();
      await sync.idle();
      sync.stop();
    },
    dev(n: string) {
      return s!.devices!.find((d) => d.name === n)!;
    },
    /** 手元の項目を消したあと、その種類の前回の記録を忘れる（共有の持ち主がサインアウトしたとき） */
    forget(kinds: string[]) {
      vault.forgetBases(kinds);
    },
    unsent(kinds: string[]) {
      return vault.unsent(kinds);
    },
    /** 向け先のサーバーを替える（ECHO_SERVER_URL・既定の変更） */
    move(to: ReturnType<typeof fakeServer>, url: string) {
      at.server = to;
      at.url = url;
    },
  };
}

const conn = (id: string, key: string, extra: Partial<AiConnection> = {}): AiConnection => ({
  id,
  label: id,
  kind: "anthropic",
  apiKey: KEY_MARK + key,
  model: "m",
  ...extra,
});

/** b を a で承認する（両方の画面で同じ番号を見比べる） */
async function pair(a: ReturnType<typeof device>, b: ReturnType<typeof device>) {
  await b.run();
  assert.equal(b.vault.state, "waiting");
  // 承認できる端末（A）がいるので、共有を作り直す道は出さない
  assert.equal(b.vault.alone, undefined);
  await a.run();
  const nb = a.dev(bName(b));
  assert.equal(nb.state, "new");
  await a.sync.vaultAction({ type: "start", id: nb.id });
  await a.sync.idle();
  assert.equal(a.dev(bName(b)).state, "offered");
  await b.run();
  assert.equal(b.vault.state, "confirm");
  await a.run();
  const shown = a.dev(bName(b));
  assert.equal(shown.state, "compare");
  assert.equal(shown.code, b.vault.code);
  await a.sync.vaultAction({ type: "approve", id: shown.id, pub: shown.pub });
  await a.sync.idle();
  await b.sync.vaultAction({ type: "confirm", ok: true });
  await b.sync.idle();
  a.sync.stop();
  b.sync.stop();
  assert.equal(b.vault.state, "ready");
}
const names = new WeakMap<object, string>();
const bName = (d: object) => names.get(d)!;
function named(server: ReturnType<typeof fakeServer>, name: string, user?: string, extra?: (dir: string) => SecretSource[]) {
  const d = device(server, name, user, extra);
  names.set(d, name);
  return d;
}

test("新しい端末を番号で承認すると、AI の接続がキーと一緒に届き、サーバーには平文が無い", async () => {
  const server = fakeServer();
  const a = named(server, "A");
  const b = named(server, "B");
  a.settings = { ...a.settings, aiConnections: [conn("c1", "secret-key-123")], aiDefaultConnection: "c1" };
  await a.run();
  assert.equal(a.vault.state, "ready");
  await pair(a, b);
  assert.deepEqual(b.settings.aiConnections, [conn("c1", "secret-key-123")]);
  assert.equal(b.settings.aiDefaultConnection, "c1");
  for (const v of server.blobs.values()) assert.ok(!v.data.toString().includes("secret-key-123"));
  // A でも B が共有中になる
  await a.run();
  assert.equal(a.dev("B").state, "ok");
  assert.equal(a.dev("B").by, "A");
});

test("一覧は丸ごと置き換えず、その端末にしかない接続は残る。消した接続だけ消える", async () => {
  const server = fakeServer();
  const a = named(server, "A");
  const b = named(server, "B");
  a.settings = { ...a.settings, aiConnections: [conn("c1", "k1"), conn("c2", "k2")] };
  // ChatGPT プランと echo のサーバーの AI（キーが無く、ワークスペースごとに自動で出る）は運ばない
  b.settings = {
    ...b.settings,
    aiConnections: [conn("only-b", "kb"), conn("plan", "", { kind: "chatgpt", credential: "x" }), conn("echo-org_a", "", { kind: "echo", workspace: "org_a", models: [] })],
  };
  await a.run();
  await pair(a, b);
  await b.run();
  assert.deepEqual(b.settings.aiConnections!.map((c) => c.id).sort(), ["c1", "c2", "echo-org_a", "only-b", "plan"]);
  await a.run();
  assert.deepEqual(a.settings.aiConnections!.map((c) => c.id).sort(), ["c1", "c2", "only-b"]);
  a.settings = { ...a.settings, aiConnections: a.settings.aiConnections!.filter((c) => c.id !== "c2") };
  await a.run();
  await b.run();
  assert.deepEqual(b.settings.aiConnections!.map((c) => c.id).sort(), ["c1", "echo-org_a", "only-b", "plan"]);
});

test("番号が違えば「違う」で約束から作り直し、承認は受け取らない", async () => {
  const server = fakeServer();
  const a = named(server, "A");
  const b = named(server, "B");
  a.settings = { ...a.settings, aiConnections: [conn("c1", "k1")] };
  await a.run();
  await b.run();
  await a.run();
  await a.sync.vaultAction({ type: "start", id: a.dev("B").id });
  await a.sync.idle();
  await b.run();
  const first = b.vault.code;
  await b.sync.vaultAction({ type: "confirm", ok: false });
  await b.sync.idle();
  b.sync.stop();
  assert.equal(b.vault.state, "waiting");
  assert.equal(b.settings.aiConnections, undefined);
  // 作り直した約束で、もう一度始められる
  await a.run();
  assert.equal(a.dev("B").state, "new");
  assert.ok(first);
});

test("サーバーが新しい端末の公開鍵をすり替えると、承認する側に番号が出ず承認できない", async () => {
  const server = fakeServer();
  const a = named(server, "A");
  const b = named(server, "B");
  await a.run();
  await b.run();
  await a.run();
  await a.sync.vaultAction({ type: "start", id: a.dev("B").id });
  await a.sync.idle();
  await b.run();
  // 明かした後で、サーバーが別の鍵の組と、それに合う約束・乱数に差し替える
  const name = `user-1/vault/devices/${a.dev("B").id}.json`;
  const rec = JSON.parse(server.blobs.get(name)!.data.toString());
  const evil = newDeviceKeys();
  const nonce = newNonce();
  server.blobs.set(name, { data: Buffer.from(JSON.stringify({ ...rec, pub: evil.pub, commit: pairCommit(evil.pub, nonce), reveal: nonce })), generation: 999 });
  await a.run();
  assert.notEqual(a.dev("B").state, "compare");
  assert.equal(a.dev("B").code, undefined);
});

test("サーバーが古い中身を返すと、巻き戻しとして断る", async () => {
  const server = fakeServer();
  const a = named(server, "A");
  a.settings = { ...a.settings, aiConnections: [conn("c1", "old")] };
  await a.run();
  const name = "user-1/vault/items/ai.json";
  const old = server.blobs.get(name)!;
  a.settings = { ...a.settings, aiConnections: [conn("c1", "new")] };
  await a.run();
  server.blobs.set(name, { data: old.data, generation: 10_000 });
  await a.run();
  assert.match(a.vault.error ?? "", /前の版/);
  assert.equal(a.settings.aiConnections![0].apiKey, KEY_MARK + "new");
});

test("端末を外すと鍵を作り直し、外した端末は新しい中身を開けず承認待ちに戻る。残りの端末は続けて共有する", async () => {
  const server = fakeServer();
  const a = named(server, "A");
  const b = named(server, "B");
  const c = named(server, "C");
  a.settings = { ...a.settings, aiConnections: [conn("c1", "k1")] };
  await a.run();
  await pair(a, b);
  await pair(a, c);
  await a.run();
  await a.sync.vaultAction({ type: "revoke", id: a.dev("B").id });
  await a.sync.idle();
  a.sync.stop();
  assert.equal(a.vault.revoked, "B");
  a.settings = { ...a.settings, aiConnections: [conn("c1", "rotated")] };
  await a.run();
  await c.run();
  assert.equal(c.vault.state, "ready");
  assert.equal(c.settings.aiConnections![0].apiKey, KEY_MARK + "rotated");
  await b.run();
  assert.equal(b.vault.state, "waiting");
  assert.equal(b.settings.aiConnections![0].apiKey, KEY_MARK + "k1");
});

test("共有を選んでいなければ何もしない", async () => {
  const server = fakeServer();
  const a = named(server, "A");
  a.settings = { aiConnections: [conn("c1", "k1")] };
  await a.run();
  assert.equal(a.vault.state, "off");
  assert.equal([...server.blobs.keys()].filter((k) => k.includes("vault/")).length, 0);
});

test("サーバーが世代を上げただけでは、手元の鍵を捨てない（外された知らせが無ければ承認待ちに戻らない）", async () => {
  const server = fakeServer();
  const a = named(server, "A");
  const b = named(server, "B");
  a.settings = { ...a.settings, aiConnections: [conn("c1", "k1")] };
  await a.run();
  await pair(a, b);
  const meta = server.blobs.get("user-1/vault/meta.json")!;
  const m = JSON.parse(meta.data.toString());
  server.blobs.set("user-1/vault/meta.json", { data: Buffer.from(JSON.stringify({ ...m, epoch: m.epoch + 5 })), generation: 50_000 });
  await b.run();
  assert.equal(b.vault.state, "ready");
  assert.match(b.vault.error ?? "", /届いていません/);
  // 戻せば続けて使える
  server.blobs.set("user-1/vault/meta.json", meta);
  b.settings = { ...b.settings, aiConnections: [conn("c1", "k2")] };
  await b.run();
  assert.equal(b.vault.error, undefined);
});

test("同じ版で違う中身を返されたら断る（サーバーが 2 台に別々の書き込みを受け付けたふりをした）", async () => {
  const server = fakeServer();
  const a = named(server, "A");
  const b = named(server, "B");
  a.settings = { ...a.settings, aiConnections: [conn("c1", "k1")] };
  await a.run();
  await pair(a, b);
  await a.run();
  const name = "user-1/vault/items/ai.json";
  const before = server.blobs.get(name)!;
  a.settings = { ...a.settings, aiConnections: [conn("c1", "from-a")] };
  await a.run();
  const fromA = server.blobs.get(name)!;
  server.blobs.set(name, before);
  b.settings = { ...b.settings, aiConnections: [conn("c1", "from-b")] };
  await b.run();
  assert.equal(JSON.parse(server.blobs.get(name)!.data.toString()).seq, JSON.parse(fromA.data.toString()).seq);
  server.blobs.set(name, { data: fromA.data, generation: 60_000 });
  await b.run();
  assert.match(b.vault.error ?? "", /同じ版で違う/);
  assert.equal(b.settings.aiConnections![0].apiKey, KEY_MARK + "from-b");
});

test("断った端末も、新しい端末でやり直せば（約束が変わるので）また承認できる", async () => {
  const server = fakeServer();
  const a = named(server, "A");
  const b = named(server, "B");
  await a.run();
  await b.run();
  await a.run();
  const d = a.dev("B");
  await a.sync.vaultAction({ type: "deny", id: d.id, commit: d.commit! });
  await a.sync.idle();
  a.sync.stop();
  assert.equal(a.vault.devices!.some((x) => x.name === "B"), false);
  await b.sync.vaultAction({ type: "confirm", ok: false });
  await b.sync.idle();
  b.sync.stop();
  await a.run();
  assert.equal(a.dev("B").state, "new");
});

test("共有を切ったら、通信を待っている途中でもそれ以上送らない", async () => {
  const server = fakeServer();
  const a = named(server, "A");
  a.settings = { ...a.settings, aiConnections: [conn("c1", "k1")] };
  await a.run();
  const name = "user-1/vault/items/ai.json";
  const before = server.blobs.get(name)!.generation;
  a.settings = { ...a.settings, aiConnections: [conn("c1", "k2")] };
  // 中身を読みに行った直後に切る
  const fetch = server.fetch;
  (server as { fetch: SyncFetch }).fetch = async (url, init) => {
    const r = await fetch(url, init);
    if (url.includes("vault/items/ai.json") && (init?.method ?? "GET") === "GET") a.settings = { ...a.settings, secrets: false };
    return r;
  };
  await a.run();
  assert.equal(server.blobs.get(name)!.generation, before);
});

test("この端末の既定の AI は、ほかの端末の既定で書き換えない", async () => {
  const server = fakeServer();
  const a = named(server, "A");
  const b = named(server, "B");
  a.settings = { ...a.settings, aiConnections: [conn("c1", "k1"), conn("c2", "k2")], aiDefaultConnection: "c2" };
  b.settings = { ...b.settings, aiConnections: [conn("plan", "", { kind: "chatgpt", credential: "x" })], aiDefaultConnection: "plan" };
  await a.run();
  await pair(a, b);
  await b.run();
  assert.equal(b.settings.aiDefaultConnection, "plan");
  assert.equal(a.settings.aiDefaultConnection, "c2");
});

test("「承認からやり直す」は新しい端末としてやり直し、ほかの端末で承認し直せる", async () => {
  const server = fakeServer();
  const a = named(server, "A");
  const b = named(server, "B");
  a.settings = { ...a.settings, aiConnections: [conn("c1", "k1")] };
  await a.run();
  await pair(a, b);
  await b.sync.vaultAction({ type: "reset" });
  await b.sync.idle();
  b.sync.stop();
  assert.equal(b.vault.state, "waiting");
  await a.run();
  assert.equal(a.vault.devices!.filter((d) => d.name === "B").length, 1);
  assert.equal(a.dev("B").state, "new");
  await pair(a, b);
  assert.equal(b.vault.state, "ready");
});

test("承認できる端末が残っていないときは、共有を作り直せる", async () => {
  const server = fakeServer();
  const a = named(server, "A");
  a.settings = { ...a.settings, aiConnections: [conn("c1", "k1")] };
  await a.run();
  // 同じ PC を入れ直した（手元の鍵が無い）
  const again = named(server, "A");
  again.settings = { ...again.settings, aiConnections: [conn("c1", "k1")] };
  await again.run();
  assert.equal(again.vault.state, "waiting");
  // 共有している記録はこの端末と同じ名前だけ（入れ直した前の自分）なので、作り直せる
  assert.equal(again.vault.alone, true);
  await again.sync.vaultAction({ type: "rebuild" });
  await again.sync.idle();
  again.sync.stop();
  assert.equal(again.vault.state, "ready");
  assert.equal(again.vault.devices!.length, 1);
  // 前の端末は鍵が合わなくなり、承認からやり直す
  await a.run();
  assert.equal(a.vault.stuck, true);
});

test("鍵の作り直しを 2 回またいで休んでいた端末も、外されていなければ追いつく", async () => {
  const server = fakeServer();
  const a = named(server, "A");
  const b = named(server, "B");
  const c = named(server, "C");
  const d = named(server, "D");
  a.settings = { ...a.settings, aiConnections: [conn("c1", "k1")] };
  await a.run();
  await pair(a, b);
  await pair(a, c);
  await pair(a, d);
  await a.run();
  // B は休んでいる間に、A が C と D を順に外す
  await a.sync.vaultAction({ type: "revoke", id: a.dev("C").id });
  await a.sync.idle();
  await a.sync.vaultAction({ type: "revoke", id: a.dev("D").id });
  await a.sync.idle();
  a.sync.stop();
  a.settings = { ...a.settings, aiConnections: [conn("c1", "after-two")] };
  await a.run();
  await b.run();
  assert.equal(b.vault.error, undefined);
  assert.equal(b.settings.aiConnections![0].apiKey, KEY_MARK + "after-two");
});

test("鍵の作り直しで世代を取った直後に止まっても、次の同期で続きから仕上げる", async () => {
  const server = fakeServer();
  const a = named(server, "A");
  const b = named(server, "B");
  const c = named(server, "C");
  a.settings = { ...a.settings, aiConnections: [conn("c1", "k1")] };
  await a.run();
  await pair(a, b);
  await pair(a, c);
  await a.run();
  // meta の書き込みはサーバーに届くが、応答が途切れる
  const fetch = server.fetch;
  let cut = true;
  (server as { fetch: SyncFetch }).fetch = async (url, init) => {
    const r = await fetch(url, init);
    if (cut && url.endsWith("vault/meta.json") && init?.method === "PUT") {
      cut = false;
      throw new Error("network");
    }
    return r;
  };
  await a.sync.vaultAction({ type: "revoke", id: a.dev("B").id });
  await a.sync.idle();
  a.sync.stop();
  assert.ok(a.vault.error);
  await a.run();
  assert.equal(a.vault.error, undefined);
  assert.equal(a.vault.revoked, "B");
  await c.run();
  assert.equal(c.vault.error, undefined);
  await b.run();
  assert.equal(b.vault.state, "waiting");
});

test("外された端末が前の鍵で包んだ偽の鍵は、まだ同期していない端末も受け取らない", async () => {
  const server = fakeServer();
  const a = named(server, "A");
  const b = named(server, "B");
  const c = named(server, "C");
  a.settings = { ...a.settings, aiConnections: [conn("c1", "k1")] };
  await a.run();
  await pair(a, b);
  await pair(a, c);
  await a.run();
  const bId = a.dev("B").id;
  const cDev = a.dev("C");
  await a.sync.vaultAction({ type: "revoke", id: bId });
  await a.sync.idle();
  a.sync.stop();
  // B（前の鍵を持つ）が、自分の鍵で世代 2 を名乗り、C へ包んだ偽の鍵を置く
  const local = JSON.parse(fs.readFileSync(path.join(b.dir, "sync", "vault.json"), "utf8"));
  const open = (s: string) => Buffer.from(crypt.decrypt(Buffer.from(s, "base64"))!, "base64");
  const oldKey = open(local.key);
  const bPriv = open(local.priv).toString("utf8");
  const evil = crypto.randomBytes(32);
  const epoch = local.epoch + 1;
  server.blobs.set("user-1/vault/meta.json", { data: Buffer.from(JSON.stringify({ epoch, check: sealItem(evil, "user-1", epoch, 0, "meta", Buffer.from("gnosis-echo-vault")) })), generation: 70_000 });
  const wrap = {
    epoch,
    from: bId,
    fromPub: local.pub,
    key: wrapDataKey(evil, bPriv, { user: "user-1", fromId: bId, fromPub: local.pub, toId: cDev.id, toPub: cDev.pub, epoch }),
    prevMac: deviceMac(oldKey, bId, local.pub),
  };
  server.blobs.set(`user-1/vault/keys/${cDev.id}.json`, { data: Buffer.from(JSON.stringify({ wraps: [wrap] })), generation: 70_001 });
  await c.run();
  assert.equal(c.vault.stuck, true);
  assert.equal(c.vault.state, "ready");
});

test("保存したログインは値ごと届き、認証アプリの鍵は共有を選んだ端末にだけ届く（選んでいない端末は消さない）", async () => {
  const server = fakeServer();
  const ORIGIN = "https://mail.example.test";
  const stores = new Map<string, LoginSecretStore>();
  const storeOf = (dir: string): LoginSecretStore => {
    if (!stores.has(dir)) {
      const map = new Map<string, string>();
      stores.set(dir, { get: (n) => map.get(n) ?? null, strict: (n) => map.get(n) ?? null, set: (n, v) => void map.set(n, v), remove: (n) => void map.delete(n) });
    }
    return stores.get(dir)!;
  };
  const loginsDir = (dir: string) => path.join(dir, "common-sessions", "logins");
  const withLogins = (totp: boolean) => (dir: string) => loginSecretSources({ dir: () => loginsDir(dir), authDir: () => path.join(dir, "auth"), store: storeOf(dir), totp, onChange: () => {} });
  const a = named(server, "A", undefined, withLogins(true));
  const b = named(server, "B", undefined, withLogins(false));
  const c = named(server, "C", undefined, withLogins(true));
  const sp = (d: { dir: string }) => commonLoginPath(loginsDir(d.dir), ORIGIN)!;
  writeSharedLogin(
    sp(a),
    { login: { v: 2, origin: ORIGIN, loginUrl: `${ORIGIN}/login`, auto: true, savedAt: "2026-11-04T00:00:00.000Z", user: false }, password: "pw-123" },
    storeOf(a.dir),
  );
  addAuthenticator(path.join(a.dir, "auth"), { origin: ORIGIN, totp: "JBSWY3DPEHPK3PXP" }, storeOf(a.dir));
  const keysOf = (d: { dir: string }) => listAuthenticators(path.join(d.dir, "auth")).length;
  await a.run();
  await pair(a, b);
  await pair(a, c);
  await b.run();
  await c.run();
  assert.equal(readSharedLogin(sp(b), storeOf(b.dir))?.password, "pw-123");
  assert.equal(keysOf(b), 0);
  assert.equal(keysOf(c), 1);
  for (const v of server.blobs.values()) assert.ok(!v.data.toString().includes("pw-123") && !v.data.toString().includes("JBSWY3DP"));
  // B がログインを変えて送っても、認証アプリの鍵の文書には触らない
  await b.run();
  await c.run();
  assert.equal(keysOf(c), 1);
});

test("共通のセッションの Cookie が届き、サーバーには平文が無い", async () => {
  const server = fakeServer();
  const states = new Map<string, StorageState>();
  const withSessions = (dir: string) => [
    sessionSecretSource({
      read: () => states.get(dir) ?? { cookies: [], origins: [] },
      apply: (by) => states.set(dir, replaceHostCookies(states.get(dir) ?? { cookies: [], origins: [] }, by)),
    }),
  ];
  const a = named(server, "A", undefined, withSessions);
  const b = named(server, "B", undefined, withSessions);
  states.set(a.dir, { cookies: [{ name: "SID", value: "session-secret-1", domain: ".mail.example.test", path: "/", expires: -1, httpOnly: true, secure: true, sameSite: "Lax" }], origins: [] });
  await a.run();
  await pair(a, b);
  assert.equal(states.get(b.dir)?.cookies[0].value, "session-secret-1");
  for (const v of server.blobs.values()) assert.ok(!v.data.toString().includes("session-secret-1"));
});

test("CI の鍵: テスト先の箱に選んだ秘密だけが入り、echo の鍵 1 本で開ける。中身を変えると置き直し、外すとトークンと箱が消える", async () => {
  const server = fakeServer();
  let secrets: Record<string, { value: string; origins: string[] }> = { PW: { value: "pw-secret-1", origins: ["https://app.test"] } };
  const ciContent: VaultDeps["ciContent"] = (target, kinds): CiBox => {
    if (target !== "/work/demo") throw new Error("no such target");
    const conns = (a.settings.aiConnections ?? []).filter((c) => kinds.ai.includes(c.id));
    return { v: 1, target: "デモ", at: new Date().toISOString(), ...(conns.length ? { ai: conns.map((c) => ({ id: c.id, label: c.label, kind: "anthropic" as const, apiKey: c.apiKey.slice(KEY_MARK.length), model: c.model })) } : {}), ...(kinds.secrets ? { secrets } : {}) };
  };
  const a = device(server, "A", "user-1", undefined, ciContent);
  a.settings = { ...a.settings, aiConnections: [conn("c1", "sk-secret-1"), conn("c2", "sk-other-2")], aiDefaultConnection: "c1" };
  await a.run();
  assert.equal(a.vault.state, "ready");

  await a.sync.vaultAction({ type: "ci", name: "GitHub Actions", target: "/work/demo", kinds: { ai: ["c1"], secrets: true } });
  const shown = a.vault.ciKey!;
  assert.ok(shown, JSON.stringify(a.vault));
  const k = decodeEchoKey(shown.key)!;
  assert.ok(k, "echo の鍵として読める");
  assert.equal(k.box, shown.box);
  assert.deepEqual(a.vault.ci?.map((c) => ({ name: c.name, target: c.target, kinds: c.kinds, mine: c.mine })), [{ name: "GitHub Actions", target: "デモ", kinds: { ai: ["c1"], secrets: true }, mine: true }]);

  // echo の鍵だけで箱を開ける。選んだ接続とテストの秘密だけが入っている（c2 は入らない）
  const viaKey = (u: string, i: { headers: Record<string, string> }) => server.fetch(u, i);
  const box = await openEchoBox(k, viaKey);
  assert.deepEqual(box.ai?.map((c) => [c.id, c.apiKey]), [["c1", "sk-secret-1"]]);
  assert.deepEqual(box.secrets, secrets);
  // 箱の鍵はサーバーに無く、箱の中身も平文で無い
  const dump = [...server.blobs.values()].map((b) => b.data.toString()).join("\n");
  assert.ok(!dump.includes(k.key) && !dump.includes("pw-secret-1") && !dump.includes("sk-secret-1"));
  // トークンでは箱の外（共有の本体・一覧）を読めない
  const get = (name: string) => server.fetch(`https://server.test/v1/blobs/${name}`, { headers: { authorization: `Bearer ${k.token}` } });
  assert.equal((await get("vault/meta.json")).status, 401);
  assert.equal((await get("vault/items/ai.json")).status, 401);
  assert.equal((await get("vault/items/ci.json")).status, 401);

  // 次の操作で見せた鍵は消える
  await a.sync.vaultAction({ type: "confirm", ok: true });
  assert.equal(a.vault.ciKey, undefined);

  // テストの秘密を変えると、次の同期で箱を置き直す
  secrets = { PW: { value: "pw-secret-2", origins: ["https://app.test"] } };
  await a.run();
  assert.equal((await openEchoBox(k, viaKey)).secrets?.PW.value, "pw-secret-2");

  // ほかの端末を足して外す（共有の本体の鍵の作り直し）。CI の鍵はそのまま使え、一覧も残る
  const b = named(server, "B");
  names.set(a, "A");
  await pair(a, b);
  await a.sync.vaultAction({ type: "revoke", id: a.dev("B").id });
  assert.equal((await openEchoBox(k, viaKey)).secrets?.PW.value, "pw-secret-2");
  assert.equal(a.vault.ci?.length, 1);

  // CI の鍵を外すと、トークンと箱が消える
  await a.sync.vaultAction({ type: "ci-revoke", box: k.box });
  assert.equal(server.vaultTokens.size, 0);
  await assert.rejects(openEchoBox(k, viaKey), EchoBoxError);
  assert.ok(![...server.blobs.keys()].some((n) => n.includes(`vault/ci/${k.box}/`)));
  assert.equal(a.vault.ci, undefined);
});

test("CI の鍵: 入れるものを選ばない・テスト先を読めないときは作らず、トークンも箱も残さない", async () => {
  const server = fakeServer();
  const a = device(server, "A", "user-1", undefined, () => {
    throw new Error("テスト先がありません");
  });
  await a.run();
  await a.sync.vaultAction({ type: "ci", name: "CI", target: "/nope", kinds: { ai: [], secrets: false } });
  assert.match(a.vault.error ?? "", /1 つ以上/);
  await a.sync.vaultAction({ type: "ci", name: "CI", target: "/nope", kinds: { ai: [], secrets: true } });
  assert.match(a.vault.error ?? "", /テスト先がありません/);
  assert.equal(server.vaultTokens.size, 0);
  assert.ok(![...server.blobs.keys()].some((n) => n.includes("vault/ci/")));
});

test("向け先のサーバーが替わっても共有を止めず、承認し直さずに新しいサーバーで続ける", async () => {
  const old = fakeServer();
  const a = named(old, "A");
  const b = named(old, "B");
  a.settings = { ...a.settings, aiConnections: [conn("c1", "secret-key-123")], aiDefaultConnection: "c1" };
  await a.run();
  await pair(a, b);
  // 空の新しいサーバーへ。A が先に移る（手元の鍵で置き直し、変えていない秘密も送る）
  const fresh = fakeServer();
  a.move(fresh, "https://prod.test");
  await a.run();
  assert.equal(a.vault.state, "ready");
  assert.equal(a.vault.error, undefined);
  for (const v of fresh.blobs.values()) assert.ok(!v.data.toString().includes("secret-key-123"));
  // B も移ると、承認し直さずに続けて受け取れる
  b.move(fresh, "https://prod.test");
  a.settings = { ...a.settings, aiConnections: [conn("c1", "secret-key-123"), conn("c2", "secret-key-456")] };
  await a.run();
  await b.run();
  assert.equal(b.vault.state, "ready");
  assert.equal(b.vault.error, undefined);
  assert.deepEqual(b.settings.aiConnections?.map((c) => c.id).sort(), ["c1", "c2"]);
});

test("手元から消した種類の前回の記録を忘れると、ほかの端末からは消えず、次の同期でサーバーから戻る", async () => {
  const server = fakeServer();
  const a = named(server, "A");
  const b = named(server, "B");
  a.settings = { ...a.settings, aiConnections: [conn("c1", "k1")] };
  await a.run();
  await pair(a, b);
  await b.run();
  assert.deepEqual(b.settings.aiConnections!.map((c) => c.id), ["c1"]);
  // 送り終えていれば「未送信」は無い。手元を変えると未送信になる
  assert.deepEqual(b.unsent(["ai"]), []);
  b.settings = { ...b.settings, aiConnections: [conn("c1", "k1"), conn("c9", "k9")] };
  assert.deepEqual(b.unsent(["ai"]), ["ai"]);
  // B から消して記録も忘れる → B に戻り、A にも残る
  b.settings = { ...b.settings, aiConnections: [] };
  b.forget(["ai"]);
  await b.run();
  assert.deepEqual(b.settings.aiConnections!.map((c) => c.id), ["c1"]);
  await a.run();
  assert.deepEqual(a.settings.aiConnections!.map((c) => c.id), ["c1"]);
});
