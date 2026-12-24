import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { ShortcutDetails } from 'electron';
import { repairShortcuts, WINDOWS_APP_ID } from './windows-shortcuts.ts';

const EXE = path.join('new', 'gnosis-echo.exe');

/** links のショートカットと、files にあるファイルだけがある PC */
function pc(links: Record<string, ShortcutDetails>, files: string[] = []) {
  const written: Record<string, unknown> = {};
  const shell = {
    readShortcutLink: (link: string) => {
      if (!links[link]) throw new Error('broken');
      return links[link];
    },
    writeShortcutLink: (link: string, op: unknown, details?: unknown) => {
      written[link] = [op, details];
      return true;
    },
  };
  const run = (paths: string[]) => repairShortcuts(shell, paths, EXE, (f) => f in links || files.includes(f));
  return { run, written };
}

test('行き先の無くなった echo のショートカットを、いまの exe に向け直す', () => {
  const { run, written } = pc({ 'a.lnk': { target: 'old.exe', appUserModelId: WINDOWS_APP_ID } });
  assert.deepEqual(run(['a.lnk', 'none.lnk']), ['a.lnk']);
  assert.deepEqual(written, {
    'a.lnk': ['update', { target: EXE, cwd: 'new', icon: EXE, iconIndex: 0, appUserModelId: WINDOWS_APP_ID }],
  });
});

test('行き先が生きているもの・ほかのアプリのもの・読めないものは触らない', () => {
  const { run, written } = pc(
    {
      'alive.lnk': { target: 'other-copy.exe', appUserModelId: WINDOWS_APP_ID },
      'other.lnk': { target: 'old.exe', appUserModelId: 'someone.else' },
      'plain.lnk': { target: 'old.exe' },
    },
    ['other-copy.exe', 'unreadable.lnk'],
  );
  assert.deepEqual(run(['alive.lnk', 'other.lnk', 'plain.lnk', 'unreadable.lnk']), []);
  assert.deepEqual(written, {});
});

test('識別子は electron-builder の appId と同じ', () => {
  const yml = fs.readFileSync(new URL('../../../electron-builder.yml', import.meta.url), 'utf8');
  assert.match(yml, new RegExp(`^appId: ${WINDOWS_APP_ID}$`, 'm'));
});
