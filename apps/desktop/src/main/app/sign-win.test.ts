import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { jsignArgs, jsignCommand, signerNames } = require('../../../scripts/sign-win.cjs');

test('jsign にはアカウント/プロファイルとタイムスタンプを渡し、トークンは引数に書かない', () => {
  const args: string[] = jsignArgs('C:/a b.exe', { endpoint: 'jpe.codesigning.azure.net', account: 'acc', profile: 'prof' });
  assert.equal(args[args.indexOf('--keystore') + 1], 'jpe.codesigning.azure.net');
  assert.equal(args[args.indexOf('--alias') + 1], 'acc/prof');
  assert.equal(args[args.indexOf('--storepass') + 1], 'env:ECHO_WIN_SIGN_TOKEN');
  assert.equal(args[args.indexOf('--tsmode') + 1], 'RFC3161');
  assert.equal(args.at(-1), 'C:/a b.exe');
});

test('jsign は ECHO_JSIGN_JAR があれば java で jar を動かす（Actions の Windows）、無ければ PATH の jsign（手元の mac）', () => {
  assert.deepEqual(jsignCommand({}), { cmd: 'jsign', prefix: [] });
  assert.deepEqual(jsignCommand({ ECHO_JSIGN_JAR: ' ' }), { cmd: 'jsign', prefix: [] });
  assert.deepEqual(jsignCommand({ ECHO_JSIGN_JAR: 'D:/t/jsign.jar' }), { cmd: 'java', prefix: ['-jar', 'D:/t/jsign.jar'] });
});

// 試験専用の証明書（公開情報のみ）。署名者と中間 CA の 2 枚
const LEAF = `-----BEGIN CERTIFICATE-----
MIIDJzCCAg+gAwIBAgIULPIxlaxCWfa0CpcQ38b4lFDh5egwDQYJKoZIhvcNAQEL
BQAwHzEdMBsGA1UEAwwUVGVzdCBJbnRlcm1lZGlhdGUgQ0EwHhcNMjYxMTAyMjE1
MDQyWhcNMzYxMDMwMjE1MDQyWjBYMSowKAYDVQQKDCFHTk9TSVMsIExJTUlURUQg
TElBQklMSVRZIENPTVBBTlkxKjAoBgNVBAMMIUdOT1NJUywgTElNSVRFRCBMSUFC
SUxJVFkgQ09NUEFOWTCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBAJmz
8BBy2gUo4xL5+vwd58uyZK4U20/+NxOWbaB8pSga5L0n2ZkWvBIVy0T2aBFwB1Tl
/q8pHZuaFkEnetL76sYWHpaI4yYWcpuFpcFxGXy4rVxu/kBBoJGHmj6Lhuas1TZq
USKG0FUoIdJ0/TtQLQ3J435K6Wv6lo0vNikHYvjuZBCNnLU9jhr+pYB3e5sh4Aml
MurMl+0hNbhgWFfjsNxo/Oe5MgSyamuStu2+7qSq6QaKt6PnN4wjSRRpm2J6q+B1
bc/Dk5A3LCWutcbxjOy2n2/joyeGX7OK7PZwrz2TCCLteA+pcdaQ0iveZOwPmhpJ
tsesEvuiRvak9PhwpnMCAwEAAaMiMCAwCQYDVR0TBAIwADATBgNVHSUEDDAKBggr
BgEFBQcDAzANBgkqhkiG9w0BAQsFAAOCAQEAQw25VkIDmtP8GDUrJr5ohooPM2wn
7Z6V9jDsRLUJ8Tz/norcahr4XKhw+VbP+3dMDl9rLTfAbWdVAcP0rjDiShLF8Xd9
4ccYuxPDVC6vmFr615XCdwclQBNH52jvz5jagSGJ8ATf6IgfFBzs+Ph/HazDs8fu
c+S69cjbHaj0eBBQzQmRucSVoF8nQ+DRg5ZhpJH+dEn//DmsWzGRNciK4O7+AQKZ
lMET39C5hWII9aloWP/V1vIHTdaEnex+vNxhzxe7JV9c5y4WbLwTHoq4XQuk5LQ1
UrICmA+mmYSMDtQq3vHMoVSQl9kr/PwgE5LGn5gfhjyjwvgDI+Q+SWm2TQ==
-----END CERTIFICATE-----`;
const CA = `-----BEGIN CERTIFICATE-----
MIIC/jCCAeagAwIBAgIUXHNLnNa2sLu/ZXgEK4IbmsZQklkwDQYJKoZIhvcNAQEL
BQAwHzEdMBsGA1UEAwwUVGVzdCBJbnRlcm1lZGlhdGUgQ0EwHhcNMjYxMTAyMjE1
MDQyWhcNMzYxMDMwMjE1MDQyWjAfMR0wGwYDVQQDDBRUZXN0IEludGVybWVkaWF0
ZSBDQTCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBAN8DWGSqFwYkxTop
PArk5e7488MNyCFR40lMZdY8QLv2zRcXz/TRzURi2VNvaiikA+9CPSocWM2C7u5E
J7OigVvJveNPIUg/i8L7G32UqMx6Tj+kbnmZJdUFEr41wBl0FsIZezLTCeoa30DT
mB+bhxmMglOTd4fq8z8f7JitKYx46CH6Jnxt0/6Zo1tvYTdqzJ1A/wRIbOVYfUnU
b1QxOoj8PzvjLBGjNdOtpxbhIRXh34NLJ1sqHwghMKHhC0rWtAslRfjbe9F6/2Ya
5uuLSk4j65ldcZjsYKLmINAP4UyaPAtNO9Heqre0j8uVGNBYEOD4O68ADEGoAl/y
g8DCfeMCAwEAAaMyMDAwHQYDVR0OBBYEFAjZEJu66eGY2u4HyvPDgexIGU2cMA8G
A1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBALp3HbuFWL78KbTiZ/jw
YWJ+JTp+kQLSyBGwksbeF9ZiCeNLKrOhH5i+A/2OyJqVXR5hQwi59Ix7YMDHSNoi
gjDBKcOzdjX9EZmYIj8SQ9ySWaCzZqh395Ez1iKBXSV4EFL2t5I02hbxExeApCzm
IgeTswch9jU4I9ia2KRyxEfJwbKjXGDw4epBPRSEwbLGlX5luENJ8PLJ7yoBrp8O
Rvq9KWBuNfPSYX4IsvBHtm7RtNCLZmob7dtI/ye9YvZCXkNnQpmmUp/XtC4dBYPm
ynR2EGN1nSufQZpiYsGTO2o3gflmghmJzFRd1IPJsBv7/sE5xPbTXQEtJY54qydu
2Bk=
-----END CERTIFICATE-----`;

test('署名者の CN だけを取り出し、中間 CA の名前は含めない', () => {
  assert.deepEqual(signerNames(`${CA}\n${LEAF}\n`), ['GNOSIS, LIMITED LIABILITY COMPANY']);
  assert.deepEqual(signerNames(CA), []);
});
