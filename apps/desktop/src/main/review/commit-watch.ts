import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const SHA = /^[a-f0-9]{40}$/;
const env = () => ({ ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' });

/**
 * 開いているテスト先のコミットを拾う補助（開発中の自動起動 #758。主は Claude Code の hook → CLI `changes start --auto`）。
 * `.git`（worktree なら gitdir: の先）の HEAD と logs/HEAD を見て、HEAD の sha が変わったら知らせる。
 * ブランチの切り替えでも HEAD は変わるので、拾った側が「もう見た sha か」で決める。
 * sha は git に聞く（HEAD のファイルは読まない。gitdir: やリンクの先を自分では辿らない）。
 * fs.watch が効かない環境のために、ゆっくりした確認（既定 15 秒）も回す。
 */
export class CommitWatch {
  private watchers: fs.FSWatcher[] = [];
  private timer: NodeJS.Timeout | null = null;
  private poll: NodeJS.Timeout | null = null;
  private root: string | null = null;
  private last: string | null = null;
  private gen = 0;
  /** 走っている git（閉じた後もしばらく残る。Windows ではその間フォルダを掴んでいて消せない） */
  private readonly running = new Set<Promise<unknown>>();
  /** prev = 前に見た HEAD（何件かまとめて進んだとき、間のコミットを読むのに使う） */
  private readonly onCommit: (root: string, sha: string, prev: string | null) => void;
  private readonly pollMs: number;
  constructor(onCommit: (root: string, sha: string, prev: string | null) => void, pollMs = 15_000) { this.onCommit = onCommit; this.pollMs = pollMs; }

  /** いま見ているテスト先と、最後に見た HEAD */
  get head(): string | null { return this.last; }

  async watch(root: string | null): Promise<void> {
    this.close();
    const gen = ++this.gen;
    this.root = root;
    if (!root) return;
    const gitDir = await this.gitDir(root);
    const head = await this.headOf(root);
    // 待っている間に別のテスト先へ替わっていたら、古い方の sha で基準を上書きしない
    if (gen !== this.gen) return;
    this.last = head;
    if (gitDir) {
      for (const dir of [gitDir, path.join(gitDir, 'logs')]) {
        try {
          if (!fs.existsSync(dir)) continue;
          const w = fs.watch(dir, { persistent: false }, (_event, name) => {
            if (name && String(name) !== 'HEAD' && String(name) !== 'ORIG_HEAD' && String(name) !== 'packed-refs') return;
            this.schedule();
          });
          w.on('error', () => { /* 消えたフォルダ。ゆっくりした確認が拾う */ });
          this.watchers.push(w);
        } catch { /* 監視できない環境でも、ゆっくりした確認が拾う */ }
      }
    }
    this.poll = setInterval(() => void this.check(), this.pollMs);
    this.poll.unref?.();
  }

  close(): void {
    for (const w of this.watchers) w.close();
    this.watchers = [];
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
    this.root = null;
    this.last = null;
    this.gen++;
  }

  /** 走っている git が全部終わるまで待つ（close の後、見ていたフォルダを消す前に） */
  async settled(): Promise<void> {
    while (this.running.size > 0) await Promise.allSettled([...this.running]);
  }

  private git(args: string[]): Promise<{ stdout: string }> {
    const p = run('git', args, { env: env(), timeout: 5_000 });
    this.running.add(p);
    void p.then(() => this.running.delete(p), () => this.running.delete(p));
    return p;
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; void this.check(); }, 700);
  }

  private async check(): Promise<void> {
    const root = this.root, gen = this.gen;
    if (!root) return;
    const sha = await this.headOf(root);
    if (gen !== this.gen || !sha || sha === this.last) return;
    const prev = this.last;
    this.last = sha;
    this.onCommit(root, sha, prev);
  }

  private async gitDir(root: string): Promise<string | null> {
    try {
      const { stdout } = await this.git(['-C', root, 'rev-parse', '--absolute-git-dir']);
      const dir = stdout.trim();
      return dir ? fs.realpathSync.native(dir) : null;
    } catch { return null; }
  }

  private async headOf(root: string): Promise<string | null> {
    try {
      const { stdout } = await this.git(['-C', root, 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
      const sha = stdout.trim();
      return SHA.test(sha) ? sha : null;
    } catch { return null; }
  }
}
