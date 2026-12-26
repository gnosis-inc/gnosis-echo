import type { RunnerEvent, SiteMapControl } from '@gnosis-echo/core';
import type { AiOp } from '../browser/ai-browsers';
import { t } from '../i18n.ts';

/**
 * 探検で AI がしている操作の列（AI のブラウザの帳簿に載せ、echo-browser の左の欄「AI」で人が見る）。
 *
 * - map:act（これから押す）で 1 行足し、その後に届く map:state / map:edge / map:skipped で結果を埋める
 * - 次の map:act が来ても結果が無かった行は「変わらなかった」
 * - 保存はしない（見ている間の表示だけ）。古い行は落とす
 */
export type MapLiveOp = AiOp;
export type MapLiveView = { accountId: string; startedAt: string; running: boolean; ops: MapLiveOp[]; states: number };

const KEEP = 300;

export function controlLabel(c: SiteMapControl): string {
  if (c.name) return t('「{name}」を押す', { name: c.name });
  return t('名前の無い {role} を押す', { role: c.role });
}

export class MapLiveLog {
  private ops: Array<MapLiveOp & { stateId: string; key: string }> = [];
  private titles = new Map<string, string>();
  private running = true;
  readonly startedAt = new Date().toISOString();
  readonly accountId: string;

  constructor(accountId: string) {
    this.accountId = accountId;
  }

  /** 列が変わったら true */
  feed(event: RunnerEvent): boolean {
    if (event.type === 'map:state') {
      this.titles.set(event.state.id, event.state.title || event.state.path);
      const last = event.state.via[event.state.via.length - 1];
      // 開始画面は押した手が無いが、見つけた画面の数は変わる
      if (!last) return true;
      return this.settle(last.fromId, last.control, t('新しい画面「{title}」', { title: event.state.title || event.state.path }), 'new');
    }
    if (event.type === 'map:edge') return this.settle(event.edge.from, event.edge.control, t('「{title}」へ', { title: this.titles.get(event.edge.to) ?? event.edge.to }), 'known');
    if (event.type === 'map:skipped') return this.settle(event.stateId, event.control, event.reason, 'skip');
    if (event.type === 'map:act') {
      const prev = this.ops[this.ops.length - 1];
      if (prev && !prev.result) {
        prev.result = t('変わらなかった');
        prev.kind = 'same';
      }
      this.ops.push({ stateId: event.stateId, key: keyOf(event.control), at: this.titles.get(event.stateId) ?? '', label: controlLabel(event.control) });
      if (this.ops.length > KEEP) this.ops.splice(0, this.ops.length - KEEP);
      return true;
    }
    if (event.type === 'map:done') {
      this.running = false;
      const prev = this.ops[this.ops.length - 1];
      if (prev && !prev.result) {
        prev.result = t('変わらなかった');
        prev.kind = 'same';
      }
      return true;
    }
    return false;
  }

  stop(): void {
    this.running = false;
  }

  view(): MapLiveView {
    return {
      accountId: this.accountId,
      startedAt: this.startedAt,
      running: this.running,
      states: this.titles.size,
      ops: this.ops.map(({ at, label, result, kind }) => ({ at, label, ...(result ? { result } : {}), ...(kind ? { kind } : {}) })),
    };
  }

  /** いちばん新しい、結果のまだ無いその手の行に結果を入れる（押していない手の辺・飛ばしは載せない） */
  private settle(stateId: string, control: SiteMapControl, result: string, kind: MapLiveOp['kind']): boolean {
    const last = this.ops[this.ops.length - 1];
    if (!last || last.result || last.stateId !== stateId || last.key !== keyOf(control)) return false;
    last.result = result;
    last.kind = kind;
    return true;
  }
}

function keyOf(c: SiteMapControl): string {
  return `${c.role}|${c.name}|${c.selector}`;
}
