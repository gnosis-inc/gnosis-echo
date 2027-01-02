// スマホとつなぐ（#1439）。サーバーは protocol の blobs と vault-tokens（scope: mobile）の約束どおりの偽物を手元に持つ
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { vaultTokenAllows, type VaultTokenScope } from "@gnosis-echo/protocol";
import { SyncClient, type SyncFetch } from "./account-sync.ts";
import { fitAnswer, mobileCallId, type MobileAnswer, type MobileCall, type MobileCallSource } from "./mobile-calls.ts";
import { MOBILE_LINK_SCHEME, MOBILE_PENDING_MS, MobileLink, grantKey, mobileBlob, openMobile, sealMobile, type MobileCallContext, type MobileDevice, type MobileStatus, type MobileTotp } from "./mobile-link.ts";

const SIGNED_IN = "signed-in";

function fakeServer(features = ["blobs", "vault-tokens", "mobile"]) {
  const blobs = new Map<string, { data: Buffer; generation: number }>();
  const tokens = new Map<string, { id: string; box: string; scope: VaultTokenScope }>();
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
    const method = init.method ?? "GET";
    if (u.pathname === "/.well-known/gnosis-echo") return reply(200, { protocol: 1, features });
    const bearer = (init.headers?.authorization ?? "").replace(/^Bearer /, "");
    const vt = tokens.get(bearer);
    if (bearer !== SIGNED_IN && !(vt && vaultTokenAllows(method, u.pathname, u.searchParams.get("prefix"), vt.box, vt.scope))) return reply(401);
    if (u.pathname === "/v1/vault-tokens" && method === "POST") {
      const b = JSON.parse(Buffer.from(init.body!).toString()) as { box: string; scope?: VaultTokenScope };
      if (b.scope === "mobile" && !features.includes("mobile")) return reply(400, { error: "bad_request" });
      const token = `echo_vault_${crypto.randomBytes(8).toString("hex")}`;
      const id = crypto.randomBytes(6).toString("hex");
      tokens.set(token, { id, box: b.box, scope: b.scope ?? "ci" });
      return reply(201, { id, token, box: b.box, createdAt: "now" });
    }
    if (u.pathname.startsWith("/v1/vault-tokens/") && method === "DELETE") {
      const id = u.pathname.split("/").pop();
      for (const [k, v] of tokens) if (v.id === id) tokens.delete(k);
      return reply(204);
    }
    if (u.pathname === "/v1/blobs") {
      const prefix = `${u.searchParams.get("prefix")}/`;
      return reply(200, { items: [...blobs.entries()].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => ({ name: k, generation: String(v.generation) })) });
    }
    const key = decodeURIComponent(u.pathname.slice("/v1/blobs/".length));
    const cur = blobs.get(key);
    if (method === "GET") return cur ? reply(200, cur.data, { etag: `"${cur.generation}"` }) : reply(404);
    const want = init.headers?.["if-none-match"] === "*" ? 0 : Number(/\d+/.exec(init.headers?.["if-match"] ?? "")?.[0]);
    if ((cur?.generation ?? 0) !== want) return reply(412);
    if (method === "DELETE") {
      blobs.delete(key);
      return reply(204);
    }
    blobs.set(key, { data: Buffer.from(init.body!), generation: ++gen });
    return reply(200, { generation: String(gen) });
  };
  return { fetch, blobs, tokens };
}

/** 中身をそのまま「暗号化」したことにする OS の鍵 */
const crypt = { encrypt: (s: string) => Buffer.from(`sealed:${s}`), decrypt: (b: Buffer) => b.toString().replace(/^sealed:/, "") };

function setup(o: { tickWaitMs?: number; features?: string[]; totps?: () => MobileTotp[]; calls?: (ctx: MobileCallContext) => MobileCallSource[] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mobile-link-"));
  const server = fakeServer(o.features);
  let now = 1_000_000;
  let user: string | null = "user_1";
  const client = new SyncClient({ serverUrl: "https://api.example", token: async () => SIGNED_IN, fetch: (u, i) => server.fetch(u, i) });
  const link = new MobileLink({
    dir,
    crypt,
    client: async () => client,
    user: () => user,
    pcName: () => "仕事の Mac",
    totps: o.totps ?? (() => [{ id: "a1", site: "github.com", user: "me", totp: "JBSWY3DPEHPK3PXP" }]),
    ...(o.calls ? { calls: o.calls } : {}),
    ...(o.tickWaitMs ? { tickWaitMs: o.tickWaitMs } : {}),
    now: () => now,
  });
  return { dir, server, many: link, link: single(link), advance: (ms: number) => (now += ms), signIn: (u: string | null) => (user = u) };
}

/** 1 台だけつないでいるときの様子（無ければ state は none） */
type One = Omit<MobileDevice, "state"> & { state: MobileDevice["state"] | "none" };
function one(s: MobileStatus): One {
  assert.ok(s.devices.length <= 1, "1 台だけ");
  const d = s.devices[0];
  const error = d?.error ?? s.error;
  return d ? { ...d, ...(error ? { error } : {}) } : { id: "", state: "none", totp: true, ...(error ? { error } : {}) };
}
/** 1 台だけのテストで、id を渡さずに操作する */
function single(link: MobileLink) {
  const id = () => link.status().devices[0]?.id ?? "";
  return {
    start: async () => one(await link.start()),
    tick: async () => one(await link.tick()),
    confirm: async () => one(await link.confirm(id())),
    remove: async () => one(await link.remove(id())),
    setTotp: async (on: boolean) => one(await link.setTotp(id(), on)),
    setApprove: async (on: boolean) => one(await link.setApprove(id(), on)),
    interval: () => link.interval(),
  };
}

type Box = { token: string; box: string; key: Buffer; client: SyncClient };

/** QR の文字を読む（受付の箱） */
function scan(text: string, server: ReturnType<typeof fakeServer>) {
  assert.ok(text.startsWith(MOBILE_LINK_SCHEME));
  const p = JSON.parse(Buffer.from(text.slice(MOBILE_LINK_SCHEME.length), "base64url").toString()) as { s: string; t: string; b: string; k: string; p: string; n: string };
  const box: Box = { token: p.t, box: p.b, key: Buffer.from(p.k, "base64url"), client: new SyncClient({ serverUrl: p.s, token: async () => p.t, fetch: server.fetch }) };
  return { p, box };
}

/** スマホと同じ: 鍵の組を作り、名乗りと公開鍵を受付の箱に置く */
async function join(text: string, server: ReturnType<typeof fakeServer>, name = "iPhone") {
  const { p, box } = scan(text, server);
  const ecdh = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = ecdh.publicKey.export({ format: "jwk" });
  const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]);
  const n = mobileBlob(box.box, "phone.json");
  const r = await box.client.put(n, sealMobile(box.key, n, { v: 1, name, pub: pub.toString("base64url") }), "0");
  return { p, pairing: box, priv: ecdh.privateKey, put: r };
}

/** grant.json を開く（開けなければ null） */
async function openGrant(pairing: Box, pcPub: string, priv: crypto.KeyObject, server: ReturnType<typeof fakeServer>): Promise<Box | null> {
  const n = mobileBlob(pairing.box, "grant.json");
  const got = await pairing.client.get(n);
  if (!got) return null;
  const env = JSON.parse(got.data.toString()) as { iv: string; data: string };
  const data = Buffer.from(env.data, "base64url");
  try {
    const d = crypto.createDecipheriv("aes-256-gcm", grantKey(priv, Buffer.from(pcPub, "base64url")), Buffer.from(env.iv, "base64url"));
    d.setAAD(Buffer.from(n));
    d.setAuthTag(data.subarray(data.length - 16));
    const g = JSON.parse(Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]).toString()) as { t: string; b: string; k: string };
    return { token: g.t, box: g.b, key: Buffer.from(g.k, "base64url"), client: new SyncClient({ serverUrl: "https://api.example", token: async () => g.t, fetch: server.fetch }) };
  } catch {
    return null;
  }
}

/** スマホが受け取る: 本当の箱に名乗りを置き、受け渡しを消す */
async function pickUp(j: Awaited<ReturnType<typeof join>>, server: ReturnType<typeof fakeServer>): Promise<Box> {
  const main = await openGrant(j.pairing, j.p.p, j.priv, server);
  assert.ok(main, "受け渡しを開ける");
  const n = mobileBlob(main.box, "phone.json");
  await main.client.put(n, sealMobile(main.key, n, { v: 1, name: "iPhone" }), "0");
  const g = await j.pairing.client.get(mobileBlob(j.pairing.box, "grant.json"));
  await j.pairing.client.del(mobileBlob(j.pairing.box, "grant.json"), g!.generation);
  return main;
}

const readTotp = async (b: Box) => {
  const got = await b.client.get(mobileBlob(b.box, "totp.json"));
  return got ? openMobile(b.key, mobileBlob(b.box, "totp.json"), got.data) : null;
};

/** つないで、スマホが受け取り、PC が受付を片づけたところまで */
async function linked(o: Parameters<typeof setup>[0] = {}) {
  const env = setup(o);
  const j = await join((await env.link.start()).link!, env.server);
  await env.link.tick();
  await env.link.confirm();
  const main = await pickUp(j, env.server);
  await env.link.tick();
  return { ...env, j, main };
}

test("包み: 同じ鍵と名前でだけ開け、名前の付け替え・書き換えは開けない", () => {
  const key = crypto.randomBytes(32);
  const body = sealMobile(key, "mobile/b/totp.json", { a: 1 });
  assert.deepEqual(openMobile(key, "mobile/b/totp.json", body), { a: 1 });
  assert.equal(openMobile(key, "mobile/b/pc.json", body), null, "別の名前へ付け替え");
  assert.equal(openMobile(crypto.randomBytes(32), "mobile/b/totp.json", body), null, "別の鍵");
  const env = JSON.parse(body.toString());
  const data = Buffer.from(env.data, "base64url");
  data[0] ^= 1;
  assert.equal(openMobile(key, "mobile/b/totp.json", Buffer.from(JSON.stringify({ ...env, data: data.toString("base64url") }))), null, "書き換え");
});

test("つなぐ: QR → スマホが来る → 人が認めるまで何も渡さない → 認めるとスマホだけが開ける本当の箱に鍵", async () => {
  const { server, link } = setup();
  const s = await link.start();
  assert.equal(s.state, "pending");
  assert.equal(s.error, undefined);
  const { p, box } = scan(s.link!, server);
  assert.equal(p.n, "仕事の Mac");
  const pc = await box.client.get(mobileBlob(box.box, "pc.json"));
  assert.deepEqual(openMobile(box.key, mobileBlob(box.box, "pc.json"), pc!.data), { v: 1, name: "仕事の Mac" });
  // ほかの場所は受付のトークンでは触れない
  await assert.rejects(box.client.get("settings.json"), /サインイン/);
  await assert.rejects(box.client.get("vault/items/totp.json"), /サインイン/);

  const j = await join(s.link!, server);
  const found = await link.tick();
  assert.equal(found.state, "found");
  assert.equal(found.phone?.name, "iPhone");
  assert.equal(found.link, undefined, "来たら QR はもう出さない");
  assert.equal(await j.pairing.client.get(mobileBlob(j.pairing.box, "grant.json")), null, "認めるまで渡さない");

  const ok = await link.confirm();
  assert.equal(ok.state, "linked");
  assert.equal(ok.waiting, true, "スマホが受け取るまで待つ");
  const main = await pickUp(j, server);
  assert.notEqual(main.box, j.pairing.box);
  assert.deepEqual(await readTotp(main), { v: 1, items: [{ id: "a1", site: "github.com", user: "me", totp: "JBSWY3DPEHPK3PXP" }] });
  const done = await link.tick();
  assert.equal(done.waiting, undefined);
  assert.equal(done.totpCount, 1);
  // 受付のトークンはもう効かない
  await assert.rejects(j.pairing.client.get(mobileBlob(j.pairing.box, "pc.json")), /サインイン/);
});

test("QR の写しを持つ人は、認めたあとの箱を読めない", async () => {
  const { server, link } = setup();
  const text = (await link.start()).link!;
  const j = await join(text, server);
  const copy = scan(text, server); // 写真に撮った人（同じ受付のトークンと鍵）
  await link.tick();
  await link.confirm();
  // 受け渡しは読めても、スマホの秘密鍵が無いので開けない
  const eve = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
  assert.equal(await openGrant(copy.box, j.p.p, eve, server), null);
  // 2 台目の名乗りは置けない（最初の 1 台だけ）
  const n = mobileBlob(copy.box.box, "phone.json");
  assert.equal(await copy.box.client.put(n, sealMobile(copy.box.key, n, { v: 1, name: "x" }), "0"), "conflict");
  await pickUp(j, server);
  await link.tick();
  await assert.rejects(copy.box.client.get(mobileBlob(copy.box.box, "grant.json")), /サインイン/, "受け取ったら受付ごと消える");
});

test("鍵を送るを切ると箱から消え、入れ直すと置き直す", async () => {
  const { link, main } = await linked();
  await link.setTotp(false);
  assert.equal(await readTotp(main), null);
  await link.setTotp(true);
  assert.ok(await readTotp(main));
});

test("外す: トークンと箱が消え、スマホは読めなくなる", async () => {
  const { server, link, main } = await linked();
  const s = await link.remove();
  assert.equal(s.state, "none");
  assert.equal(server.tokens.size, 0);
  assert.deepEqual([...server.blobs.keys()].filter((k) => k.startsWith("mobile/")), []);
  await assert.rejects(readTotp(main), /サインイン/);
});

test("スマホの側で外した（名乗りが消えた）ら、PC もトークンと箱を消す", async () => {
  const { server, link, main, advance } = await linked();
  const n = mobileBlob(main.box, "phone.json");
  const got = await main.client.get(n);
  await main.client.del(n, got!.generation);
  assert.equal((await link.tick()).state, "linked", "名乗りの確かめは 30 秒ごと");
  advance(30_000);
  assert.equal((await link.tick()).state, "none");
  assert.equal(server.tokens.size, 0);
});

test("QR は 10 分で消え、トークンも消す。期限を過ぎたら認められない", async () => {
  const a = setup();
  await a.link.start();
  a.advance(MOBILE_PENDING_MS + 1);
  assert.equal((await a.link.tick()).state, "none");
  assert.equal(a.server.tokens.size, 0);

  const b = setup();
  await join((await b.link.start()).link!, b.server);
  await b.link.tick();
  b.advance(MOBILE_PENDING_MS + 1);
  const s = await b.link.confirm();
  assert.equal(s.state, "none");
  assert.match(s.error ?? "", /時間が過ぎました/);
  assert.equal(b.server.tokens.size, 0);
});

test("認めたのにスマホが受け取らなければ、期限で全部消す", async () => {
  const { server, link, advance } = setup();
  await join((await link.start()).link!, server);
  await link.tick();
  await link.confirm();
  advance(MOBILE_PENDING_MS + 1);
  assert.equal((await link.tick()).state, "none");
  assert.equal(server.tokens.size, 0);
});

test("別のアカウントでサインインしている間は触らない（外したつもりで別のアカウントの箱を消さない）", async () => {
  const { server, link, signIn } = await linked();
  signIn("user_2");
  const s = await link.remove();
  assert.equal(s.state, "linked");
  assert.match(s.error ?? "", /つないだ echo アカウント/);
  assert.equal(server.tokens.size, 1);
  signIn("user_1");
  assert.equal((await link.remove()).state, "none");
});

test("スマホに対応していないサーバーでは、つなげない理由を出し何も残さない", async () => {
  const { server, link } = setup({ features: ["blobs", "vault-tokens"] });
  const s = await link.start();
  assert.equal(s.state, "none");
  assert.match(s.error ?? "", /スマホに対応していません/);
  assert.equal(server.tokens.size, 0);
});

test("認証アプリの鍵を読めない回は、前の中身を消さない", async () => {
  let fail = false;
  const { link, main } = await linked({
    totps: () => {
      if (fail) throw new Error("keychain");
      return [{ id: "a1", site: "x", totp: "JBSWY3DPEHPK3PXP" }];
    },
  });
  fail = true;
  await link.setTotp(true);
  const s = await link.tick();
  assert.match(s.error ?? "", /keychain/);
  assert.ok(await readTotp(main));
});

test("スマホの画面（apps/mobile/box.mjs）と同じ形: QR・名乗り・受け渡し・中身を互いに読める", async () => {
  // スマホの画面は型の無い素の JS なので、パスを変数にして読む（型は下で決める）
  const boxPath = "../../../../mobile/box.mjs";
  type Link = { server: string; token: string; box: string; key: string; pc: string; pcPub?: string };
  const box = (await import(boxPath)) as {
    parseLink: (text: string, allowed?: string[]) => Link;
    newPhoneKeys: () => Promise<{ pub: string; priv: JsonWebKey }>;
    openGrant: (pairing: Link, priv: JsonWebKey, text: string) => Promise<Link | null>;
    seal: (link: Link, name: string, value: unknown) => Promise<string>;
    open: (link: Link, name: string, text: string) => Promise<unknown>;
  };
  const { server, link } = setup();
  const text = (await link.start()).link!;
  const l = box.parseLink(text, ["https://api.example"]);
  assert.equal(l.pc, "仕事の Mac");
  assert.throws(() => box.parseLink(text, ["https://api.gnosis-echo.com"]), /server/, "決めたサーバー以外は読まない");
  const keys = await box.newPhoneKeys();
  const pairing = scan(text, server).box;
  const n = mobileBlob(l.box, "phone.json");
  await pairing.client.put(n, Buffer.from(await box.seal(l, "phone.json", { v: 1, name: "iPhone", pub: keys.pub })), "0");
  assert.equal((await link.tick()).phone?.name, "iPhone");
  await link.confirm();
  const grant = await pairing.client.get(mobileBlob(l.box, "grant.json"));
  const main = await box.openGrant(l, keys.priv, grant!.data.toString());
  assert.ok(main, "PC が包んだ受け渡しをスマホの画面で開ける");
  const totp = await new SyncClient({ serverUrl: "https://api.example", token: async () => main.token, fetch: server.fetch }).get(mobileBlob(main.box, "totp.json"));
  assert.deepEqual(await box.open(main, "totp.json", totp!.data.toString()), { v: 1, items: [{ id: "a1", site: "github.com", user: "me", totp: "JBSWY3DPEHPK3PXP" }] });
  assert.equal(await box.open(main, "pc.json", totp!.data.toString()), null, "名前の付け替え");
});

// ---- 呼び出しと答え（#1439 の ②） ----

/** スマホと同じ: 箱の calls/ を読んで開く */
async function readCalls(main: Box): Promise<Array<MobileCall & { v: number }>> {
  const prefix = mobileBlob(main.box, "calls");
  const out = [];
  for (const item of await main.client.list(prefix)) {
    const got = await main.client.get(item.name);
    out.push(openMobile(main.key, item.name, got!.data) as MobileCall & { v: number });
  }
  return out;
}

/** スマホと同じ: 答えを answers/<id>.json に置く */
async function answer(main: Box, value: Record<string, unknown>) {
  const n = mobileBlob(main.box, `answers/${String(value.id)}.json`);
  await main.client.put(n, sealMobile(main.key, n, { v: 1, ...value }), "0");
}

function callsHarness() {
  const got: MobileAnswer[] = [];
  let sources: MobileCallSource[] = [];
  const set = (calls: MobileCall[]) => {
    sources = calls.map((call) => ({ call, ...(call.kind === "notice" ? {} : { answer: (a: MobileAnswer) => void got.push(a) }) }));
  };
  return { got, set, calls: () => sources };
}

test("呼び出し: 待っているものが箱に並び、片付いたら消える。サーバーには中身が読めない", async () => {
  const h = callsHarness();
  const env = await linked({ calls: h.calls });
  assert.equal(env.link.interval(), 3_000, "つないでいる間は 3 秒ごとに数え直す");
  const q: MobileCall = { id: mobileCallId("q", "chat1", "m1"), kind: "question", title: "ログインの確かめ", text: "本番と検証のどちら？", choices: ["本番", "検証"], at: 1_000_000 };
  h.set([q]);
  await env.link.tick();
  assert.deepEqual(await readCalls(env.main), [{ v: 1, ...q }]);
  const raw = [...env.server.blobs.entries()].find(([k]) => k.includes("/calls/"))![1].data.toString();
  assert.ok(!raw.includes("本番"), "サーバーに置いた中身は暗号化されている");
  h.set([]);
  await env.link.tick();
  assert.deepEqual(await readCalls(env.main), []);
});

test("答え: 今も待っている id・期限の内・種類に合うものだけ受け口へ。受けても捨てても消す", async () => {
  const h = callsHarness();
  const env = await linked({ calls: h.calls });
  const q: MobileCall = { id: mobileCallId("q", "chat1", "m1"), kind: "question", title: "t", text: "どちら？", choices: ["本番", "検証"], at: 1_000_000 };
  const input: MobileCall = { id: mobileCallId("r", "run1", 1), kind: "input", title: "ログイン", text: "認証コード", at: 1_000_000, until: 1_000_000 + 60_000 };
  const cont: MobileCall = { id: mobileCallId("r", "run1", 2), kind: "continue", title: "t", text: "続けますか", at: 1_000_000 };
  h.set([q, input, cont]);
  await env.link.tick();
  await answer(env.main, { id: q.id, choice: "どれでもない" }); // 候補に無い
  await answer(env.main, { id: mobileCallId("q", "chat1", "old"), text: "前の質問への答え" }); // もう待っていない
  await answer(env.main, { id: cont.id, action: "rm -rf" }); // 種類に合わない
  await env.link.tick();
  assert.deepEqual(h.got, []);
  assert.equal((await env.main.client.list(mobileBlob(env.main.box, "answers"))).length, 0, "捨てた答えも消す");

  await answer(env.main, { id: q.id, choice: "検証" });
  await answer(env.main, { id: input.id, value: "123456" });
  await answer(env.main, { id: cont.id, action: "stop" });
  await env.link.tick();
  const byId = (list: MobileAnswer[]) => [...list].sort((x, y) => x.id.localeCompare(y.id));
  const got: MobileAnswer[] = h.got;
  assert.deepEqual(byId(got), byId([{ id: q.id, choice: "検証" }, { id: input.id, value: "123456" }, { id: cont.id, action: "stop" }]));
  assert.deepEqual(await readCalls(env.main), [], "答えた呼び出しは片付ける");
  await env.link.tick();
  assert.deepEqual(await readCalls(env.main), [], "受け口が片付けるまで数え直しに残っていても置き直さない");
});

test("答え: 期限を過ぎた入力は受けない", async () => {
  const h = callsHarness();
  const env = await linked({ calls: h.calls });
  const input: MobileCall = { id: mobileCallId("r", "run1", 1), kind: "input", title: "t", text: "コード", at: 1_000_000, until: 1_000_000 + 1_000 };
  h.set([input]);
  await env.link.tick();
  await answer(env.main, { id: input.id, value: "123456" });
  env.advance(5_000);
  await env.link.tick();
  assert.deepEqual(h.got, []);
});

test("知らせ: 一度置いたら、スマホが消しても置き直さない", async () => {
  const h = callsHarness();
  const env = await linked({ calls: h.calls });
  const notice: MobileCall = { id: mobileCallId("e", "run1"), kind: "notice", title: "実行が終わりました", text: "成功 3・失敗 1", at: 1_000_000 };
  h.set([notice]);
  await env.link.tick();
  const [item] = await env.main.client.list(mobileBlob(env.main.box, "calls"));
  await env.main.client.del(item!.name, item!.generation);
  await env.link.tick();
  env.advance(10_000);
  await env.link.tick();
  assert.deepEqual(await readCalls(env.main), []);
});

test("PC を起動し直すと、前に置いて片付いていない呼び出しを消す", async () => {
  const h = callsHarness();
  const env = await linked({ calls: h.calls });
  h.set([{ id: mobileCallId("q", "c", "m"), kind: "question", title: "t", text: "?", at: 1_000_000 }]);
  await env.link.tick();
  const again = new MobileLink({ dir: env.dir, crypt, client: async () => new SyncClient({ serverUrl: "https://api.example", token: async () => SIGNED_IN, fetch: env.server.fetch }), user: () => "user_1", pcName: () => "仕事の Mac", totps: () => [], calls: () => [], now: () => 2_000_000 });
  await again.tick();
  assert.deepEqual(await readCalls(env.main), []);
});

test("答えの形: 一言の質問・相談は空を受けない、知らせには答えない", () => {
  const c = (kind: MobileCall["kind"]): MobileCall => ({ id: "x", kind, title: "", text: "", at: 0 });
  assert.deepEqual(fitAnswer(c("question"), { v: 1, id: "x", text: " はい " }), { id: "x", text: "はい" });
  assert.equal(fitAnswer(c("question"), { v: 1, id: "x", text: "  " }), null);
  assert.equal(fitAnswer(c("consult"), { v: 1, id: "x" }), null);
  assert.equal(fitAnswer(c("notice"), { v: 1, id: "x", text: "a" }), null);
  assert.equal(fitAnswer(c("input"), { v: 1, id: "y", value: "1" }), null, "id が違う");
  assert.equal(fitAnswer(c("input"), { v: 2, id: "x", value: "1" }), null, "版が違う");
});

test("古い呼び出しだけなら、答えを見に行くのは 30 秒ごと", async () => {
  const h = callsHarness();
  const env = await linked({ calls: h.calls });
  const q: MobileCall = { id: mobileCallId("q", "c", "m"), kind: "question", title: "t", text: "?", at: 1_000_000 - 11 * 60_000 };
  h.set([q]);
  await env.link.tick();
  await answer(env.main, { id: q.id, text: "はい" });
  await env.link.tick();
  assert.deepEqual(h.got, [], "30 秒たっていない");
  env.advance(30_000);
  await env.link.tick();
  assert.deepEqual(h.got, [{ id: q.id, text: "はい" }]);
});

for (const during of ["GET", "DELETE"]) {
test(`答え: 箱の答えを ${during === "GET" ? "読んで" : "消して"}いる間に期限を過ぎた入力も受けない（渡す直前に確かめ直す）`, async () => {
  const h = callsHarness();
  const env = await linked({ calls: h.calls });
  const input: MobileCall = { id: mobileCallId("r", "run1", 1), kind: "input", title: "t", text: "コード", at: 1_000_000, until: 1_000_000 + 1_000 };
  h.set([input]);
  await env.link.tick();
  await answer(env.main, { id: input.id, value: "123456" });
  const real = env.server.fetch;
  // 答えを読む通信の間に 2 秒たつ
  env.server.fetch = async (url, init) => {
    if (String(url).includes("/answers/") && (init?.method ?? "GET") === during) env.advance(2_000);
    return real(url, init);
  };
  await env.link.tick();
  assert.deepEqual(h.got, []);
});
}

test("CI の承認の鍵: 人が PC で入れるまで使わず、鍵が替わると切に戻る", async () => {
  const seen: Array<string | undefined> = [];
  const env = await linked({ calls: (ctx) => (seen.push(ctx.approver), []) });
  const n = mobileBlob(env.main.box, "approver.json");
  const pub = () => {
    const jwk = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "jwk" });
    return Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]).toString("base64url");
  };
  const put = async (value: string) => {
    const cur = await env.main.client.get(n);
    await env.main.client.put(n, sealMobile(env.main.key, n, { v: 1, pub: value }), cur?.generation ?? "0");
    env.advance(30_000);
    return env.link.tick();
  };
  assert.equal((await env.link.setApprove(true)).approve, undefined, "鍵が無いうちは入れられない");
  const first = pub();
  const s = await put(first);
  assert.equal(s.approver, true);
  assert.equal(s.approve, undefined);
  assert.equal(seen.at(-1), undefined);
  assert.equal((await env.link.setApprove(true)).approve, true);
  await env.link.tick();
  assert.equal(seen.at(-1), first);
  const changed = await put(pub());
  assert.equal(changed.approve, undefined, "鍵が替わったら認め直す");
  assert.equal(changed.approverChanged, true);
  assert.equal((await env.link.setApprove(true)).approverChanged, undefined);
  await env.link.setApprove(false);
  await env.link.tick();
  assert.equal(seen.at(-1), undefined);
});

test("変更の判断: 写真が大きすぎて置けないときは写真を外して置き、ほかの呼び出しも届く", async () => {
  const h = callsHarness();
  const env = await linked({ calls: h.calls });
  const real = env.server.fetch;
  env.server.fetch = async (url, init) => (init?.method === "PUT" && init.body!.length > 5_000 ? { ok: false, status: 413, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0), json: async () => ({ error: "too_large" }) } : real(url, init));
  const change: MobileCall = { id: mobileCallId("v", "r", "t"), kind: "change", title: "一覧", text: "", at: 1_000_000, change: { label: "#1", title: "x", expected: "y", observed: "different", after: { image: "x".repeat(10_000), at: 1 } } };
  const q: MobileCall = { id: mobileCallId("q", "c", "m"), kind: "question", title: "t", text: "?", at: 1_000_000 };
  h.set([change, q]);
  await env.link.tick();
  const placed = await readCalls(env.main);
  assert.deepEqual(placed.map((c) => c.id).sort(), [change.id, q.id].sort());
  assert.equal(placed.find((c) => c.kind === "change")!.change!.after, undefined);
});

// ---- 何台でもつなぐ（#1820） ----

type Env = ReturnType<typeof setup>;

/** もう 1 台つなぎ、受け取って、PC が受付を片づけたところまで */
async function add(env: Env, name: string): Promise<{ id: string; main: Box }> {
  const s = await env.many.start();
  assert.equal(s.error, undefined);
  const { id, link } = s.devices.find((d) => d.state === "pending")!;
  const j = await join(link!, env.server, name);
  await env.many.tick();
  await env.many.confirm(id);
  const main = await pickUp(j, env.server);
  await env.many.tick();
  return { id, main };
}

async function two(o: Parameters<typeof setup>[0] = {}) {
  const env = setup(o);
  const a = await add(env, "iPhone");
  const b = await add(env, "iPad");
  return { ...env, a, b };
}

const device = (s: MobileStatus, id: string) => s.devices.find((d) => d.id === id);
const question = (n: string): MobileCall => ({ id: mobileCallId("q", "chat", n), kind: "question", title: "t", text: n, choices: ["本番", "検証"], at: 1_000_000 });

test("2 台: 名前つきで並び、箱・トークン・鍵は別々。両方に認証アプリの鍵が届く", async () => {
  const { many, server, a, b } = await two();
  assert.deepEqual(many.status().devices.map((d) => [d.phone?.name, d.state, d.totpCount]), [["iPhone", "linked", 1], ["iPad", "linked", 1]]);
  assert.equal(server.tokens.size, 2, "受付のトークンは残らない");
  assert.notEqual(a.main.box, b.main.box);
  assert.notDeepEqual(a.main.key, b.main.key);
  assert.ok(await readTotp(a.main));
  assert.ok(await readTotp(b.main));
  await assert.rejects(a.main.client.get(mobileBlob(b.main.box, "totp.json")), /サインイン/, "ほかの端末の箱は読めない");
});

test("2 台: 片方を外しても、もう片方はそのまま使える", async () => {
  const h = callsHarness();
  const { many, server, a, b } = await two({ calls: h.calls });
  const s = await many.remove(a.id);
  assert.deepEqual(s.devices.map((d) => d.id), [b.id]);
  await assert.rejects(readTotp(a.main), /サインイン/);
  assert.deepEqual([...server.blobs.keys()].filter((k) => k.startsWith(`mobile/${a.main.box}/`)), []);
  const q = question("m1");
  h.set([q]);
  await many.tick();
  assert.ok(await readTotp(b.main));
  await answer(b.main, { id: q.id, choice: "検証" });
  await many.tick();
  assert.deepEqual(h.got, [{ id: q.id, choice: "検証" }]);
});

test("2 台: スマホの側で外した・QR の期限が切れた端末だけが消える", async () => {
  const { many, a, b, advance } = await two();
  await many.start();
  assert.equal(many.status().devices.length, 3);
  advance(MOBILE_PENDING_MS + 1);
  assert.deepEqual((await many.tick()).devices.map((d) => d.id), [a.id, b.id], "期限切れの QR だけ");
  const n = mobileBlob(a.main.box, "phone.json");
  await a.main.client.del(n, (await a.main.client.get(n))!.generation);
  advance(30_000);
  assert.deepEqual((await many.tick()).devices.map((d) => d.id), [b.id]);
  assert.ok(await readTotp(b.main));
});

test("QR を出し直すと前の QR だけが無効になり、つないだ端末は残る", async () => {
  const env = setup();
  const a = await add(env, "iPhone");
  const first = (await env.many.start()).devices.find((d) => d.state === "pending")!;
  const s = await env.many.start();
  assert.equal(s.devices.length, 2);
  assert.equal(device(s, first.id), undefined);
  await assert.rejects(join(first.link!, env.server), /サインイン/);
  assert.ok(await readTotp(a.main));
});

test("2 台: 呼び出しは両方に出て、片方で答えるともう片方から消える", async () => {
  const h = callsHarness();
  const { many, a, b } = await two({ calls: h.calls });
  const q = question("m1");
  h.set([q]);
  await many.tick();
  assert.deepEqual((await readCalls(a.main)).map((c) => c.id), [q.id]);
  assert.deepEqual((await readCalls(b.main)).map((c) => c.id), [q.id]);
  await answer(b.main, { id: q.id, choice: "本番" });
  await many.tick();
  await many.tick();
  // 受け口がまだ片付けていなくても（h の並びに残っていても）消える
  assert.deepEqual(await readCalls(a.main), []);
  assert.deepEqual(await readCalls(b.main), []);
  await answer(a.main, { id: q.id, choice: "検証" });
  await many.tick();
  assert.deepEqual(h.got, [{ id: q.id, choice: "本番" }], "後から届いた答えは受けない");
});

test("2 台: ほぼ同時に答えても、受けるのは 1 つだけ", async () => {
  const h = callsHarness();
  const { many, a, b } = await two({ calls: h.calls });
  for (let i = 0; i < 5; i++) {
    const q = question(`m${i}`);
    h.set([q]);
    await many.tick();
    await Promise.all([answer(a.main, { id: q.id, choice: "本番" }), answer(b.main, { id: q.id, choice: "検証" })]);
    await many.tick();
    await many.tick();
    assert.equal(h.got.length, i + 1);
    assert.deepEqual([...(await readCalls(a.main)), ...(await readCalls(b.main))], []);
    for (const m of [a.main, b.main]) assert.equal((await m.client.list(mobileBlob(m.box, "answers"))).length, 0, "受けなかった答えも消す");
  }
});

test("答えを読む間に PC の画面で片付いた呼び出しには、答えを流さない", async () => {
  const h = callsHarness();
  const env = await linked({ calls: h.calls });
  const q = question("m1");
  h.set([q]);
  await env.link.tick();
  await answer(env.main, { id: q.id, choice: "本番" });
  const real = env.server.fetch;
  env.server.fetch = async (url, init) => {
    if (String(url).includes("/answers/")) h.set([]);
    return real(url, init);
  };
  await env.link.tick();
  assert.deepEqual(h.got, []);
});

test("2 台: 片方の通信が失敗しても・返って来なくても、もう片方は動き続ける", async () => {
  const h = callsHarness();
  const { many, server, a, b } = await two({ calls: h.calls, tickWaitMs: 50 });
  const real = server.fetch;
  server.fetch = async (url, init) => {
    if (String(url).includes(a.main.box)) throw new Error("offline");
    return real(url, init);
  };
  const q = question("m1");
  h.set([q]);
  const s = await many.tick();
  assert.match(device(s, a.id)?.error ?? "", /接続できません/);
  assert.equal(device(s, b.id)?.error, undefined);
  await answer(b.main, { id: q.id, choice: "検証" });
  await many.tick();
  assert.equal(h.got.length, 1);

  // 片方の返事が止まったまま（人の操作ももう片方には効く）
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  server.fetch = async (url, init) => {
    if (String(url).includes(a.main.box)) await held;
    return real(url, init);
  };
  const q2 = question("m2");
  h.set([q2]);
  await many.tick();
  await answer(b.main, { id: q2.id, choice: "本番" });
  await many.tick();
  assert.equal(h.got.length, 2, "止まっている端末を待たずに、もう片方の見回りが進む");
  assert.equal(device(await many.setTotp(b.id, false), b.id)?.totp, false);
  assert.equal(await readTotp(b.main), null);
  release();
  server.fetch = real;
  await many.tick();
  assert.equal(device(await many.tick(), a.id)?.error, undefined, "つながれば元どおり");
  assert.deepEqual(many.status().devices.map((d) => d.id), [a.id, b.id]);
});

test("入/切は端末ごと。新しくつないだ端末の CI の承認は切から", async () => {
  const seen = new Map<string, string | undefined>();
  const env = setup({ calls: (ctx) => (seen.set(ctx.box, ctx.approver), []) });
  const offer = async (main: Box) => {
    const jwk = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "jwk" });
    const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]).toString("base64url");
    const n = mobileBlob(main.box, "approver.json");
    await main.client.put(n, sealMobile(main.key, n, { v: 1, pub }), "0");
    env.advance(30_000);
    await env.many.tick();
    return pub;
  };
  const a = await add(env, "iPhone");
  const pub = await offer(a.main);
  await env.many.setApprove(a.id, true);
  const b = await add(env, "iPad");
  await offer(b.main);
  const s = await env.many.setTotp(b.id, false);
  assert.deepEqual([device(s, a.id)?.approve, device(s, b.id)?.approver, device(s, b.id)?.approve], [true, true, undefined]);
  assert.equal(seen.get(a.main.box), pub);
  assert.equal(seen.get(b.main.box), undefined);
  assert.ok(await readTotp(a.main));
  assert.equal(await readTotp(b.main), null);
});

test("前の版でつないだ 1 台は、つなぎ直さずに使え、2 台目も足せる", async () => {
  const env = await linked();
  const file = path.join(env.dir, "mobile", "link.json");
  // 前の版の形（1 台だけ・id なし）に書き戻す
  const { id: _id, ...old } = (JSON.parse(fs.readFileSync(file, "utf8")) as { devices: Array<{ id: string }> }).devices[0]!;
  fs.writeFileSync(file, JSON.stringify(old));
  const before = env.many.status().devices;
  assert.deepEqual(before.map((d) => [d.phone?.name, d.state, d.totpCount]), [["iPhone", "linked", 1]]);
  env.advance(30_000);
  await env.many.tick();
  const b = await add(env, "iPad");
  assert.deepEqual(env.many.status().devices.map((d) => d.id), [before[0]!.id, b.id], "保存し直しても同じ端末");
  assert.ok(await readTotp(env.main));
  await env.many.remove(before[0]!.id);
  await assert.rejects(readTotp(env.main), /サインイン/);
  assert.ok(await readTotp(b.main));
});

test("トークンの上限に当たったら理由を出し、つないだ端末は残す", async () => {
  const env = setup();
  const a = await add(env, "iPhone");
  const real = env.server.fetch;
  let held = 20;
  env.server.fetch = async (url, init) => {
    const body = (status: number, v: unknown) => ({ ok: status < 300, status, headers: { get: () => null }, arrayBuffer: async () => new ArrayBuffer(0), json: async () => v });
    if (!String(url).endsWith("/v1/vault-tokens")) return real(url, init);
    return init?.method === "POST" ? body(403, { error: "not_available" }) : body(200, { items: Array.from({ length: held }, () => ({})) });
  };
  const s = await env.many.start();
  assert.match(s.error ?? "", /上限.*20 個/);
  assert.deepEqual(s.devices.map((d) => d.id), [a.id]);
  held = 1;
  assert.doesNotMatch((await env.many.start()).error ?? "", /上限/, "数のせいでない 403 は、そのままの理由");
});
