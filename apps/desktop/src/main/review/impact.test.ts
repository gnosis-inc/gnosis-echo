import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Project, ProjectConfig, writeScreen, emptyModelLocal, writeModelLocal, appendHistory } from '@gnosis-echo/core';
import { impactPath, reviewImpactContext } from './impact.ts';
import { holdForHuman } from '../browser/human-only-tabs.ts';

test('impact discovery combines the account map, concrete observed URLs, browser tabs and history without input or storage', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'echo-impact-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = new Project(root);
  project.writeConfig(ProjectConfig.parse({ name: 'Example', baseUrl: 'https://app.test' }));
  writeScreen(project, { id: 'settings', title: 'Preferences', path: '/settings/:id', accounts: ['member'], hands: [], controls: [{ role: 'button', name: 'Save notifications' }] });
  writeScreen(project, { id: 'admin', title: 'Admin only', path: '/admin', accounts: ['admin'], hands: [] });
  const local = emptyModelLocal('member');
  local.screens.settings = { url: 'https://app.test/settings/42', depth: 1, ariaExcerpt: 'raw-input-must-not-leave', seenAt: new Date().toISOString(), storage: { cookies: [], localStorage: {}, sessionStorage: { secret: 'private-storage' } } };
  writeModelLocal(root, local);
  const common = { id: 'h', t: new Date().toISOString(), account: 'member', device: 'pc' };
  appendHistory(root, { ...common, kind: 'nav', url: 'https://app.test/reports', title: 'Reports', how: 'link' });
  appendHistory(root, { ...common, kind: 'nav', account: 'admin', url: 'https://app.test/admin', title: 'Admin only', how: 'open' });
  appendHistory(root, { ...common, kind: 'step', url: 'https://app.test/reports', step: { action: 'fill', role: 'textbox', name: 'Name', value: 'private-input', describe: 'Enter name' } });
  const context = reviewImpactContext(root, 'member', [{ url: 'https://app.test/billing', title: 'Invoices' }, { url: 'https://other.test/private', title: 'External' }]);
  assert.deepEqual(context.pages.map(p => p.path), ['/settings/42', '/billing', '/reports']);
  assert.match(context.map, /Save notifications/);
  const serialized = JSON.stringify(context);
  for (const secret of ['private-input', 'private-storage', 'raw-input-must-not-leave', 'Admin only', 'External']) assert.ok(!serialized.includes(secret), secret);
  const preview = reviewImpactContext(root, 'member', [{ url: 'http://localhost:3000/preview-page', title: 'Preview page' }, { url: 'https://other.test/private', title: 'External' }], 'http://localhost:3000');
  assert.deepEqual(preview.pages.map(p => p.path), ['/settings/42', '/preview-page', '/reports'], 'source knowledge and selected environment paths are usable; third-party pages stay excluded');
});

test('navigation rejects cross-origin, parameter templates, human-only and action/authentication URLs', () => {
  const base = 'https://app.test';
  for (const url of ['https://other.test/x', 'https://user:password@app.test/x', '/settings/:id', '/settings/[id]', '/logout', '/delete/1', '/unsubscribe', '/oauth/callback?code=private', '/settings?token=private', '/#/logout', '/#access_token=private', '/#/settings?api_key=private']) assert.equal(impactPath(url, base), null, url);
  const release = holdForHuman('human-only-code');
  try { assert.equal(impactPath('/human-only-code', base), null); } finally { release(); }
  assert.equal(impactPath('/settings?tab=notifications', base), '/settings?tab=notifications');
  assert.equal(impactPath('/#/settings', base), '/#/settings');
});
