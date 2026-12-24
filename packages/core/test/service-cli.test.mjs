import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findServiceCli } from '../dist/service-cli.js';

const filename = (name) => process.platform === 'win32' ? `${name}.exe` : name;
const dir = (name) => path.join(os.tmpdir(), 'echo-service-cli-test', name);

function environment(t, searchPath, files) {
  const original = process.env.PATH;
  t.after(() => {
    if (original === undefined) delete process.env.PATH;
    else process.env.PATH = original;
  });
  if (searchPath === undefined) delete process.env.PATH;
  else process.env.PATH = searchPath;
  t.mock.method(fs, 'accessSync', (file, mode) => {
    assert.equal(mode, fs.constants.X_OK);
    if (!files.has(file) || files.get(file) === 'not-executable') throw new Error('not executable');
  });
  t.mock.method(fs, 'statSync', (file) => ({ isFile: () => files.get(file) === 'file' }));
}

test('an existing absolute PATH entry wins over Homebrew, without changing PATH', (t) => {
  const first = dir('first'), second = dir('second');
  const searchPath = [first, second].join(path.delimiter);
  const files = new Map([first, second, '/opt/homebrew/bin'].map((d) => [path.join(d, filename('gh')), 'file']));
  environment(t, searchPath, files);
  assert.equal(findServiceCli('gh'), path.join(first, filename('gh')));
  assert.equal(process.env.PATH, searchPath);
});

test('empty and relative PATH entries never select a project executable', (t) => {
  environment(t, ['', '.', 'bin'].join(path.delimiter), new Map([
    [filename('gh'), 'file'], [path.join('bin', filename('gh')), 'file'],
    [path.resolve(filename('gh')), 'file'], [path.resolve('bin', filename('gh')), 'file'],
  ]));
  assert.equal(findServiceCli('gh'), null);
  for (const { arguments: [file] } of fs.accessSync.mock.calls) assert.ok(path.isAbsolute(file));
});

test('skip non-executable files and directories while looking for glab', (t) => {
  const blocked = dir('blocked'), folder = dir('folder'), valid = dir('valid');
  environment(t, [blocked, folder, valid].join(path.delimiter), new Map([
    [path.join(blocked, filename('glab')), 'not-executable'],
    [path.join(folder, filename('glab')), 'directory'],
    [path.join(valid, filename('glab')), 'file'],
  ]));
  assert.equal(findServiceCli('glab'), path.join(valid, filename('glab')));
});

test('an uninstalled CLI returns null', (t) => {
  environment(t, undefined, new Map());
  assert.equal(findServiceCli('gh'), null);
  assert.equal(findServiceCli('glab'), null);
});

test('Finder PATH finds both CLIs in Apple Silicon Homebrew', { skip: process.platform !== 'darwin' }, (t) => {
  environment(t, '/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin', new Map([
    ['/opt/homebrew/bin/gh', 'file'], ['/opt/homebrew/bin/glab', 'file'],
  ]));
  assert.equal(findServiceCli('gh'), '/opt/homebrew/bin/gh');
  assert.equal(findServiceCli('glab'), '/opt/homebrew/bin/glab');
});

test('a missing PATH still finds Intel Homebrew on macOS', { skip: process.platform !== 'darwin' }, (t) => {
  environment(t, undefined, new Map([
    ['/usr/local/bin/gh', 'file'], ['/usr/local/bin/glab', 'file'],
  ]));
  assert.equal(findServiceCli('gh'), '/usr/local/bin/gh');
  assert.equal(findServiceCli('glab'), '/usr/local/bin/glab');
});

test('other platforms do not add Homebrew paths', { skip: process.platform === 'darwin' }, (t) => {
  environment(t, undefined, new Map([
    [path.join('/opt/homebrew/bin', filename('gh')), 'file'],
    [path.join('/usr/local/bin', filename('glab')), 'file'],
  ]));
  assert.equal(findServiceCli('gh'), null);
  assert.equal(findServiceCli('glab'), null);
});
