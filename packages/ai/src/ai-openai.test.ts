// `npm test -w @gnosis-echo/desktop`（Node の型ストリップで .ts をそのまま実行する）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { azureBaseUrl, toInputContent } from './ai-openai.ts';

test('azureBaseUrl: リソースの URL でも /openai/v1 付きでも、v1 の base URL にする', () => {
  assert.equal(azureBaseUrl('https://example.openai.azure.com'), 'https://example.openai.azure.com/openai/v1/');
  assert.equal(azureBaseUrl(' https://example.openai.azure.com/ '), 'https://example.openai.azure.com/openai/v1/');
  assert.equal(azureBaseUrl('https://example.openai.azure.com/openai/v1/'), 'https://example.openai.azure.com/openai/v1/');
  assert.equal(azureBaseUrl('https://example.cognitiveservices.azure.com/openai/deployments/x?api-version=1'), 'https://example.cognitiveservices.azure.com/openai/v1/');
  assert.throws(() => azureBaseUrl('http://example.openai.azure.com'), /https/);
});

test('toInputContent: 添付を先に、依頼文を最後に。画像は名前を添え、PDF はファイル、テキストは題名つき', () => {
  const parts = toInputContent(
    [
      { name: '画面.png', kind: 'image', mediaType: 'image/png', data: 'iVBO' },
      { name: '仕様.pdf', kind: 'pdf', data: 'JVBE' },
      { name: 'メモ "a".txt', kind: 'text', text: '本文' },
    ],
    '依頼',
  );
  assert.deepEqual(parts, [
    { type: 'input_text', text: '添付資料（画像）: 画面.png' },
    { type: 'input_image', detail: 'auto', image_url: 'data:image/png;base64,iVBO' },
    { type: 'input_file', filename: '仕様.pdf', file_data: 'data:application/pdf;base64,JVBE' },
    { type: 'input_text', text: `<document title="メモ 'a'.txt">\n本文\n</document>` },
    { type: 'input_text', text: '依頼' },
  ]);
  assert.deepEqual(toInputContent([], 'だけ'), [{ type: 'input_text', text: 'だけ' }]);
});
