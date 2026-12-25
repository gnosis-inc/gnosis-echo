import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProvider, resolveDraft, type AiConnection } from './ai-connections.ts';
import { awsRoleCredentials, gcloudProblem, parseAwsRole, type AwsRole } from './ai-google-aws.ts';

const ROLE: AwsRole = { type: 'google_aws_role', service_account: 'echo@my-project.iam.gserviceaccount.com', role_arn: 'arn:aws:iam::123456789012:role/echo', audience: 'echo-bedrock' };
const conn = (role: AwsRole): AiConnection => ({ id: 'b', label: '会社の Bedrock', kind: 'bedrock', apiKey: JSON.stringify(role), model: 'jp.anthropic.claude-opus-5-5', endpoint: 'https://bedrock-runtime.ap-northeast-1.amazonaws.com' });
const ASK = { system: 's', text: 't', schema: { type: 'object', properties: {} }, maxTokens: 10 };
const token = async () => 'gcloud-token';

type Call = { host: string; url: string; headers: Headers; body: string; redirect?: string };
/** Google・STS・Bedrock の偽の通信。answers で差し替える */
function fakeCloud(answers: { google?: () => Response; sts?: () => Response } = {}, lifeSeconds = 3600) {
  const calls: Call[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const host = new URL(url).hostname;
    calls.push({ host, url, headers: new Headers(init?.headers), body: String(init?.body ?? ''), redirect: init?.redirect });
    if (host === 'iamcredentials.googleapis.com') return answers.google?.() ?? Response.json({ token: 'id-token' });
    if (host.startsWith('sts.')) {
      if (answers.sts) return answers.sts();
      const Credentials = { AccessKeyId: 'ASIATEST', SecretAccessKey: 'secret', SessionToken: 'session', Expiration: Date.now() / 1000 + lifeSeconds };
      return Response.json({ AssumeRoleWithWebIdentityResponse: { AssumeRoleWithWebIdentityResult: { Credentials } } });
    }
    return Response.json({ message: 'bedrock まで届いた' }, { status: 400 });
  }) as typeof fetch;
  return { f, calls, hosts: () => calls.map((c) => c.host) };
}

test('ロールの設定: 要る 4 つがそろったものだけ受け取り、保存の前に断る', () => {
  assert.deepEqual(parseAwsRole(JSON.stringify({ ...ROLE, extra: 1 })), ROLE);
  for (const bad of [{ type: 'service_account' }, { service_account: 'evil.example/x@a.iam.gserviceaccount.com' }, { service_account: 'a@evil.example' }, { role_arn: 'arn:aws:iam::1:user/x' }, { audience: '' }]) {
    assert.throws(() => parseAwsRole(JSON.stringify({ ...ROLE, ...bad })), /ロールの設定/);
  }
  const draft = { kind: 'bedrock', endpoint: 'ap-northeast-1', model: 'jp.anthropic.claude-opus-5-5' };
  assert.throws(() => resolveDraft({}, { ...draft, apiKey: '{"type":' }), /ロールの設定/);
  assert.equal(resolveDraft({}, { ...draft, apiKey: JSON.stringify(ROLE) }).apiKey, JSON.stringify(ROLE));
});

test('Bedrock: gcloud のログイン → 身元証明 → ロール の順に替え、もらった権限で署名する。2 回目は使い回す', async () => {
  const { f, calls, hosts } = fakeCloud();
  const c = conn({ ...ROLE, audience: 'flow' });
  for (let i = 0; i < 2; i++) await assert.rejects(createProvider(c, { fetch: f, googleToken: token }).structured(ASK), /bedrock まで届いた/);
  assert.deepEqual(hosts(), ['iamcredentials.googleapis.com', 'sts.ap-northeast-1.amazonaws.com', 'bedrock-runtime.ap-northeast-1.amazonaws.com', 'bedrock-runtime.ap-northeast-1.amazonaws.com']);
  const [google, sts, bedrock] = calls;
  assert.equal(google.headers.get('authorization'), 'Bearer gcloud-token');
  assert.deepEqual(JSON.parse(google.body), { audience: 'flow' });
  const form = new URLSearchParams(sts.body);
  assert.deepEqual([form.get('Action'), form.get('RoleArn'), form.get('WebIdentityToken')], ['AssumeRoleWithWebIdentity', ROLE.role_arn, 'id-token']);
  assert.match(bedrock.headers.get('authorization') ?? '', /^AWS4-HMAC-SHA256 Credential=ASIATEST\/\d+\/ap-northeast-1\/bedrock\/aws4_request/);
  assert.equal(bedrock.headers.get('x-amz-security-token'), 'session');
  // 署名には host が入るが、ヘッダーでは渡さない（Electron の net.fetch が断る）
  assert.match(bedrock.headers.get('authorization') ?? '', /SignedHeaders=[^,]*\bhost\b/);
  assert.ok(calls.every((x) => !x.headers.has('host')));
  assert.ok(calls.every((x) => x.redirect === 'error'));
  // Google のトークンは Google にだけ、証明は STS にだけ渡る
  assert.ok(calls.filter((x) => JSON.stringify([x.body, [...x.headers]]).includes('gcloud-token')).every((x) => x.host === 'iamcredentials.googleapis.com'));
});

test('権限: 同時に頼まれても 1 回だけ取り、切れる 5 分前からは取り直す', async () => {
  const { f, hosts } = fakeCloud();
  const role = { ...ROLE, audience: 'cache' };
  const at = (min: number) => awsRoleCredentials(role, 'us-east-1', { fetch: f, token, now: () => Date.now() + min * 60_000 });
  await Promise.all([at(0), at(0)]);
  await at(54);
  assert.equal(hosts().length, 2);
  await at(56);
  assert.equal(hosts().length, 4);
});

test('断られた理由を見せ、失敗は覚えない。つながらなかったときは 1 回だけやり直す', async () => {
  const role = { ...ROLE, audience: 'errors' };
  const go = (f: typeof fetch) => createProvider(conn(role), { fetch: f, googleToken: token }).structured(ASK);
  await assert.rejects(go(fakeCloud({ google: () => Response.json({ error: { message: 'getOpenIdToken denied' } }, { status: 403 }) }).f), /身元証明.*403.*getOpenIdToken denied/s);
  await assert.rejects(go(fakeCloud({ sts: () => Response.json({ Error: { Message: 'Not authorized' } }, { status: 403 }) }).f), /ロールに入れません.*403.*Not authorized/s);
  let n = 0;
  const flaky = fakeCloud({ sts: () => { throw new TypeError(`切れた ${++n}`); } });
  await assert.rejects(awsRoleCredentials(role, 'ap-northeast-1', { fetch: flaky.f, token }), /切れた 2/);
  await assert.rejects(go(fakeCloud().f), /bedrock まで届いた/);
});

test('gcloud の失敗: ログイン切れと、入っていないのを分けて知らせる', async () => {
  assert.match(gcloudProblem('ERROR: Reauthentication failed. Please run: $ gcloud auth login'), /ログインが切れて/);
  assert.match(gcloudProblem('zsh: command not found: gcloud'), /Google Cloud CLI を入れて/);
  const expired = async () => { throw new Error(gcloudProblem('reauth')); };
  await assert.rejects(createProvider(conn({ ...ROLE, audience: 'login' }), { fetch: fakeCloud().f, googleToken: expired }).structured(ASK), /gcloud auth login/);
});
