// echo-net のテスト（gofmt・go vet・go test）。Go が無い手元では飛ばして知らせる。CI（CI=true）では Go が無ければ失敗にする。
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const go = (args) => spawnSync('go', args, { cwd: here, stdio: 'inherit' });

if (spawnSync('go', ['version']).status !== 0) {
  const message = '[net] Go が無いので echo-net のテストを飛ばします';
  if (process.env.CI === 'true') {
    console.error(message);
    process.exit(1);
  }
  console.warn(message);
  process.exit(0);
}
// 書き方を gofmt に揃える（揃っていないファイルの名前を出して落とす）
const fmt = spawnSync('gofmt', ['-l', '.'], { cwd: here, encoding: 'utf8' });
if (fmt.status !== 0 || fmt.stdout.trim()) {
  console.error(`[net] gofmt に揃っていません（gofmt -w packages/net で直す）:\n${fmt.stdout}${fmt.stderr ?? ''}`);
  process.exit(1);
}
for (const args of [['vet', './...'], ['test', '-count=1', './...']]) {
  const r = go(args);
  if (r.status !== 0) process.exit(r.status ?? 1);
}
