import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const SRC = import.meta.dirname;
const CORE = path.resolve(SRC, '../../core/src');

/** 実行のときに読み込まれるもの（型だけの import は消えるので数えない） */
function runtimeImports(file: string): string[] {
  const text = fs.readFileSync(file, 'utf8');
  return [...text.matchAll(/^(?:import|export)\s+(?!type\b)(?:[^'";]*?\sfrom\s+)?'([^']+)'/gm)].map((m) => m[1]!);
}

function resolve(from: string, spec: string): string | null {
  // スマホ版の束ね方と同じ向け先
  if (spec === '@gnosis-echo/core') return path.join(CORE, 'i18n.ts');
  if (!spec.startsWith('.')) return null;
  const base = path.resolve(path.dirname(from), spec);
  return [base, `${base}.ts`].find((f) => fs.existsSync(f) && fs.statSync(f).isFile()) ?? base;
}

test('スマホ版で使う AI の部品は、node の組み込みと PC 専用の部品を読み込まない', () => {
  const seen = new Set<string>();
  const outside = new Set<string>();
  const walk = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /\bBuffer\.|\brequire\(/, `${path.basename(file)} が node だけのものを使っている`);
    for (const spec of runtimeImports(file)) {
      const next = resolve(file, spec);
      if (next) walk(next);
      else outside.add(spec);
    }
  };
  walk(path.join(SRC, 'portable.ts'));
  assert.deepEqual([...outside].sort(), ['openai']);
  assert.ok(seen.has(path.join(SRC, 'ai-agent.ts')) && seen.has(path.join(CORE, 'i18n.ts')));
});
