// Windows の exe を Azure の Artifact Signing で署名する（electron-builder の win.signtoolOptions.sign から 1 ファイルずつ呼ばれる）。
//
// electron-builder 標準の azureSignOptions は PowerShell を使い、mac から Windows 版を作る経路（make package-win）では
// Parallels が無いと動かない。jsign は Java だけで動くので mac から署名できる。
// 鍵は Azure の外に出ない。ここで使うのは az のログインから都度もらう短命のトークンだけで、ファイルにも引数にも残さない。
//
// Actions の Windows のランナーでも同じ道を通す（package.yml。OIDC の azure/login の後に呼ばれる）:
//   ECHO_JSIGN_JAR  jsign の jar のパス。あれば `java -jar` で動かす（Windows に brew の jsign は無い）
//   ECHO_OPENSSL    openssl のパス（発行元の照合に使う。無ければ PATH の openssl）
//   ECHO_WIN_SIGN_TOKEN  署名のトークンを先にもらってあればそれを使う。Actions は GitHub の OIDC の札が数分で切れ、
//                   パッケージの途中で az がトークンを取り直せないので、Package の段の頭で 1 回だけ取って渡す（有効 1 時間ほど）
//   Windows の az は az.cmd なので、シェルを通して起こす（引数は下の固定の文字列だけ）
const { spawnSync } = require('node:child_process');
const { X509Certificate } = require('node:crypto');
const fs = require('node:fs');

const TIMESTAMP_URL = 'http://timestamp.acs.microsoft.com';

/** jsign の引数。トークンは環境変数で渡す（引数に書くと ps で見える） */
function jsignArgs(file, { endpoint, account, profile }) {
  return [
    '--storetype', 'TRUSTEDSIGNING',
    '--keystore', endpoint,
    '--storepass', 'env:ECHO_WIN_SIGN_TOKEN',
    '--alias', `${account}/${profile}`,
    '--tsaurl', TIMESTAMP_URL,
    '--tsmode', 'RFC3161',
    '--alg', 'SHA-256',
    '--replace',
    file,
  ];
}

/** jsign の起こし方。ECHO_JSIGN_JAR があれば java で jar を動かす */
function jsignCommand(env = process.env) {
  const jar = env.ECHO_JSIGN_JAR?.trim();
  return jar ? { cmd: 'java', prefix: ['-jar', jar] } : { cmd: 'jsign', prefix: [] };
}

function run(cmd, args, options) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', ...options });
  if (r.error) throw new Error(`${cmd} を起動できませんでした（docs/release.md の準備を確認）: ${r.error.message}`);
  return r;
}

function accessToken() {
  const r = run(
    'az',
    ['account', 'get-access-token', '--resource', 'https://codesigning.azure.net', '--query', 'accessToken', '-o', 'tsv'],
    // Windows の az は az.cmd（バッチ）で、Node はシェル無しではバッチを起こせない
    { stdio: ['ignore', 'pipe', 'inherit'], shell: process.platform === 'win32' },
  );
  const token = r.stdout?.trim();
  if (r.status !== 0 || !token) throw new Error('Azure のトークンを取れませんでした。az login を確認してください');
  return token;
}

/** exe の署名の領域（PE の Certificate Table）。無ければ空 */
function signatureBlock(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const read = (position, length) => {
      const buf = Buffer.alloc(length);
      fs.readSync(fd, buf, 0, length, position);
      return buf;
    };
    const pe = read(0x3c, 4).readUInt32LE(0);
    const optional = pe + 24;
    const dataDirs = optional + (read(optional, 2).readUInt16LE(0) === 0x20b ? 112 : 96);
    const entry = read(dataDirs + 4 * 8, 8);
    return read(entry.readUInt32LE(0), entry.readUInt32LE(4));
  } finally {
    fs.closeSync(fd);
  }
}

/** 証明書の PEM の並びから、署名者（CA でも時刻証明でもない、コード署名用の証明書）の CN を取り出す */
function signerNames(pems) {
  const CODE_SIGNING = '1.3.6.1.5.5.7.3.3';
  return (pems.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [])
    .map((pem) => new X509Certificate(pem))
    .filter((cert) => !cert.ca && Array.isArray(cert.keyUsage) && cert.keyUsage.includes(CODE_SIGNING))
    .map((cert) => /^CN=(.*)$/m.exec(cert.subject)?.[1]?.replace(/\\(.)/g, '$1')) // 社名のカンマは \, で返る
    .filter(Boolean);
}

/** 署名者の CN が発行元の名前と完全に同じか。違うまま出すと、その版からの自動更新がすべて失敗するので作る時点で止める */
function signedBy(file, publisher) {
  // 先頭 8 バイトは WIN_CERTIFICATE の見出しで、その後が PKCS#7
  const r = run(process.env.ECHO_OPENSSL?.trim() || 'openssl', ['pkcs7', '-inform', 'DER', '-print_certs'], {
    input: signatureBlock(file).subarray(8),
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  if (r.status !== 0) return false;
  return signerNames(r.stdout).includes(publisher);
}

function signFile(file, target) {
  const jsign = jsignCommand();
  const r = run(jsign.cmd, [...jsign.prefix, ...jsignArgs(file, target)], {
    stdio: 'inherit',
    env: { ...process.env, ECHO_WIN_SIGN_TOKEN: process.env.ECHO_WIN_SIGN_TOKEN?.trim() || accessToken() },
  });
  if (r.status !== 0) throw new Error(`Windows の署名に失敗しました: ${file}`);
  if (!signedBy(file, target.publisher)) {
    throw new Error(`署名の発行元に ECHO_WIN_PUBLISHER（${target.publisher}）がありません。証明書の CN と同じにしてください: ${file}`);
  }
}

module.exports = { jsignArgs, jsignCommand, signFile, signedBy, signerNames };
