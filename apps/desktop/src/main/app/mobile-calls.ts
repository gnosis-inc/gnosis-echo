import crypto from "node:crypto";
import { SyncServerError, type SyncClient } from "./account-sync.ts";
import { mobileBlob, openMobile, sealMobile } from "./mobile-link.ts";

/**
 * スマホへの呼び出しと答え（#1439 段 1 の ②）。PC の echo が人を待っているもの（会話の AI の質問・相談・実行中の入力と続行・
 * ログイン待ち・実行の終わり）を、見回りのたびに数え直して箱の calls/ と揃える。スマホは answers/<id>.json に答えを置き、
 * PC は「今も待っている id」で「期限の内」で「種類に合う」答えだけを、今ある受け口（index.ts が渡す answer）へ流す。
 * 受けた答えも捨てた答えも消す。片付いた呼び出しは PC が消す。知らせ（notice）は一度置いたら置き直さない（スマホが見たら消す）。
 * つないだ端末ごとに 1 つ動かし（#1820）、答えを受けた印（answered）だけを全部の端末で共有する。先に読んだ 1 つだけを受け、ほかの端末
 * からは呼び出しを片付ける。新しい待ちの仕組みは作らない。electron に依存しない。設計: Notion「段 1 の設計」の 4 章「呼び出しの形」
 */

/** change・failed・approval は段 2（#1440）: 変更の判断待ち・落ちたテスト・CI の手動承認。中身を作るのは mobile-work.ts */
export type MobileCallKind = "question" | "consult" | "input" | "continue" | "notice" | "change" | "failed" | "approval";

/** 画面の写し（縮めた JPEG の data URL）と、撮った時刻 */
export type MobileShot = { image: string; at: number };

export type MobileCall = {
  id: string;
  kind: MobileCallKind;
  /** 題（会話の題・相談の題・テスト名など） */
  title: string;
  text: string;
  /** question の答えの候補 */
  choices?: string[];
  at: number;
  /** これを過ぎた答えは受けない */
  until?: number;
  /** change: 変更の名前・要約・期待する結果・AI が見た結果・変更前と変更後の画面 */
  change?: { label: string; title: string; summary?: string; expected: string; observed: "expected" | "different" | "blocked"; before?: MobileShot; after?: MobileShot };
  /** approval: 承認する中身（JSON の文字列のまま。スマホはこの文字列に署名する）と、1 回だけの値 */
  plan?: string;
  challenge?: string;
};

export type MobileAnswer = {
  id: string;
  choice?: string;
  text?: string;
  value?: string;
  action?: "continue" | "stop" | "fix" | "dismiss" | "approve";
  /** change の判断 */
  verdict?: "expected" | "different";
  /** approval の署名（DER・base64url）と、削除を認めたか */
  sig?: string;
  allowDestroy?: boolean;
};

/** accept = 形の合った答えを受けてよいか（CI の承認の署名）。false なら答えだけを捨て、呼び出しは残す */
export type MobileCallSource = { call: MobileCall; accept?: (a: MobileAnswer) => boolean; answer?: (a: MobileAnswer) => Promise<unknown> | unknown };

const TEXT_MAX = 4000;
/** 出てからこの間は、答えを 3 秒ごとに見る */
const FRESH_MS = 10 * 60_000;

/** 呼び出しの id。元の id（会話・発言など）の形を問わず、箱の名前に使える形にする */
export function mobileCallId(kind: "q" | "c" | "r" | "l" | "e" | "v" | "f" | "a" | "n", ...parts: Array<string | number>): string {
  return `${kind}.${crypto.createHash("sha256").update(parts.join("\u0000")).digest("base64url").slice(0, 24)}`;
}

/** 答えの形を確かめて、種類に合う値だけを残す。合わなければ null */
export function fitAnswer(call: MobileCall, raw: unknown): MobileAnswer | null {
  if (!raw || typeof raw !== "object") return null;
  const a = raw as Record<string, unknown>;
  if (a.v !== 1 || a.id !== call.id) return null;
  const str = (v: unknown) => (typeof v === "string" ? v.slice(0, TEXT_MAX) : undefined);
  switch (call.kind) {
    case "question": {
      const choice = str(a.choice);
      if (choice !== undefined) return call.choices?.includes(choice) ? { id: call.id, choice } : null;
      const text = str(a.text)?.trim();
      return text ? { id: call.id, text } : null;
    }
    case "consult": {
      const text = str(a.text)?.trim();
      return text ? { id: call.id, text } : null;
    }
    case "input": {
      const value = str(a.value);
      return value !== undefined && value !== "" ? { id: call.id, value } : null;
    }
    case "continue":
      return a.action === "continue" || a.action === "stop" ? { id: call.id, action: a.action } : null;
    case "change": {
      if (a.verdict !== "expected" && a.verdict !== "different") return null;
      const text = str(a.text)?.trim();
      return { id: call.id, verdict: a.verdict, ...(text ? { text } : {}) };
    }
    case "failed":
      return a.action === "fix" || a.action === "dismiss" ? { id: call.id, action: a.action } : null;
    case "approval":
      return a.action === "approve" && typeof a.sig === "string" && a.sig.length <= 200 && typeof a.allowDestroy === "boolean"
        ? { id: call.id, action: "approve", sig: a.sig, allowDestroy: a.allowDestroy }
        : null;
    default:
      return null;
  }
}

/** 同じ呼び出しのまま見回るたびに、写真まで数え直さない */
const hashes = new WeakMap<MobileCall, string>();
function hashOf(c: MobileCall): string {
  let hash = hashes.get(c);
  if (!hash) hashes.set(c, (hash = crypto.createHash("sha256").update(JSON.stringify(c)).digest("base64url")));
  return hash;
}
/** 写真が大きすぎる・箱がいっぱいで置けないときは、写真を外して置く（ほかの呼び出しまで止めない） */
async function placeCall(client: SyncClient, name: string, key: Buffer, call: MobileCall, generation: string): Promise<string> {
  const put = (c: MobileCall) => client.put(name, sealMobile(key, name, { v: 1, ...c }), generation);
  try {
    return await put(call);
  } catch (e) {
    if (!call.change?.after || !(e instanceof SyncServerError) || ![403, 413].includes(e.status)) throw e;
    const { before: _before, after: _after, ...change } = call.change;
    return put({ ...call, change });
  }
}

export class MobileCalls {
  /** 箱に置いてある呼び出し: id → 中身の指紋と世代 */
  private placed = new Map<string, { hash: string; generation: string }>();
  /** 一度置いた知らせ（スマホが消しても置き直さない） */
  private noticed = new Set<string>();
  /** 箱の今の中身を一度読んだか（PC を起動し直したら、前に置いた呼び出しを片付ける） */
  private known = false;
  private lastSig = "";
  /** 最後に answers/ を見た時刻 */
  private answersAt = 0;
  /** 答えを流した呼び出し（受け口が片付けるまで、数え直しに残っていても置き直さない）。全部の端末で同じものを渡す */
  private readonly answered: Set<string>;

  constructor(answered: Set<string> = new Set()) {
    this.answered = answered;
  }

  /**
   * 箱を見に行く要るか: まだ箱を読んでいない・呼び出しが変わった・答えを待っている。答えを待つのは、出てから 10 分は毎回
   * （見回りは 3 秒ごと）、それより古いものだけなら 30 秒ごと（何日も開いたままの質問で、サーバーを叩き続けない）
   */
  due(sources: MobileCallSource[], now: number): boolean {
    if (!this.known || this.sig(sources) !== this.lastSig) return true;
    // ほかの端末で答えた呼び出しが、この端末に残っている
    if ([...this.placed.keys()].some((id) => this.answered.has(id))) return true;
    const waiting = sources.filter((s) => s.answer && !this.answered.has(s.call.id));
    if (waiting.length === 0) return false;
    return waiting.some((s) => now - s.call.at < FRESH_MS) || now - this.answersAt >= 30_000;
  }

  private sig(sources: MobileCallSource[]): string {
    return sources.map((s) => `${s.call.id}:${hashOf(s.call)}`).join(",");
  }

  /**
   * clock = 今の時刻、latest = 待っているものの数え直し。期限と「今も待っているか」は、通信を待ったあと受け口へ渡す直前にもう一度
   * 確かめる（待つ間に、ほかの端末か PC の画面で片付くことがある）
   */
  async sync(client: SyncClient, box: string, key: Buffer, sources: MobileCallSource[], clock: () => number, latest: () => MobileCallSource[]): Promise<void> {
    const now = clock();
    for (const id of [...this.answered]) if (!sources.some((s) => s.call.id === id)) this.answered.delete(id);
    const want = new Map(sources.filter((s) => !this.answered.has(s.call.id)).map((s) => [s.call.id, s]));
    // 一覧の prefix は「a/b」の形（末尾の / を付けない。protocol の blobs）
    const callsPrefix = mobileBlob(box, "calls");
    const answersPrefix = mobileBlob(box, "answers");
    if (!this.known) {
      for (const item of await client.list(callsPrefix)) {
        const id = item.name.slice(callsPrefix.length + 1).replace(/\.json$/, "");
        this.placed.set(id, { hash: "", generation: item.generation });
        if (want.get(id)?.call.kind === "notice") this.noticed.add(id);
      }
    }
    // 答え: 今も待っていて期限の内のものだけ受け口へ。受けても捨てても消す
    if (!this.known || [...want.values()].some((s) => s.answer)) {
      this.answersAt = now;
      for (const item of await client.list(answersPrefix)) {
        const id = item.name.slice(answersPrefix.length + 1).replace(/\.json$/, "");
        const s = want.get(id);
        const got = s?.answer && (s.call.until === undefined || now <= s.call.until) ? await client.get(item.name) : null;
        const fits = got ? fitAnswer(s!.call, openMobile(key, item.name, got.data)) : null;
        await client.del(item.name, got?.generation ?? item.generation);
        // ここから answered に入れるまで待ちを挟まない（2 台がほぼ同時に答えても、受けるのは 1 つ）
        const live = fits && !this.answered.has(id) ? latest().find((x) => x.call.id === id) : undefined;
        const a = fits && live?.answer && (live.call.until === undefined || clock() <= live.call.until) && (live.accept?.(fits) ?? true) ? fits : null;
        if (a && live?.answer) {
          // 受け口は待たない（会話の答えは AI の返事まで続く）。答えた呼び出しは箱から片付ける
          this.answered.add(id);
          want.delete(id);
          try {
            await live.answer(a);
          } catch {
            // 受け口が断った（もう待っていない等）。PC の画面で答えられる
          }
        }
      }
    }
    for (const s of want.values()) {
      const { id } = s.call;
      if (this.answered.has(id)) continue; // 置いている間に、ほかの端末で答えた
      if (s.call.kind === "notice" && this.noticed.has(id)) continue;
      const hash = hashOf(s.call);
      const cur = this.placed.get(id);
      if (cur?.hash === hash) continue;
      const name = mobileBlob(box, `calls/${id}.json`);
      let gen = await placeCall(client, name, key, s.call, cur?.generation ?? "0");
      if (gen === "conflict") {
        const now2 = await client.get(name);
        gen = await placeCall(client, name, key, s.call, now2?.generation ?? "0");
        if (gen === "conflict") continue; // 次の見回りでやり直す
      }
      this.placed.set(id, { hash, generation: gen });
      if (s.call.kind === "notice") this.noticed.add(id);
    }
    for (const [id, p] of [...this.placed]) {
      if (want.has(id) && !this.answered.has(id)) continue;
      const name = mobileBlob(box, `calls/${id}.json`);
      if ((await client.del(name, p.generation)) === "conflict") {
        const cur = await client.get(name);
        if (cur) await client.del(name, cur.generation);
      }
      this.placed.delete(id);
    }
    for (const id of [...this.noticed]) if (!sources.some((s) => s.call.id === id)) this.noticed.delete(id);
    this.known = true;
    this.lastSig = this.sig(sources);
  }
}
