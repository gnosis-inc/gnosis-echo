import crypto from "node:crypto";
import { t } from "../i18n.ts";
import type { Approval } from "../review/approvals.ts";
import { newPastShots, type PastShots, type PendingVerdict } from "../review/phone-verdict.ts";
import { mobileCallId, type MobileAnswer, type MobileCallSource, type MobileShot } from "./mobile-calls.ts";
import type { MobileCallContext } from "./mobile-link.ts";

/**
 * スマホへの呼び出しのうち、変更の判断待ち・落ちたテスト・CI の手動承認（#1440 段 2）を作る。置く・答えを読むのは mobile-calls.ts。
 *
 * CI の承認は、スマホの「生体認証を通した」という申告を信じない。生体認証でだけ使えるスマホの鍵の署名を、人が PC で認めた公開鍵で
 * 確かめる。署名するのは 箱・呼び出しの id・1 回だけの値・承認する中身・削除を認めたか。1 回だけの値は 10 分で替え、受けたら捨てるので、
 * 前の署名や別の plan の署名は使えない。electron に依存しない
 */
export type FailedTests = { root: string; runId: string; at: number; items: Array<{ caseId: string; title: string; reason: string }> };

export type MobileWorkDeps = {
  /** 開いているテスト先（無ければ null） */
  root: () => string | null;
  verdicts: (root: string, past: PastShots) => PendingVerdict[];
  record: (root: string, p: PendingVerdict, verdict: "expected" | "different", note: string) => void;
  /** 保存してある要約。無ければ作る（作れなければ null） */
  summary: (changeId: string) => Promise<string | null>;
  /** 写真をスマホ向けに縮める */
  shrink: (dataUrl: string) => string | null;
  failed: () => FailedTests | null;
  /** 落ちたテストの直しを AI に頼む */
  fix: (root: string, runId: string, item: FailedTests["items"][number]) => Promise<unknown> | unknown;
  approvals: (root: string) => Promise<Approval[]>;
  approve: (root: string, id: number, allowDestroy: boolean) => Promise<unknown>;
  log: (what: string, e: unknown) => void;
  now?: () => number;
};

/** 承認の問いを出し直す間隔（= 1 つの署名が使える時間） */
export const APPROVAL_MS = 10 * 60_000;
const APPROVALS_EVERY_MS = 60_000;
/** 要約を作れない変更を頼み直すのはここまで（人が見ていない間に AI の利用量を増やし続けない） */
const SUMMARY_TRIES = 3;
const NOTICE_MS = 60 * 60_000;
/** 知らせ（保存・確認の始まりと終わり）を取りこぼしても、判断待ちをこの間隔で作り直す */
const VERDICTS_EVERY_MS = 60_000;

/** スマホが署名する文字列（スマホの apps/mobile/approve.mjs と同じ） */
export function approvalText(o: { box: string; id: string; challenge: string; plan: string; allowDestroy: boolean }): string {
  const plan = crypto.createHash("sha256").update(o.plan).digest("base64url");
  return ["gnosis-echo-approve:1", o.box, o.id, o.challenge, plan, o.allowDestroy ? "destroy" : "keep"].join("\n");
}

/** ECDSA P-256・SHA-256（DER）。pub は非圧縮の公開鍵（base64url） */
export function verifyApproval(pub: string, text: string, sig: string): boolean {
  try {
    const raw = Buffer.from(pub, "base64url");
    if (raw.length !== 65 || raw[0] !== 4) return false;
    const key = crypto.createPublicKey({ key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") }, format: "jwk" });
    return crypto.verify("sha256", Buffer.from(text), key, Buffer.from(sig, "base64url"));
  } catch {
    return false;
  }
}

/** スマホに見せる・署名させる中身。対象は消えるもの・作り直すものから 50 件まで（残りは数）。digest は省く前の全部の指紋（省いた所だけの違いも、押す直前の照合で分かる） */
export function approvalPlan(a: Approval): string {
  const risky = (x: { action: string }) => (/^(delete|replace)$/.test(x.action) ? 0 : 1);
  const changes = [...a.changes].sort((x, y) => risky(x) - risky(y)).slice(0, 50);
  return JSON.stringify({
    env: a.env, ref: a.ref, commit: a.commit, job: a.approveJob, jobId: a.id, planJob: a.planJob, pipeline: a.pipelineId, total: a.total, counts: a.counts, persistent: a.persistent,
    outputs: a.outputs.slice(0, 50), changes, more: Math.max(0, a.total - changes.length), destroy: a.needsAllowDestroy,
    digest: crypto.createHash("sha256").update(JSON.stringify([a.changes, a.outputs, a.truncated])).digest("base64url"),
  });
}

type Asked = { id: string; challenge: string; plan: string; at: number; until: number };

export class MobileWork {
  private readonly deps: MobileWorkDeps;
  private readonly past: PastShots = newPastShots();
  private pending: { root: string; at: number; items: MobileCallSource[] } | null = null;
  /** 縮めた写真（同じ写真を何度も縮めない。鍵は元の写真の指紋） */
  private readonly shots = new Map<string, string | null>();
  private readonly summaries = new Map<string, string | null>();
  private readonly summaryTries = new Map<string, number>();
  private list: { root: string; at: number; items: Approval[] } | null = null;
  private loading = false;
  /** 箱 → 承認 → 問い（署名する文字列に箱が入るので、端末ごとに別の問いを出す） */
  private readonly asked = new Map<string, Map<string, Asked>>();
  /** 答えを受けた承認（一覧に遅れて残っていても、もう一度は聞かない）。どの端末で受けても、ほかの端末からも外す */
  private readonly done = new Set<string>();
  private readonly dismissed = new Set<string>();
  /** 直しを頼めなかった回数（id を替えて、もう一度聞く） */
  private readonly retries = new Map<string, number>();
  private notices: Array<{ id: string; title: string; text: string; at: number }> = [];

  constructor(deps: MobileWorkDeps) {
    this.deps = deps;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** 変更・確認の保存が変わった（次の見回りで判断待ちを作り直す） */
  changed(): void {
    this.pending = null;
  }

  sources(ctx: MobileCallContext): MobileCallSource[] {
    const root = this.deps.root();
    this.notices = this.notices.filter((n) => this.now() - n.at < NOTICE_MS);
    const notices = this.notices.map((n): MobileCallSource => ({ call: { ...n, kind: "notice" } }));
    if (!root) return notices;
    return [...this.verdicts(root), ...this.failures(root), ...(ctx.approver ? this.approvals(root, ctx.box, ctx.approver) : []), ...notices];
  }

  private verdicts(root: string): MobileCallSource[] {
    if (this.pending?.root === root && this.now() - this.pending.at < VERDICTS_EVERY_MS) return this.pending.items;
    let items: MobileCallSource[] = [];
    try {
      items = this.deps.verdicts(root, this.past).map((p) => this.verdict(root, p));
    } catch (e) {
      this.deps.log("change", e);
    }
    this.pending = { root, at: this.now(), items };
    return items;
  }

  private verdict(root: string, p: PendingVerdict): MobileCallSource {
    const shot = (s?: { image: string; at: string }): MobileShot | undefined => {
      const image = s && this.shrunk(s.image);
      return image ? { image, at: Date.parse(s.at) || 0 } : undefined;
    };
    const summary = this.summary(p.changeId);
    const before = shot(p.before);
    const after = shot(p.after);
    return {
      call: {
        id: mobileCallId("v", p.runId, p.targetId, p.resultAt), kind: "change", title: p.name, text: p.actual, at: Date.parse(p.resultAt) || 0,
        change: { label: p.label, title: p.title, ...(summary ? { summary } : {}), expected: p.expected, observed: p.observed, ...(before ? { before } : {}), ...(after ? { after } : {}) },
      },
      answer: (a) => {
        try {
          this.deps.record(root, p, a.verdict!, a.text ?? "");
        } catch (e) {
          this.deps.log("change", e);
          this.notify("v", p.runId + p.targetId, t("判断を残せませんでした"), `${p.name}\n${e instanceof Error ? e.message : String(e)}`);
        }
      },
    };
  }

  private shrunk(image: string): string | null {
    const key = crypto.createHash("sha256").update(image).digest("base64url");
    let small = this.shots.get(key);
    if (small === undefined) {
      if (this.shots.size >= 100) this.shots.clear();
      small = this.deps.shrink(image);
      this.shots.set(key, small);
    }
    return small;
  }

  /** 要約を頼むのは一度に 1 つ。届いたら判断待ちを作り直し、作れなければ次に作り直すときに、合わせて 3 回まで頼む */
  private summary(changeId: string): string | null {
    const known = this.summaries.get(changeId);
    if (known !== undefined) return known;
    const tries = this.summaryTries.get(changeId) ?? 0;
    if (tries >= SUMMARY_TRIES) return null;
    this.summaryTries.set(changeId, tries + 1);
    this.summaries.set(changeId, null);
    void this.deps.summary(changeId).then(
      (text) => {
        if (!text) return void this.summaries.delete(changeId);
        this.summaries.set(changeId, text);
        this.changed();
      },
      (e) => {
        this.summaries.delete(changeId);
        this.deps.log("summary", e);
      },
    );
    return null;
  }

  private failures(root: string): MobileCallSource[] {
    const f = this.deps.failed();
    if (!f || f.root !== root) return [];
    return f.items.flatMap((item): MobileCallSource[] => {
      const key = `${f.runId}/${item.caseId}`;
      const id = mobileCallId("f", f.runId, item.caseId, this.retries.get(key) ?? 0);
      if (this.dismissed.has(id)) return [];
      return [{
        call: { id, kind: "failed", title: item.title, text: item.reason, at: f.at },
        answer: (a) => {
          this.dismissed.add(id);
          if (a.action !== "fix") return;
          void Promise.resolve()
            .then(() => this.deps.fix(root, f.runId, item))
            .catch((e) => {
              this.deps.log("fix", e);
              this.retries.set(key, (this.retries.get(key) ?? 0) + 1);
              this.notify("f", id, t("AI に直しを頼めませんでした"), `${item.title}\n${e instanceof Error ? e.message : String(e)}`);
            });
        },
      }];
    });
  }

  private approvals(root: string, box: string, approver: string): MobileCallSource[] {
    const now = this.now();
    if (this.list?.root !== root) this.list = null;
    if (!this.loading && (!this.list || now - this.list.at >= APPROVALS_EVERY_MS)) {
      this.loading = true;
      void this.deps.approvals(root).then(
        (items) => (this.list = { root, at: this.now(), items }),
        (e) => {
          this.deps.log("approval", e);
          this.list = { root, at: this.now(), items: [] };
        },
      ).finally(() => (this.loading = false));
    }
    const live = new Set<string>();
    const asked = this.asked.get(box) ?? new Map<string, Asked>();
    this.asked.set(box, asked);
    const out = (this.list?.items ?? []).flatMap((item): MobileCallSource[] => {
      const plan = approvalPlan(item);
      const key = JSON.stringify([root, item.id, plan]);
      if (this.done.has(key)) return [];
      live.add(key);
      let q = asked.get(key);
      if (!q || now > q.until) {
        const challenge = crypto.randomBytes(32).toString("base64url");
        q = { id: mobileCallId("a", item.id, challenge), challenge, plan, at: q?.at ?? now, until: now + APPROVAL_MS };
        asked.set(key, q);
      }
      const { id, challenge, at, until } = q;
      return [{
        call: { id, kind: "approval", title: item.env, text: "", at, until, plan, challenge },
        accept: (a) => (!item.needsAllowDestroy || a.allowDestroy === true) && !this.done.has(key) && verifyApproval(approver, approvalText({ box, id, challenge, plan, allowDestroy: a.allowDestroy === true }), a.sig ?? ""),
        answer: (a: MobileAnswer) => {
          this.done.add(key);
          asked.delete(key);
          const where = `${item.env} (${item.ref})`;
          void this.approve(root, item.id, plan, a.allowDestroy === true).then(
            () => this.notify("a", id, t("CI の承認を通しました"), where),
            (e) => {
              this.deps.log("approval", e);
              // 通っていなければ、読み直した中身でもう一度聞く
              this.done.delete(key);
              this.list = null;
              this.notify("a", id, t("CI の承認を通せませんでした"), `${where}\n${e instanceof Error ? e.message : String(e)}`);
            },
          );
        },
      }];
    });
    for (const key of asked.keys()) if (!live.has(key)) asked.delete(key);
    return out;
  }

  /** 押す直前に読み直し、スマホが署名した中身と今の中身が同じときだけ通す（同じジョブのまま plan だけ作り直されることがある） */
  private async approve(root: string, id: number, plan: string, allowDestroy: boolean): Promise<void> {
    const now = (await this.deps.approvals(root)).find((x) => x.id === id);
    if (!now || approvalPlan(now) !== plan) throw new Error(t("承認する中身が変わりました。もう一度確かめてください"));
    await this.deps.approve(root, id, allowDestroy);
  }

  private notify(kind: string, id: string, title: string, text: string): void {
    const at = this.now();
    this.notices.push({ id: mobileCallId("n", kind, id, at), title, text, at });
  }
}
