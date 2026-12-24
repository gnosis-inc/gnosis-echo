import fs from 'node:fs';
import path from 'node:path';
import type { AgentMessage, AgentPart } from '@gnosis-echo/ai';
import type { TraceEntry } from '../ai/ai-agent.ts';
import { t } from '../i18n.ts';
import { ensurePrivateDir, PRIVATE_FILE } from '../chat/private-files.ts';

/**
 * 仕事の記録（トレース）。「どういう入力で、どういう往復があったか」を仕事ごとに追記だけで残す。
 *
 * <dir>/jobs/<jobId>.trace/trace.jsonl に 1 行 1 出来事。画像（画面の写し）は同じフォルダに
 * ファイルで置き、行には名前だけを書く。添付は名前と大きさだけ（中身は会話の側にある）。
 * 画面の仕事の詳細はこれを順に読んで描き、開発ではこれで同じ項目を流し直して比べる。
 * electron に依存しない。
 */

export type TracePart = { type: 'text'; text: string; screen?: boolean } | { type: 'image'; file: string; screen?: boolean };

/** 画面と記録ファイルで読む形（画像はファイル名） */
export type TraceLine = { at: string } & (
  | { kind: 'start'; system: string; tools: Array<{ name: string; description: string }>; first: TracePart[]; attachments: Array<{ name: string; size: number }>; provider: string; model: string }
  | {
      kind: 'turn';
      n: number;
      text: string;
      calls: Array<{ id: string; name: string; input: Record<string, unknown> }>;
      results: Array<{ callId: string; name: string; parts: TracePart[]; ms: number }>;
      usage: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
      aiMs: number;
    }
  | { kind: 'steer'; text: string }
  | { kind: 'retry'; error: string }
  | { kind: 'nudge'; text: string }
  | { kind: 'end'; end: string; turns: number; activeMs: number }
  | { kind: 'note'; text: string }
);

export function traceDir(dir: string, jobId: string): string {
  if (!/^[A-Za-z0-9]+$/.test(jobId)) throw new Error(t('仕事の id が不正です'));
  return path.join(dir, 'jobs', `${jobId}.trace`);
}

export class TraceWriter {
  private readonly folder: string;
  private images = 0;

  constructor(dir: string, jobId: string) {
    this.folder = traceDir(dir, jobId);
    ensurePrivateDir(this.folder);
    // 続きから始めたときに画像の名前がぶつからないよう、今ある数から数える
    this.images = fs.readdirSync(this.folder).filter((f) => f.endsWith('.jpg') || f.endsWith('.png')).length;
  }

  private image(p: Extract<AgentPart, { type: 'image' }>): TracePart {
    const ext = p.mediaType === 'image/png' ? 'png' : 'jpg';
    const file = `i${String(++this.images).padStart(4, '0')}.${ext}`;
    fs.writeFileSync(path.join(this.folder, file), Buffer.from(p.data, 'base64'), { mode: PRIVATE_FILE });
    return { type: 'image', file, screen: p.screen };
  }

  private parts(parts: AgentPart[]): TracePart[] {
    return parts.map((p) => (p.type === 'image' ? this.image(p) : { type: 'text', text: p.text, screen: p.screen }));
  }

  private append(line: TraceLine): void {
    fs.appendFileSync(path.join(this.folder, 'trace.jsonl'), JSON.stringify(line) + '\n', { encoding: 'utf8', mode: PRIVATE_FILE });
  }

  write(e: TraceEntry): void {
    const at = new Date().toISOString();
    switch (e.kind) {
      case 'start': {
        const first = e.first as Extract<AgentMessage, { role: 'user' }>;
        this.append({
          at,
          kind: 'start',
          system: e.system,
          tools: e.tools.map((t) => ({ name: t.name, description: t.description })),
          first: this.parts(first.parts),
          attachments: (first.attachments ?? []).map((a) => ({ name: a.name, size: a.kind === 'text' ? a.text.length : a.data.length })),
          provider: e.provider,
          model: e.model,
        });
        return;
      }
      case 'turn':
        this.append({
          at,
          kind: 'turn',
          n: e.n,
          text: e.text,
          calls: e.calls,
          results: e.results.map((r) => ({ callId: r.callId, name: r.name, parts: this.parts(r.parts), ms: r.ms })),
          usage: e.usage,
          aiMs: e.aiMs,
        });
        return;
      case 'end':
        this.append({ at, kind: 'end', end: e.end.kind, turns: e.turns, activeMs: e.activeMs });
        return;
      default:
        this.append({ at, ...e });
    }
  }

  /** ループの外の出来事（相談の答え・開き直し・保存など） */
  note(text: string): void {
    this.append({ at: new Date().toISOString(), kind: 'note', text });
  }
}

/** 記録を読む（画面の仕事の詳細用）。壊れた行は飛ばす */
export function readTrace(dir: string, jobId: string): TraceLine[] {
  let text: string;
  try {
    text = fs.readFileSync(path.join(traceDir(dir, jobId), 'trace.jsonl'), 'utf8');
  } catch {
    return [];
  }
  const out: TraceLine[] = [];
  for (const l of text.split('\n')) {
    if (!l.trim()) continue;
    try {
      out.push(JSON.parse(l) as TraceLine);
    } catch {
      /* 書きかけの行 */
    }
  }
  return out;
}

/** 記録の画像を読む（base64）。名前は記録に書いたものだけ */
export function readTraceImage(dir: string, jobId: string, file: string): string | null {
  if (!/^i\d{4}\.(jpg|png)$/.test(file)) return null;
  try {
    return fs.readFileSync(path.join(traceDir(dir, jobId), file)).toString('base64');
  } catch {
    return null;
  }
}
