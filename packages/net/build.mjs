// echo-net（Go）を作る。出来上がりは bin/<os>-<arch>/echo-net（Windows は .exe）。<os> と <arch> は electron-builder の
// ${os}-${arch} と同じ名前（mac / win / linux、x64 / arm64）なので、配布物は extraResources でそのまま拾える。
//
//   node build.mjs            この PC 向けの echo-net と、テストで使う試しの相手 echo-net-testpeer
//   node build.mjs --all      配布する全部（mac arm64・x64、win x64、linux x64・arm64）。配布物を作る前（prepackage）
//   node build.mjs mac-arm64  指定したものだけ
//
// Go が無い手元では作らずに知らせて終わる（Windows でソースから動かしている人の npm run build を止めない）。
// 使おうとしたときに「この版には echo-net が入っていません」と出る。CI（CI=true）と --all は Go が無ければ失敗にする。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ALL = ['mac-arm64', 'mac-x64', 'win-x64', 'linux-x64', 'linux-arm64'];
const GOOS = { mac: 'darwin', win: 'windows', linux: 'linux' };
const GOARCH = { x64: 'amd64', arm64: 'arm64' };
const HOST_OS = { darwin: 'mac', win32: 'win', linux: 'linux' };

const hostTarget = () => `${HOST_OS[process.platform]}-${process.arch}`;
const exeName = (name, target) => (target.startsWith('win-') ? `${name}.exe` : name);
const binDir = (target) => path.join(here, 'bin', target);

function hasGo() {
  const r = spawnSync('go', ['version'], { encoding: 'utf8' });
  return r.status === 0;
}

function build(target, pkg, name) {
  const [os, arch] = target.split('-');
  if (!GOOS[os] || !GOARCH[arch]) throw new Error(`知らない対象です: ${target}`);
  const out = path.join(binDir(target), exeName(name, target));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  // -trimpath: 作った PC のパスを焼き込まない。-s -w: 記号表を落として小さく
  const r = spawnSync('go', ['build', '-trimpath', '-ldflags=-s -w', '-o', out, pkg], {
    cwd: here,
    stdio: 'inherit',
    env: { ...process.env, CGO_ENABLED: '0', GOOS: GOOS[os], GOARCH: GOARCH[arch] },
  });
  if (r.status !== 0) throw new Error(`echo-net を作れませんでした（${target}）`);
  console.log(`[net] ${path.relative(here, out)}`);
  if (name === 'echo-net') writeNotices(out);
}

/**
 * 中に入った Go の部品（wireguard-go・gVisor・golang.org/x など。MIT・Apache-2.0・BSD）の許諾の全文を、echo-net の隣の
 * THIRD_PARTY_NOTICES.txt に書く（配布物に一緒に入れる）。部品の一覧は出来上がった echo-net から読むので、上げても漏れない
 */
function writeNotices(exe) {
  const go = (args) => spawnSync('go', args, { cwd: here, encoding: 'utf8' });
  const info = go(['version', '-m', exe]);
  if (info.status !== 0) throw new Error(`echo-net の部品を読めませんでした: ${info.stderr}`);
  const deps = info.stdout.split('\n').map((l) => l.trim().split(/\s+/)).filter((f) => f[0] === 'dep').map((f) => `${f[1]}@${f[2]}`);
  const parts = ['echo-net に入っている部品と、その許諾 / Third-party components in echo-net and their licenses\n'];
  for (const dep of deps) {
    const dir = go(['list', '-m', '-f', '{{.Dir}}', dep]).stdout.trim();
    const file = dir && fs.readdirSync(dir).find((f) => /^(LICENSE|LICENCE|COPYING)(\.(md|txt))?$/i.test(f));
    if (!file) throw new Error(`${dep} の許諾のファイルが見つかりません`);
    parts.push(`${'='.repeat(72)}\n${dep}\n${'='.repeat(72)}\n${fs.readFileSync(path.join(dir, file), 'utf8').trim()}\n`);
  }
  fs.writeFileSync(path.join(path.dirname(exe), 'THIRD_PARTY_NOTICES.txt'), parts.join('\n'));
}

const args = process.argv.slice(2);
{
  const all = args.includes('--all');
  const strict = all || process.env.CI === 'true';
  if (!hasGo()) {
    const message = '[net] Go が無いので echo-net を作りません（IP 制限のあるテスト先への接続は、この版では使えません）。https://go.dev/dl/';
    if (strict) {
      console.error(message);
      process.exit(1);
    }
    console.warn(message);
    process.exit(0);
  }
  const named = args.filter((a) => !a.startsWith('--'));
  const targets = all ? ALL : named.length ? named : [hostTarget()];
  for (const target of targets) build(target, '.', 'echo-net');
  // 試しの相手はこの PC 向けだけ（テストが使う。配布物には入れない）
  if (!all && !named.length) build(hostTarget(), './cmd/echo-net-testpeer', 'echo-net-testpeer');
}
