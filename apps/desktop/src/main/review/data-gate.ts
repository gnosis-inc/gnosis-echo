import { TurnCancelled } from './turns.ts';
import { t } from '../i18n.ts';

type Kind = 'look' | 'change';
type Waiting = { kind: Kind; grant: () => void };

/**
 * 並んで動く確認どうしが、同じログインとデータで混ざらないようにする番（#1701）。
 * 見るだけの間（look）は何件でも並び、データを変えうる操作（change）はほかの誰も見ていないときに 1 件だけが持つ。来た順に渡す
 * （変えたい確認が待っていれば、後から来た「見るだけ」も待つ。待たされ続けない）
 */
export class DataGate {
  private looking = 0;
  private changing = false;
  private queue: Waiting[] = [];
  /** データを変えうる番が終わった回数。待つ間に増えていれば、前に読んだ画面はもう古い */
  changes = 0;
  /** 止められたかを見る間隔（テストで短くする） */
  pollMs = 300;

  /** 番をもらう。返すのは番を返す関数（何度呼んでも 1 回だけ効く）。待っている間に止められたら TurnCancelled */
  async take(kind: Kind, stopped: () => boolean, waiting?: () => void): Promise<() => void> {
    let granted = false, wake = () => { /* まだ待っていない */ };
    const entry: Waiting = { kind, grant: () => { granted = true; wake(); } };
    this.queue.push(entry);
    this.pump();
    if (!granted) waiting?.();
    while (!granted) {
      if (stopped()) {
        this.queue = this.queue.filter((x) => x !== entry);
        this.pump();
        throw new TurnCancelled(t('自動確認を停止しました'));
      }
      await new Promise<void>((resolve) => { const timer = setTimeout(resolve, this.pollMs); wake = () => { clearTimeout(timer); resolve(); }; });
    }
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      if (kind === 'look') this.looking--; else { this.changing = false; this.changes++; }
      this.pump();
    };
  }

  private pump(): void {
    for (let next = this.queue[0]; next && !this.changing && (next.kind === 'look' || this.looking === 0); next = this.queue[0]) {
      this.queue.shift();
      if (next.kind === 'look') this.looking++; else this.changing = true;
      next.grant();
    }
  }
}

/** 1 つの確認が持つ番。画面ごとに「見るだけ」で始め、データを変えうる操作の前に「変える」へ持ち替え、画面が終わったら返す */
export class DataTurn {
  kind: Kind | null = null;
  /** 番を待っていた時間（1 画面の時間の上限に数えない） */
  waitedMs = 0;
  private release: (() => void) | null = null;
  private readonly gate: DataGate;
  private readonly stopped: () => boolean;
  private readonly waiting: () => void;
  constructor(gate: DataGate, stopped: () => boolean, waiting: () => void) { this.gate = gate; this.stopped = stopped; this.waiting = waiting; }

  /** 持ち替える。先に今の番を返してから待つ（返さずに待つと、変えたい確認が 2 件で互いを待ち続ける）。待つ間にほかの確認がデータを変えたら true */
  async take(kind: Kind): Promise<boolean> {
    const before = this.gate.changes, since = Date.now();
    this.end();
    this.release = await this.gate.take(kind, this.stopped, this.waiting);
    this.waitedMs += Date.now() - since;
    this.kind = kind;
    // 自分が「変える」を返した分は数えない（持ち替えは look → change だけ）
    return this.gate.changes !== before;
  }
  end(): void { this.release?.(); this.release = null; this.kind = null; }
}
