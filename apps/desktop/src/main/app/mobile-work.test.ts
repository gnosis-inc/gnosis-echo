// スマホの変更の判断・落ちたテスト・CI の承認（#1440）
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { Approval } from "../review/approvals.ts";
import type { PendingVerdict } from "../review/phone-verdict.ts";
import { fitAnswer, type MobileAnswer, type MobileCallSource } from "./mobile-calls.ts";
import { APPROVAL_MS, MobileWork, approvalPlan, approvalText, verifyApproval, type MobileWorkDeps } from "./mobile-work.ts";

const wait = () => new Promise((r) => setImmediate(r));

function phoneKey() {
  const k = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = k.publicKey.export({ format: "jwk" });
  const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]).toString("base64url");
  return { pub, sign: (text: string) => crypto.sign("sha256", Buffer.from(text), k.privateKey).toString("base64url") };
}

const approval = (o: Partial<Approval> = {}): Approval => ({
  id: 7, planJob: 6, env: "prod", pipelineId: 5, commit: "abcdef1", createdAt: "", total: 1, counts: { create: 1, update: 0, delete: 0, replace: 0 }, persistent: 0, outputs: [],
  hasChanges: true, changes: [{ action: "create", address: "a.b" }], truncated: false, approveJob: "apply", needsAllowDestroy: false, planUrl: "", jobUrl: "", pipelineUrl: "", ref: "main", older: 0, ...o,
});

function harness(o: Partial<MobileWorkDeps> = {}) {
  let now = 1_000_000;
  const state = { items: [approval()], passed: [] as Array<[number, boolean]>, logs: [] as string[] };
  const work = new MobileWork({
    root: () => "/p", verdicts: () => [], record: () => undefined, summary: async () => null, shrink: (x) => x, failed: () => null, fix: () => undefined,
    approvals: async () => state.items, approve: async (_r, id, d) => void state.passed.push([id, d]), log: (w, e) => void state.logs.push(`${w}: ${String(e)}`), now: () => now, ...o,
  });
  return { work, state, advance: (ms: number) => (now += ms) };
}

/** mobile-calls.ts と同じ順（形 → accept → answer） */
function give(s: MobileCallSource, raw: Record<string, unknown>): boolean {
  const a: MobileAnswer | null = fitAnswer(s.call, { v: 1, id: s.call.id, ...raw });
  if (!a || !(s.accept?.(a) ?? true)) return false;
  void s.answer?.(a);
  return true;
}

const signed = (key: ReturnType<typeof phoneKey>, s: MobileCallSource, allowDestroy = false, box = "box") => ({
  action: "approve", allowDestroy, sig: key.sign(approvalText({ box, id: s.call.id, challenge: s.call.challenge!, plan: s.call.plan!, allowDestroy })),
});

async function asked(h: ReturnType<typeof harness>, approver: string) {
  h.work.sources({ box: "box", approver });
  await wait();
  const s = h.work.sources({ box: "box", approver }).filter((x) => x.call.kind === "approval");
  assert.equal(s.length, 1);
  return s[0]!;
}

test("CI の承認: 人が PC で認めていなければ、一覧も読まず呼び出しも出さない", async () => {
  let read = 0;
  const h = harness({ approvals: async () => (read++, [approval()]) });
  h.work.sources({ box: "box" });
  await wait();
  assert.deepEqual(h.work.sources({ box: "box" }), []);
  assert.equal(read, 0);
});

test("CI の承認: 認めた鍵の署名でだけ 1 回通る", async () => {
  const key = phoneKey();
  const h = harness();
  const s = await asked(h, key.pub);
  assert.equal(give(s, { action: "approve", allowDestroy: false }), false, "署名が無い");
  assert.equal(give(s, { action: "approve", allowDestroy: false, sig: "" }), false, "署名が空");
  assert.equal(give(s, signed(phoneKey(), s)), false, "別の鍵");
  assert.equal(give(s, signed(key, s, false, "other")), false, "別の箱");
  assert.equal(give(s, { ...signed(key, s, false), allowDestroy: true }), false, "削除を認めたかの書き換え");
  await wait();
  assert.deepEqual(h.state.passed, []);
  assert.equal(give(s, signed(key, s)), true);
  assert.equal(give(s, signed(key, s)), false, "同じ署名の使い回し");
  await wait();
  await wait();
  assert.deepEqual(h.state.passed, [[7, false]]);
  assert.deepEqual(h.work.sources({ box: "box", approver: key.pub }).map((x) => [x.call.kind, x.call.title]), [["notice", "CI の承認を通しました"]]);
});

test("CI の承認: 削除を含むものは、削除を認めた署名だけ", async () => {
  const key = phoneKey();
  const h = harness();
  h.state.items = [approval({ needsAllowDestroy: true })];
  const s = await asked(h, key.pub);
  assert.equal(give(s, signed(key, s, false)), false);
  assert.equal(give(s, signed(key, s, true)), true);
  await wait();
  await wait();
  assert.deepEqual(h.state.passed, [[7, true]]);
});

test("CI の承認: 10 分で問いが替わり、前の署名は使えない", async () => {
  const key = phoneKey();
  const h = harness();
  const s = await asked(h, key.pub);
  const old = signed(key, s);
  h.advance(APPROVAL_MS + 1);
  const next = await asked(h, key.pub);
  assert.notEqual(next.call.id, s.call.id);
  assert.equal(give(next, old), false);
});

test("CI の承認: 同じジョブのまま中身が変わっていたら通さず、読み直して聞き直す", async () => {
  const key = phoneKey();
  const h = harness();
  const s = await asked(h, key.pub);
  h.state.items = [approval({ planJob: 8, total: 2, changes: [{ action: "create", address: "a.b" }, { action: "delete", address: "db.main" }] })];
  assert.equal(give(s, signed(key, s)), true);
  await wait();
  await wait();
  assert.deepEqual(h.state.passed, []);
  const next = await asked(h, key.pub);
  assert.notEqual(next.call.plan, s.call.plan);
  assert.ok(h.work.sources({ box: "box", approver: key.pub }).some((x) => x.call.title === "CI の承認を通せませんでした"));
  assert.equal(JSON.parse(next.call.plan!).changes[0].action, "delete", "消えるものを先に見せる");
});

test("署名の確かめ: 壊れた鍵・署名は投げずに断る", () => {
  assert.equal(verifyApproval("xx", "a", "b"), false);
  assert.equal(verifyApproval(phoneKey().pub, "a", "****"), false);
  assert.equal(verifyApproval(Buffer.alloc(65, 4).toString("base64url"), "a", "AAAA"), false);
});

test("変更の判断: 前後の画面と要約つきで届き、答えを 1 回記録する。残せなければ知らせる", async () => {
  const p: PendingVerdict = {
    changeId: "c1", label: "#12", title: "一覧の並び", runId: "r1", targetId: "t1", name: "一覧", expected: "新しい順", observed: "different", actual: "古い順だった",
    resultAt: "2026-12-28T00:00:00.000Z", after: { image: "after", at: "2026-12-28T00:00:00.000Z" }, before: { image: "before", at: "2026-12-01T00:00:00.000Z" },
  };
  const got: unknown[] = [];
  let fail = false;
  const h = harness({
    verdicts: () => [p], summary: async () => "並びが変わる", shrink: (x) => `small-${x}`,
    record: (...a) => { if (fail) throw new Error("版が古い"); got.push(a); },
  });
  h.work.sources({ box: "box" });
  await wait();
  const [s] = h.work.sources({ box: "box" });
  assert.equal(s!.call.change!.summary, "並びが変わる");
  assert.equal(s!.call.change!.before!.image, "small-before");
  assert.equal(s!.call.change!.after!.image, "small-after");
  assert.equal(give(s!, { verdict: "blocked" }), false);
  assert.equal(give(s!, { verdict: "different", text: " 並びが逆 " }), true);
  assert.deepEqual(got, [["/p", p, "different", "並びが逆"]]);
  fail = true;
  give(s!, { verdict: "expected" });
  assert.ok(h.work.sources({ box: "box" }).some((x) => x.call.kind === "notice" && x.call.text.includes("版が古い")));
});

test("落ちたテスト: 直しを頼むと 1 回だけ AI に渡る。別のテスト先のものは出さない", async () => {
  const fixed: string[] = [];
  let root = "/p";
  const h = harness({
    root: () => root, fix: (_r, _run, item) => void fixed.push(item.caseId),
    failed: () => ({ root: "/p", runId: "r", at: 1, items: [{ caseId: "a", title: "A", reason: "x" }, { caseId: "b", title: "B", reason: "" }] }),
  });
  const [a, b] = h.work.sources({ box: "box" });
  assert.equal(give(a!, { action: "stop" }), false);
  give(a!, { action: "fix" });
  give(b!, { action: "dismiss" });
  await wait();
  assert.deepEqual(fixed, ["a"]);
  assert.deepEqual(h.work.sources({ box: "box" }), []);
  root = "/q";
  assert.deepEqual(h.work.sources({ box: "box" }), []);
});

test("CI の承認: 見せる 50 件の外だけが違っても、別の中身になる", () => {
  const many = (last: string) => approval({ total: 60, changes: Array.from({ length: 60 }, (_, i) => ({ action: "create", address: i === 59 ? last : `a.${i}` })) });
  assert.equal(JSON.parse(approvalPlan(many("x"))).more, 10);
  assert.notEqual(approvalPlan(many("x")), approvalPlan(many("y")));
});

test("署名する文字列: スマホの apps/mobile/approve.mjs と同じ（片方だけ変えない）", () => {
  assert.equal(
    approvalText({ box: "box", id: "a.1", challenge: "c", plan: '{"env":"本番"}', allowDestroy: true }),
    "gnosis-echo-approve:1\nbox\na.1\nc\n7CFaXyvRix3oeQuclz3Skb1Cycze6uggHPz1zqxuEyU\ndestroy",
  );
});

test("落ちたテスト: 直しを頼めなかったら知らせて、同じテストをもう一度頼める", async () => {
  const h = harness({ fix: () => { throw new Error("接続がありません"); }, failed: () => ({ root: "/p", runId: "r", at: 1, items: [{ caseId: "a", title: "A", reason: "" }] }) });
  const [a] = h.work.sources({ box: "box" });
  give(a!, { action: "fix" });
  await wait();
  const next = h.work.sources({ box: "box" });
  assert.deepEqual(next.map((x) => x.call.kind), ["failed", "notice"]);
  assert.notEqual(next[0]!.call.id, a!.call.id);
});

test("要約: 作れない変更を頼むのは 3 回まで", async () => {
  let asked = 0;
  const p: PendingVerdict = { changeId: "c", label: "#1", title: "x", runId: "r", targetId: "t", name: "一覧", expected: "", observed: "expected", actual: "", resultAt: "2026-12-28T00:00:00.000Z", after: { image: "a", at: "2026-12-28T00:00:00.000Z" } };
  const h = harness({ verdicts: () => [p], summary: async () => (asked++, asked % 2 ? null : Promise.reject(new Error("断られた"))) });
  for (let i = 0; i < 8; i++) {
    h.work.sources({ box: "box" });
    await wait();
    h.advance(60_001);
  }
  assert.equal(asked, 3);
});

test("CI の承認: 2 台に別々の問いを出し、先に受けた 1 台の分だけ通す（#1820）", async () => {
  const a = phoneKey();
  const b = phoneKey();
  const h = harness();
  const ask = (box: string, key: ReturnType<typeof phoneKey>) => h.work.sources({ box, approver: key.pub }).filter((x) => x.call.kind === "approval");
  ask("A", a);
  await wait();
  const [qa] = ask("A", a);
  const [qb] = ask("B", b);
  assert.notEqual(qa!.call.challenge, qb!.call.challenge);
  assert.equal(ask("A", a)[0]!.call.id, qa!.call.id, "もう 1 台を数えても、問いは替わらない");
  assert.equal(give(qb!, signed(a, qb!, false, "B")), false, "別の端末の鍵では通らない");
  assert.equal(give(qa!, signed(a, qa!, false, "A")), true);
  assert.equal(give(qb!, signed(b, qb!, false, "B")), false, "もう 1 台の署名は受けない");
  assert.deepEqual([...ask("A", a), ...ask("B", b)], []);
  await wait();
  await wait();
  assert.deepEqual(h.state.passed, [[7, false]]);
});
