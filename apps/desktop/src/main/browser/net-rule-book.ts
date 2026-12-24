import { normalizeRule, readNetRules, writeNetRules, type NetRule } from '@gnosis-echo/core';

/** 当たった回数を書き戻すまで（続けて当たっても 1 回に） */
const HIT_WRITE_MS = 400;

type NetRuleBookDeps = {
  /** 細工が変わった（全セッションの Fetch を当て直す・renderer に知らせる）。exhausted = 回数が尽きて切れた */
  changed: (rules: NetRule[], why: 'set' | 'hit' | 'exhausted') => void;
  read?: (root: string) => NetRule[];
  write?: (root: string, rules: NetRule[]) => void;
};

/**
 * 通信の細工の帳面（プロジェクトの _local/net-rules.json）。読むのは最初の 1 回、以後はメモリが本物で書くたびにファイルへ。
 * 当たると回数を数え、「次の N 回だけ」は残りを減らす（0 で切れる → Fetch を当て直す）
 */
export class NetRuleBook {
  private root: string | null = null;
  private rules: NetRule[] = [];
  private writeTimer: NodeJS.Timeout | null = null;
  private readonly deps: NetRuleBookDeps;

  constructor(deps: NetRuleBookDeps) {
    this.deps = deps;
  }

  list(root: string): NetRule[] {
    if (this.root !== root) {
      this.flush();
      this.root = root;
      this.rules = (this.deps.read ?? readNetRules)(root);
    }
    return this.rules;
  }

  /** 全部を置き換える（renderer の編集）。読めないものは捨てる */
  set(root: string, raw: unknown[]): NetRule[] {
    this.list(root);
    this.rules = raw.map(normalizeRule).filter((r): r is NetRule => r !== null);
    this.writeNow();
    this.deps.changed(this.rules, 'set');
    return this.rules;
  }

  hit(root: string, id: string): void {
    const rules = this.list(root);
    const r = rules.find((x) => x.id === id);
    if (!r) return;
    r.hits += 1;
    let exhausted = false;
    if (r.times !== undefined && r.times > 0) {
      r.times -= 1;
      exhausted = r.times === 0;
    }
    if (exhausted) this.writeNow();
    else this.scheduleWrite();
    this.deps.changed(rules, exhausted ? 'exhausted' : 'hit');
  }

  /** 書きかけを今書く（プロジェクトを替える・終わる前） */
  flush(): void {
    if (this.writeTimer) this.writeNow();
  }

  private scheduleWrite(): void {
    if (this.writeTimer) return;
    this.writeTimer = setTimeout(() => this.writeNow(), HIT_WRITE_MS);
  }

  private writeNow(): void {
    if (this.writeTimer) {
      clearTimeout(this.writeTimer);
      this.writeTimer = null;
    }
    if (this.root) (this.deps.write ?? writeNetRules)(this.root, this.rules);
  }
}
