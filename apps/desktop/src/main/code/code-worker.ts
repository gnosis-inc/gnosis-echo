/**
 * 会話の AI が書いた JavaScript を、外と切り離した箱（QuickJS = WASM の中の JS）で動かす worker。
 * 箱の中にあるのは JavaScript の組み込みと echo.write（ファイルに足す）・console.log（ログ）だけ。
 * fs・require・process・fetch は無いので、ホストのファイル・秘密・ネットには触れない。
 * 時間・メモリ・出力の上限は箱の中で見張り、超えたら止めて理由を返す（code-runs.ts が受ける）。
 * electron に依存しない（node:test で直接動かす）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { newQuickJSWASMModuleFromVariant, type QuickJSContext, type QuickJSHandle } from 'quickjs-emscripten-core';
import variant from '@jitl/quickjs-singlefile-cjs-release-sync';
import type { CodeWorkerInput, CodeWorkerOutput, CodeRunFile } from './code-limits.ts';
import { CODE_FILE_NAME } from './code-limits.ts';

type Stop = { reason: 'output' | 'files' | 'name'; message: string };

async function main(input: CodeWorkerInput): Promise<CodeWorkerOutput> {
  const { code, outDir, limits } = input;
  const QuickJS = await newQuickJSWASMModuleFromVariant(variant);
  const rt = QuickJS.newRuntime();
  rt.setMemoryLimit(limits.memoryBytes);
  rt.setMaxStackSize(1024 * 1024);
  const deadline = Date.now() + limits.timeMs;
  let timedOut = false;
  rt.setInterruptHandler(() => {
    if (Date.now() > deadline) timedOut = true;
    return timedOut;
  });
  const vm: QuickJSContext = rt.newContext();

  const files = new Map<string, { fd: number; bytes: number; lines: number; endsWithNewline: boolean }>();
  let total = 0;
  let log = '';
  let logCut = false;
  let stop: Stop | null = null;

  // 箱の中で投げる（握りつぶされても stop が残るので、最後に止めた理由として返す）
  const fail = (s: Stop): { error: QuickJSHandle } => {
    stop ??= s;
    return { error: vm.newError(s.message) };
  };

  const echo = vm.newObject();
  const write = vm.newFunction('write', (nameH, textH) => {
    if (stop) return fail(stop);
    const name = nameH ? vm.dump(nameH) : undefined;
    if (typeof name !== 'string' || !CODE_FILE_NAME.test(name)) return fail({ reason: 'name', message: `bad file name: ${String(name)} (letters, digits, - _ . and an extension, e.g. users.csv)` });
    const text = textH ? vm.getString(textH) : '';
    let f = files.get(name);
    if (!f) {
      if (files.size >= limits.maxFiles) return fail({ reason: 'files', message: `too many files (max ${limits.maxFiles})` });
      f = { fd: fs.openSync(path.join(outDir, name), 'w'), bytes: 0, lines: 0, endsWithNewline: true };
      files.set(name, f);
    }
    const buf = Buffer.from(text, 'utf8');
    if (total + buf.length > limits.outputBytes) return fail({ reason: 'output', message: `output limit reached (${limits.outputBytes} bytes)` });
    fs.writeSync(f.fd, buf);
    total += buf.length;
    f.bytes += buf.length;
    if (buf.length > 0) {
      let n = 0;
      for (let i = buf.indexOf(10); i !== -1; i = buf.indexOf(10, i + 1)) n++;
      f.lines += n;
      f.endsWithNewline = buf[buf.length - 1] === 10;
    }
    return vm.undefined;
  });
  vm.setProp(echo, 'write', write);
  write.dispose();
  vm.setProp(vm.global, 'echo', echo);
  echo.dispose();

  const consoleH = vm.newObject();
  const logFn = vm.newFunction('log', (...args) => {
    const line = args.map((a) => {
      const v = vm.dump(a);
      return typeof v === 'string' ? v : JSON.stringify(v);
    }).join(' ');
    if (log.length + line.length + 1 > limits.logChars) {
      log += line.slice(0, Math.max(0, limits.logChars - log.length));
      logCut = true;
    } else log += `${line}\n`;
  });
  for (const k of ['log', 'info', 'warn', 'error']) vm.setProp(consoleH, k, logFn);
  logFn.dispose();
  vm.setProp(vm.global, 'console', consoleH);
  consoleH.dispose();

  const r = vm.evalCode(code, 'code.js');
  let error: CodeWorkerOutput['error'];
  if (r.error) {
    const e = vm.dump(r.error) as { name?: string; message?: string; stack?: string } | string;
    r.error.dispose();
    const message = typeof e === 'string' ? e : `${e?.name ?? 'Error'}: ${e?.message ?? ''}`;
    const stack = typeof e === 'object' && e?.stack ? String(e.stack).trim() : '';
    if (timedOut) error = { reason: 'timeout', message };
    else if (stop) error = { reason: (stop as Stop).reason, message: (stop as Stop).message };
    else if (/out of memory/i.test(message)) error = { reason: 'memory', message };
    else error = { reason: 'error', message: stack ? `${message}\n${stack}` : message };
  } else {
    r.value.dispose();
    if (stop) error = { reason: (stop as Stop).reason, message: (stop as Stop).message };
  }
  const out: CodeRunFile[] = [];
  for (const [name, f] of files) {
    fs.closeSync(f.fd);
    out.push({ name, bytes: f.bytes, lines: f.lines + (f.bytes > 0 && !f.endsWithNewline ? 1 : 0) });
  }
  try {
    vm.dispose();
    rt.dispose();
  } catch {
    // 止めた後は片付けで落ちることがある（結果には関係ない）
  }
  return { files: out, log, logCut, ...(error ? { error } : {}) };
}

main(workerData as CodeWorkerInput).then(
  (r) => parentPort?.postMessage(r),
  (e) => parentPort?.postMessage({ files: [], log: '', logCut: false, error: { reason: 'error', message: e instanceof Error ? e.message : String(e) } } satisfies CodeWorkerOutput),
);
