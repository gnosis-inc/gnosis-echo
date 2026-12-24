// Renderer acceptance flow. Main-process pinning, storage and result rules are tested in review.test.ts.
import assert from 'node:assert/strict';
import path from 'node:path';
import { RECORDER_JS } from '@gnosis-echo/core';
import { highlightSnapshotScript } from '../src/main/browser/change-highlights.ts';
import { openMap } from './open-map.mjs';

export async function verifyReviewFlow(page, url, lang, output) {
  const words = lang === 'ja' ? {
    start: '確認を開始', ready: '役割・データ・表示の準備を確認した', capture: '証拠を撮影', after: '変更後を操作', actual: '実際の結果・理由', judgement: '手動の判断', save: '判断を保存', updates: 'PR の更新を確認', next: '新しい版で確認', old: '前の版の結果', tests: '既存機能の検証: 未接続', evidence: 'この判断の証拠を見る', open: 'ブラウザで開く', 
  } : {
    start: 'Start Review', ready: 'Role, data and display are ready', capture: 'Capture Evidence', after: 'Open After', actual: 'Actual Result / Reason', judgement: 'Manual Judgement', save: 'Save Judgement', updates: 'Check for PR Updates', next: 'Review New Version', old: 'Results from an Earlier Version', tests: 'Existing Feature Tests: Not Connected', evidence: 'View Evidence for This Judgement', open: 'Open in Browser', 
  };
  // 右の欄の「PR」（見えている PR 用のタブのもの）と、その中の結果のタブ
  const side = page.locator('.side-review.on');
  const reviewTab = (id) => side.locator('.review-panel-tabs [role=tab]').nth(id);
  // 選んだ画面をブラウザで開く（手動の確認はこのあと撮影できる）
  const openTarget = () => side.locator('.review-target-detail').getByRole('button', { name: words.open, exact: true }).click();
  const pickTarget = (id) => side.locator(`.review-target-list [data-target="${id}"]`).click();
  const shotPage = await page.context().browser().newPage();
  await shotPage.setViewportSize({ width: 800, height: 520 });
  await shotPage.setContent('<html><body style="font:18px system-ui;padding:50px;background:#f8fafb"><h1>Notifications</h1><label><input type="checkbox" checked> Email notifications</label><p><button>Save settings</button></p></body></html>');
  await shotPage.locator('button').evaluate((el) => { el.textContent = 'Saved'; el.style.background = '#0d655a'; el.style.color = 'white'; });
  const after = `data:image/jpeg;base64,${(await shotPage.screenshot({ type: 'jpeg' })).toString('base64')}`;
  await shotPage.close();
  await page.addInitScript(({ after }) => {
    const original = window.echo;
    const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40);
    const pr = { url: 'https://github.com/example/app/pull/12', number: 12, repo: 'example/app', title: 'Save notification preferences', merged: true, head: B, base: C, ancestor: A, body: 'Save a preference, then reload. The saved preference should remain.', files: [{ path: 'src/settings.tsx', status: 'modified' }, { path: 'src/shared/api.ts', status: 'modified' }, { path: 'README.md', status: 'modified' }] };
    const screens = [
      { id: 'settings', name: 'Notifications', path: '/settings', sources: ['src/settings.tsx', 'src/shared/'], steps: 'Save a preference, then reload the page', expected: 'The saved preference remains after reload' },
      { id: 'dashboard', name: 'Dashboard', path: '/', sources: ['src/shared/'], steps: 'Reload the dashboard', expected: 'The saved notification preference is shown' },
    ];
    const settings = { after: 'http://localhost:3001', afterSha: B, role: 'member', data: 'Seeded account', screens };
    let run = null;
    const summary = () => run ? [{ id: run.id, at: run.at, pr: run.pr, ended: run.ended }] : [];
    const clone = (v) => structuredClone(v);
    let discovery = 'github';
    let highlightMode = 'pending', releaseHighlights, routeMode = 'pending', releaseRoutes, browserState, previewEnvironment;
    let highlightCalls = 0, highlightState = { located: [0], changed: false, settled: true };
    const related = {
      change: pr.url, head: B, items: 84,
      rows: [
        { item: { id: '16', number: '16', content: 'Several members can have roles and groups edited at once' }, screens: ['settings'], evidence: [{ kind: 'route', detail: 'Notifications' }, { kind: 'part', detail: 'settings' }, { kind: 'route', detail: 'Dashboard' }, { kind: 'part', detail: 'api' }, { kind: 'api', detail: 'notify' }], estimated: false },
        { item: { id: '14', number: '14', content: 'Inviting several users adds them to the chosen group' }, screens: ['settings'], evidence: [{ kind: 'route', detail: 'Notifications' }, { kind: 'part', detail: 'settings' }], estimated: false },
        { item: { id: '17', number: '17', content: 'Resetting the sign-in method signs the member out' }, screens: ['settings'], evidence: [{ kind: 'route', detail: 'Notifications' }], estimated: false },
        { item: { id: '32', number: '32', content: 'Dashboards can be created and viewed with the permission' }, screens: ['dashboard'], evidence: [{ kind: 'route', detail: 'Dashboard' }, { kind: 'api', detail: 'api' }, { kind: 'estimate', detail: 'src/shared/api.ts' }], estimated: true },
      ],
      orphans: [{ id: 'dashboard', name: 'Dashboard', file: 'src/shared/api.ts', reason: 'The dashboard displays the saved preference.', suggestion: 'The dashboard shows the saved notification preference' }],
      unmapped: ['src/jobs/digest.ts'],
      candidates: [{ id: '16', number: '16', content: 'Several members can have roles and groups edited at once' }, { id: '83', number: '83', content: 'Monitoring alerts are delivered' }],
      dismissed: { rows: [], orphans: [], files: [] },
    };
    window.__reviewHighlightState = (state) => { highlightState = state; };
    window.__reviewHighlightCalls = () => highlightCalls;
    window.__reviewEnvironment = () => clone(previewEnvironment);
    const browserListeners = new Set(), destinations = [];
    const emit = () => { for (const handler of browserListeners) handler(clone(browserState)); };
    window.__reviewBrowserNavigate = (url) => { browserState = { ...browserState, url }; emit(); };
    // PR 用のタブ（main の review:checklistOpen と同じ決まり: PR・実行先が同じならそのタブへ移る）
    let prTabs = 0;
    window.__reviewTabs = () => clone(browserState.tabs.filter((tab) => tab.review));
    const activeTab = () => browserState.tabs.find((tab) => tab.active);
    const showTab = (id) => { browserState = { ...browserState, tabs: browserState.tabs.map((tab) => ({ ...tab, active: tab.id === id })) }; const tab = activeTab(); browserState.url = tab.url; emit(); };
    const openPrTab = async (url, environment, runId) => {
      await methods.browserState();
      const key = JSON.stringify([url, environment?.url ?? '']);
      let tab = browserState.tabs.find((x) => x.review?.key === key);
      if (!tab) {
        const label = `${url.includes('/-/merge_requests/') ? '!' : '#'}${url.split('/').pop()}`;
        tab = { id: `pr${++prTabs}`, title: 'Example Domain', url: environment?.url ?? 'https://example.com/', loading: false, active: false, account: 'admin', device: 'pc', review: { key, url, label, ...(environment ? { environment } : {}) } };
        browserState = { ...browserState, tabs: [...browserState.tabs, tab] };
      }
      if (runId) tab.review = { ...tab.review, run: runId };
      showTab(tab.id);
    };
    const markRun = (id) => { const tab = activeTab(); if (tab?.review) { tab.review = { ...tab.review, ...(id ? { run: id } : {}) }; if (!id) delete tab.review.run; emit(); } };
    window.__reviewRoutes = (mode) => { routeMode = mode; releaseRoutes?.(); };
    window.__reviewDestinations = () => destinations.slice();
    window.__reviewHighlights = (mode) => { highlightMode = mode; releaseHighlights?.(); };
    window.__reviewDiscovery = (mode) => { discovery = mode; };
    // 確認項目: 保存は手元のメモリ。失敗・AI の呼び出し回数・実行先を開いた回数を数える
    const checklist = { items: [], candidates: null, results: [] };
    let checklistFail = false, suggestCalls = 0, impactCalls = 0, openCalls = 0;
    window.__checklistFail = (on) => { checklistFail = on; };
    window.__checklistCounts = () => ({ suggestCalls, impactCalls, openCalls, saved: clone(checklist) });
    const checklistKey = { head: B, body: '0123456789abcdef', account: 'default', lang: 'ja' };
    let guide = { checks: [], unknowns: '' }, guideMode = 'pending', releaseGuide, guideCalls = 0;
    window.__reviewGuide = mode => { guideMode = mode; releaseGuide?.(); };
    window.__reviewGuideCalls = () => guideCalls;
    const guidePreview = () => ({ id: 'guide', pr: clone(pr), environment: previewEnvironment, pages: clone(screens), guide: clone(guide), instructions: '' });
    let savedRange = null;
    const rangePreview = () => ({ id: 'range-fixture', at: '2026-11-01T00:00:00Z', from: { input: 'v1', sha: A, kind: 'tag' }, to: { input: 'release', sha: B, kind: 'branch' }, ancestor: A,
      changes: [{ sha: B, at: '2026-11-01T00:00:00Z', subject: 'Save notification preferences', merge: true, pr: { provider: 'github', number: 12, url: pr.url }, files: [{ path: 'src/settings.tsx', status: 'modified' }], empty: false },
        { sha: C, at: '2026-11-01T00:00:00Z', subject: 'Update release notes', merge: false, files: [], empty: true }], files: [{ path: 'src/settings.tsx', status: 'modified' }] });
    const methods = {
      reviewRangeRefs: async () => ({ tags: ['v1'], branches: ['release'] }),
      reviewRangeList: async () => savedRange ? [{ ...savedRange, changes: savedRange.changes.length }] : [],
      reviewRangeStart: async (from, to) => { if (from !== 'v1' || to !== 'release') throw new Error('Unexpected comparison range'); return clone(savedRange = rangePreview()); },
      reviewRangeRead: async () => clone(savedRange),
      reviewRangeOpen: async () => {},
      reviewGuideStart: async (_url, environment) => { previewEnvironment = environment; return guidePreview(); },
      reviewGuideOpen: async (_id, screen) => {
        if (screen) return methods.reviewPreviewNavigate(_id, screen);
        browserState = { ...await methods.browserState(), url: previewEnvironment?.url ?? 'https://example.com/' };
        for (const handler of browserListeners) handler(clone(browserState));
      },
      reviewGuidePrepare: async () => {
        guideCalls++;
        if (guideMode === 'pending') await new Promise(resolve => { releaseGuide = resolve; });
        if (guideMode === 'error') throw new Error('Proposal preparation unavailable');
        guide = { checks: [...guide.checks.filter(c => c.source === 'manual'), ...(guideMode === 'empty' ? [] : [{ id: 'ai-proposal', kind: 'change', source: 'ai', title: 'Retain saved preferences', steps: 'Save a preference, then reload', expected: 'The saved preference remains', prerequisites: 'A seeded account', pageId: '', file: 'PR', quote: 'Save a preference, then reload.' }])], unknowns: 'The API error contract needs clarification.' };
        return guidePreview();
      },
      reviewGuideSaveCheck: async (_id, check, checkId) => { if (checkId === undefined) guide.checks.push({ ...check, id: crypto.randomUUID(), source: 'manual' }); else guide.checks.splice(guide.checks.findIndex(c => c.id === checkId), 1, ...(check ? [{ ...check, id: checkId, source: 'manual' }] : [])); return guidePreview(); },
      reviewGuideClear: async () => {},
      onReviewGuideChanged: () => () => {},

      reviewChecklist: async (url, environment) => ({ pr: { ...clone(pr), url, body: '## Test plan\n- Toggle email notifications, save and reload\n- [ ] The dashboard order is unchanged' }, key: checklistKey, environment: environment?.url ?? 'https://example.com/', steps: ['Toggle email notifications, save and reload', 'The dashboard order is unchanged'], items: clone(checklist.items), candidates: clone(checklist.candidates), results: clone(checklist.results) }),
      reviewChecklistOpen: async (url, environment, runId) => { openCalls++; await openPrTab(url, environment, runId); },
      reviewTabRun: async (id) => markRun(id),
      browserOpen: async () => methods.browserState(),
      browserTab: async (id) => showTab(id),
      reviewChecklistSave: async (_url, _key, change) => {
        if (checklistFail) throw new Error('Disk is full');
        if (change.items) checklist.items = clone(change.items);
        if (change.candidates !== undefined) checklist.candidates = clone(change.candidates);
        return clone(checklist.items);
      },
      reviewChecklistResult: async (_url, _key, environment, item, state, note) => { const result = { item, head: B, environment, account: 'default', state, note, at: new Date().toISOString() }; checklist.results.push(result); return clone(result); },
      reviewChecklistSuggest: async () => {
        suggestCalls++;
        checklist.candidates = [
          { id: 'c1', kind: 'keep', action: 'Existing alerts still arrive', expected: 'An alert email is received', screen: '', ui: true, basis: 'Shared notification sender changed', file: 'src/shared/api.ts', quote: '+send(alert)', grounded: true },
          { id: 'c2', kind: 'keep', action: 'Nightly digest job still runs', expected: 'Digest is generated', screen: '', ui: false, basis: 'Background job reads preferences', file: 'src/shared/api.ts', quote: '+digest()', grounded: false },
        ];
        return clone(checklist.candidates);
      },
      reviewPreview: async (url, environment) => { previewEnvironment = environment; return { id: 'preview', pr: { ...clone(pr), url }, environment }; },
      browserState: async () => browserState ??= clone(await original.browserState()),
      onBrowserState: (handler) => { browserListeners.add(handler); return () => browserListeners.delete(handler); },
      reviewPreviewNavigate: async (_id, screen) => {
        const target = screens.find(s => s.id === screen);
        browserState = { ...await methods.browserState(), url: new URL(target.path, previewEnvironment?.url ?? 'https://example.com').href, title: target.name };
        destinations.push(target.path); for (const handler of browserListeners) handler(clone(browserState));
      },
      reviewImpactPages: async () => {
        impactCalls++;
        if (routeMode === 'pending') await new Promise(resolve => { releaseRoutes = resolve; });
        if (routeMode === 'error') throw new Error('Page discovery unavailable');
        const pages = screens.map(s => ({ id: s.id, name: s.name, path: s.path, reason: s.id === 'settings' ? 'Saved preferences now remain after reload.' : 'The dashboard displays the saved preference.', file: 'src/settings.tsx', quote: '+persistPreference(value)', route: 'Navigation → Preferences → Notifications' }));
        await methods.reviewPreviewNavigate('preview', pages[0].id);
        return { pages, opened: true };
      },
      // 関係する行（テスト）。確かな行・推定の行・未特定のファイル・テストが無い変わった画面
      reviewRelated: async () => clone(related),
      reviewRelatedDecide: async (_ref, decision) => {
        window.__reviewRelatedDecisions = [...(window.__reviewRelatedDecisions ?? []), decision];
        if (decision.kind === 'row') {
          const all = [...related.rows, ...related.dismissed.rows], row = all.find(r => r.item.id === decision.item);
          row.decision = decision.decision ?? undefined;
          if (decision.decision === 'added') { row.estimated = false; row.evidence = row.evidence.filter(e => e.kind !== 'estimate'); }
          related.rows = all.filter(r => r.decision !== 'removed'); related.dismissed.rows = all.filter(r => r.decision === 'removed');
        } else if (decision.kind === 'unmapped') {
          related.unmapped = related.unmapped.filter(f => f !== decision.file); related.dismissed.files = related.dismissed.files.filter(f => f !== decision.file);
          if (decision.item === 'none') related.dismissed.files.push(decision.file);
          else if (decision.item === null) related.unmapped.push(decision.file);
          else related.rows.push({ item: { id: decision.item, number: '83', content: 'Monitoring alerts are delivered' }, screens: [], evidence: [{ kind: 'part', detail: decision.file.split('/').pop().replace(/\.[a-z]+$/, '') }], estimated: false });
        } else {
          const all = [...related.orphans, ...related.dismissed.orphans], orphan = all.find(o => o.id === decision.screen);
          related.orphans = all.filter(o => o !== orphan); related.dismissed.orphans = related.dismissed.orphans.filter(o => o !== orphan);
          if (decision.decision === 'skip') related.dismissed.orphans.push(orphan);
          else related.orphans.push(orphan);
        }
        return clone(related);
      },
      reviewHighlights: async () => {
        highlightCalls++; highlightState = { located: [0], changed: false, settled: true };
        if (highlightMode === 'pending') await new Promise(resolve => { releaseHighlights = resolve; });
        if (highlightMode === 'error') throw new Error('Highlight service unavailable');
        if (highlightMode === 'empty') return { highlights: [] };
        if (highlightMode === 'stale') { highlightMode = 'ready'; return { highlights: [], stale: true }; }
        return { highlights: [{ element: 0, number: 1, located: true, title: 'Saved preferences remain', detail: 'Reloading keeps the notification setting you saved.', file: 'src/settings.tsx', quote: '+persistPreference(value)' }] };
      },
      reviewHighlightsState: async () => highlightState, reviewHighlightsHide: async () => {}, reviewPreviewClear: async () => {},
      reviewList: async () => clone(summary()), reviewSettings: async () => clone(settings), reviewInspect: async () => clone(pr), reviewRead: async () => clone(run),
      reviewCandidates: async (page = 1, state = 'merged', branch) => {
        const targetBranch = branch === null ? 'develop' : branch ?? window.__reviewBranch ?? 'develop';
        if (targetBranch === 'missing') throw new Error('HTTP 404');
        window.__reviewBranch = targetBranch;
        if (discovery === 'error') throw new Error('Repository authentication failed');
        const gitlab = discovery === 'gitlab';
        const repository = gitlab ? { provider: 'gitlab', host: 'git.example.test', repo: 'team/app', url: 'https://git.example.test/team/app' } : { provider: 'github', host: 'github.com', repo: 'example/app', url: 'https://github.com/example/app' };
        return { repository, targetBranch, page, hasMore: discovery !== 'empty' && page === 1, items: discovery === 'empty' ? [] : [{ number: page === 1 ? 12 : 11, title: 'Save notification preferences', url: `${repository.url}/${gitlab ? '-/merge_requests' : 'pull'}/${page === 1 ? 12 : 11}`, state, draft: false, source: 'fix/preferences', target: targetBranch, updatedAt: '2026-11-05T01:00:00Z' }] };
      },
      reviewStart: async () => {
        run = { id: crypto.randomUUID(), at: new Date().toISOString(), pr: clone(pr), settings: clone(settings), targets: screens.map((s) => ({ ...clone(s), reasons: s.id === 'settings' ? ['src/settings.tsx', 'src/shared/api.ts'] : ['src/shared/api.ts'], evidence: [], results: [] })), unmapped: ['README.md'] };
        return clone(run);
      },
      // main と同じく、AI の確認は押したタブのまま、手動の確認は変更後の環境の別のタブ（別の右の欄）へ移る
      reviewOpen: async (_id, _target) => {
        const side = 'after';
        if (run.automation) { markRun(run.id); return clone(browserState); }
        window.__reviewOpens = (window.__reviewOpens ?? 0) + 1;
        const key = JSON.stringify(['/p', run.pr.url, `after:${settings.after}`, 'admin']);
        window.__reviewBoundTab = `side-${side}`;
        let tab = browserState.tabs.find((x) => x.review?.key === key);
        if (!tab) {
          tab = { id: `side-${side}`, title: side, url: settings.after, loading: false, active: false, account: 'admin', device: 'pc', review: { key, url: run.pr.url, label: '#12', run: run.id } };
          browserState = { ...browserState, tabs: [...browserState.tabs, tab] };
        }
        showTab(tab.id);
        return clone(browserState);
      },
      reviewCapture: async (_id, target) => {
        // main と同じく、撮影は最後に開いたタブ（対象）でだけ
        if (!run.automation && activeTab()?.id !== window.__reviewBoundTab) throw new Error('Reopen the target page before capturing');
        const captures = run.targets.find((x) => x.id === target).evidence;
        captures.push({ id: crypto.randomUUID(), side: 'after', at: new Date().toISOString(), url: `${settings.after}/?capture=${captures.length + 1}`, sha: B, versionSource: 'user', image: after, width: 800, height: 520, conditions: '{}', history: [{ action: 'click', describe: 'Save settings' }, { action: 'press', describe: 'Reload page' }] });
        return clone(run);
      },
      reviewResult: async (_id, target, result) => {
        const t = run.targets.find((x) => x.id === target);
        t.results.push({ ...result, at: new Date().toISOString(), evidence: t.evidence.map((e) => e.id), method: 'manual', versionSource: 'user' });
        return clone(run);
      },
      reviewLatest: async () => { run.superseded = { head: C, base: C, at: new Date().toISOString() }; return true; },
      reviewAutoStart: async (url, options) => {
        // テストから止めておける: 計画づくりの最中・失敗を再現する
        const hold = window.__reviewAutoHold;
        if (hold) { window.__reviewAutoHold = null; const error = await hold; if (error) throw new Error(error); }
        const inputCheck = options?.inputCheck;
        await methods.reviewStart();
        run.pr.url = url;
        run.pr.number = 12;
        run.settings.afterSha = '';
        if (options?.environment) { run.environment = options.environment; run.settings.after = options.environment.url; run.planId = options.planId ?? run.id; }
        run.unmapped = [];
        run.automation = { status: 'done', message: 'AI completed its observations', model: 'fixture', account: 'default', skipped: [{ file: 'README.md', reason: 'Documentation only' }], tests: [{ id: 'persist', title: 'Preference persistence', reason: 'Checks the changed save operation', state: 'failed', runId: 'fixture-run', detail: 'Preference reset after reload' }], log: [] };
        run.automation.tests[0].attempts = [{ at: run.at, state: 'blocked', runId: 'fixture-interrupted', detail: 'Earlier navigation was interrupted' }, { at: run.at, state: 'failed', runId: 'fixture-run', detail: 'Preference reset after reload' }];
        run.targets[0].results = [{ at: new Date().toISOString(), state: 'judgement', observed: 'different', actual: 'The saved value reverted after reload', method: 'ai', evidence: [], versionSource: 'unknown' }];
        if (inputCheck) {
          window.__reviewInputCheck = clone(inputCheck);
          run.automation.mode = 'inputs'; run.automation.tests = [];
          run.targets = [run.targets[0]];
          const target = run.targets[0];
          target.inputStartedAt = new Date().toISOString(); target.name = 'Contact · invalid format'; target.expected = 'Malformed email is rejected';
          target.inputProbe = { field: 'Contact', kind: 'format', file: 'src/settings.tsx', quote: '+<input type="email" required />' };
          target.results[0] = { ...target.results[0], observed: 'expected', actual: 'The email field reports a format error. No form was submitted.', inputAttempted: true, inputEvidence: '{"inputValidation":{"length":12,"valid":false,"failures":["typeMismatch"]}}' };
        }
        // 押した PR 用のタブに結果が付く。別の実行先で使ったときは、その実行先の PR 用のタブ
        if ((activeTab()?.review?.environment?.url ?? '') === (options?.environment?.url ?? '')) markRun(run.id);
        else await openPrTab(url, options.environment, run.id);
        return clone(run);
      },
      reviewAutoWaiting: async () => Boolean(window.__reviewQueue),
      reviewAutoStop: async () => { if (window.__reviewQueue) { window.__reviewQueue = false; delete run.queued; } else { run.automation.status = 'stopped'; } },
      reviewAutoResume: async () => { if (window.__reviewQueue) { run.queued = true; return clone(run); } run.automation.status = 'running'; run.automation.targetId = 'dashboard'; return clone(run); },
    };
    window.__reviewSnapshot = () => clone(run);
    window.__reviewTurn = () => { window.__reviewQueue = false; delete run.queued; run.automation.status = 'running'; run.automation.targetId = 'dashboard'; };
    window.__reviewProgress = (status = 'running') => { run.automation.status = status; run.automation.targetId = 'dashboard'; };
    window.__reviewRun = () => browserState.tabs.find((tab) => tab.active)?.review?.run;
    window.echo = new Proxy(original, { get: (target, name) => name in methods ? methods[name] : target[name] });
  }, { after });
  await page.goto(url);
  await page.locator('[data-nav="change"]').first().click(); await page.locator('[data-nav="review"]').click(); await page.locator('.review-pick-env input').check();
  await page.locator('.review-setup').waitFor();
  await page.locator('.review-candidates button').waitFor();
  await page.getByLabel(lang === 'ja' ? 'PR / MR の状態' : 'PR / MR Status', { exact: true }).selectOption('merged');
  assert.equal(await page.locator('.review-setup input[type="url"]').isVisible(), false, 'URL entry is optional');
  await page.screenshot({ path: path.join(output, `review-discovery.${lang}.png`) });
  const branch = page.getByLabel(lang === 'ja' ? 'マージ先ブランチ' : 'Target Branch', { exact: true });
  const applyBranch = () => page.getByRole('button', { name: lang === 'ja' ? '適用' : 'Apply', exact: true }).click();
  assert.equal(await branch.inputValue(), 'develop');
  await branch.fill('release/2026');
  assert.equal(await page.locator('.review-candidates button').first().isDisabled(), true);
  await applyBranch();
  await page.locator('.review-candidates button').getByText('fix/preferences → release/2026', { exact: false }).waitFor();
  await page.getByRole('button', { name: lang === 'ja' ? 'さらに読み込む' : 'Load More', exact: true }).click();
  assert.equal(await page.locator('.review-candidates button').count(), 2);
  await page.screenshot({ path: path.join(output, `review-branch.${lang}.png`) });
  for (const width of [300, 420]) {
    await page.locator('.review-workspace').evaluate((el, width) => { el.style.width = `${width}px`; el.style.flex = 'none'; }, width);
    assert.equal(await page.locator('.review-branch').evaluate(el => el.scrollWidth <= el.clientWidth), true, 'branch controls fit narrow panels');
    await page.screenshot({ path: path.join(output, `review-branch-${width}.${lang}.png`) });
  }
  await page.locator('.review-workspace').evaluate(el => { el.style.width = ''; el.style.flex = ''; });
  await branch.fill('missing'); await applyBranch();
  await page.getByRole('alert').getByText('HTTP 404', { exact: true }).waitFor();
  assert.equal(await page.locator('.review-candidates button').count(), 0);
  await page.getByRole('button', { name: lang === 'ja' ? '既定に戻す' : 'Reset to Default', exact: true }).click();
  await page.locator('.review-candidates button').waitFor();
  assert.equal(await branch.inputValue(), 'develop');
  await page.evaluate(() => window.__reviewDiscovery('error'));
  await page.getByRole('button', { name: lang === 'ja' ? 'さらに読み込む' : 'Load More', exact: true }).click();
  await page.getByRole('alert').getByText('Repository authentication failed', { exact: true }).waitFor();
  assert.equal(await page.locator('.review-candidates button').first().isEnabled(), true, 'pagination failure preserves existing choices');
  await page.evaluate(() => window.__reviewDiscovery('github'));
  await page.getByRole('button', { name: lang === 'ja' ? 'さらに読み込む' : 'Load More', exact: true }).click();
  assert.equal(await page.locator('.review-candidates button').count(), 2);
  await page.evaluate(() => window.__reviewDiscovery('error'));
  await page.getByRole('button', { name: lang === 'ja' ? '一覧を更新' : 'Refresh List', exact: true }).click();
  await page.getByRole('alert').getByText('Repository authentication failed', { exact: true }).waitFor();
  assert.equal(await page.locator('.review-candidates button').count(), 0, 'failed refresh cannot launch stale candidates');
  await page.evaluate(() => window.__reviewDiscovery('empty'));
  await page.getByRole('button', { name: lang === 'ja' ? '一覧を更新' : 'Refresh List', exact: true }).click();
  await page.getByText(lang === 'ja' ? 'マージ済みの PR / MR はありません' : 'There are no merged PRs / MRs', { exact: true }).waitFor();
  assert.equal(await page.getByRole('alert').count(), 0, 'empty list differs from authentication failure');
  await page.evaluate(() => window.__reviewDiscovery('github'));
  await page.getByRole('button', { name: lang === 'ja' ? '比較範囲から見る' : 'Review a Release Range', exact: true }).click();
  const rangePanel = page.locator('.review-range');
  await rangePanel.getByLabel(lang === 'ja' ? '前回の版' : 'Previous Version', { exact: true }).fill('v1');
  await rangePanel.getByLabel(lang === 'ja' ? '今回の版' : 'Current Version', { exact: true }).fill('release');
  await rangePanel.getByRole('button', { name: lang === 'ja' ? '範囲を読む' : 'Read Range', exact: true }).click();
  await rangePanel.getByText('Save notification preferences', { exact: true }).waitFor();
  await rangePanel.getByText(lang === 'ja' ? 'PR / MR なし' : 'No PR / MR', { exact: true }).waitFor();
  assert.equal(await rangePanel.locator('.review-range-changes li').count(), 2);
  await rangePanel.getByLabel(lang === 'ja' ? '今回の版' : 'Current Version', { exact: true }).fill('missing');
  await rangePanel.getByRole('button', { name: lang === 'ja' ? '範囲を読む' : 'Read Range', exact: true }).click();
  await rangePanel.getByRole('alert').getByText('Unexpected comparison range', { exact: true }).waitFor();
  assert.equal(await rangePanel.locator('.review-range-result').count(), 0, 'a failed range cannot show results from the previous range');
  await rangePanel.getByLabel(lang === 'ja' ? '読んだ範囲' : 'Ranges Read', { exact: true }).selectOption('range-fixture');
  await rangePanel.getByText('Save notification preferences', { exact: true }).waitFor();

  assert.equal(await page.evaluate(() => window.__checklistCounts().impactCalls), 0, 'reading a range never launches AI page discovery');
  await page.screenshot({ path: path.join(output, `review-range.${lang}.png`) });
  await page.setViewportSize({ width: 640, height: 900 });
  assert.equal(await rangePanel.evaluate(el => el.scrollWidth <= el.clientWidth), true, 'range comparison fits a narrow window');
  await page.screenshot({ path: path.join(output, `review-range-narrow.${lang}.png`) });
  await page.setViewportSize({ width: 1280, height: 900 });
  await rangePanel.getByRole('button', { name: lang === 'ja' ? 'PR / MR の一覧へ戻る' : 'Back to PRs / MRs', exact: true }).click();
  await page.getByRole('button', { name: lang === 'ja' ? '比較範囲から見る' : 'Review a Release Range', exact: true }).waitFor();
  // 左の「PR の確認」は一覧の入口だけ。選ぶと PR 用のタブができ、右の欄の「PR」に出る（#732）
  const sideWidth = (width) => page.addStyleTag({ content: `.tool-card{left:auto!important;right:10px;width:${width}px!important}` });
  const opened = async () => {
    await page.locator('main .bf-body').waitFor();
    await page.locator('.side-tabs [data-tab="review"][aria-selected="true"]').waitFor();
    assert.equal(await page.locator('.review-candidates').count(), 0, 'choosing a PR leaves the list and shows the browser');
  };
  await page.getByRole('button', { name: lang === 'ja' ? '手動で条件を指定' : 'Set Conditions Manually', exact: true }).click();
  await page.locator('.review-setup input[type="url"]').fill('https://github.com/example/app/pull/12');
  await page.screenshot({ path: path.join(output, `review-setup.${lang}.png`) });
  await page.getByRole('button', { name: words.start, exact: true }).click();
  await opened();
  await page.locator('.bside-review-mark').getByText('#12', { exact: true }).waitFor();
  await openTarget();
  await side.getByLabel(words.ready, { exact: true }).check();
  await side.getByRole('button', { name: words.capture, exact: true }).click();
  await side.locator('.review-after img').waitFor();
  await reviewTab(0).click();
  await side.getByLabel(words.actual, { exact: true }).fill('After reload the saved notification preference reverted');
  await side.getByLabel(words.judgement, { exact: true }).selectOption('different');
  await side.getByRole('button', { name: words.save, exact: true }).click();
  await side.locator('.review-inspector article').waitFor();
  const snapshot = await page.evaluate(() => window.__reviewSnapshot());
  assert.equal(snapshot.targets[0].results[0].state, 'different');
  assert.equal(snapshot.targets[0].expected, 'The saved preference remains after reload');
  assert.equal(snapshot.targets[1].results.length, 0);
  await reviewTab(1).click();
  await side.getByText(words.tests, { exact: true }).waitFor();
  await reviewTab(0).click();
  assert.equal(await side.locator('.review-run').evaluate((el) => el.scrollWidth <= el.clientWidth), true, 'images fit the right panel');
  await page.screenshot({ path: path.join(output, `review-comparison.${lang}.png`) });
  for (const width of [300, 420]) {
    const style = await sideWidth(width);
    await page.locator('aside.side').first().screenshot({ path: path.join(output, `review-inspector-${width}.${lang}.png`) });
    assert.equal(await side.locator('.review-run').evaluate((el) => el.scrollWidth <= el.clientWidth), true, `results fit ${width}px`);
    await style.evaluate((el) => el.remove());
  }
  await openTarget();
  await side.getByLabel(words.ready, { exact: true }).check();
  await side.getByRole('button', { name: words.capture, exact: true }).click();
  await side.locator('.review-after figcaption').filter({ hasText: '?capture=2' }).waitFor();
  await side.getByRole('button', { name: words.evidence, exact: true }).click();
  await side.locator('.review-after figcaption').filter({ hasText: '?capture=1' }).waitFor();
  assert.equal(await side.locator('.review-after figcaption').filter({ hasText: '?capture=2' }).count(), 0);
  await pickTarget('dashboard');
  await side.locator('.review-inspector').getByText('The saved notification preference is shown', { exact: true }).waitFor();
  // 対象を替えたら、開き直すまで撮影させない（前の対象の画面のまま撮らない）。「ブラウザ」で開き直せる
  const opensBefore = await page.evaluate(() => window.__reviewOpens);
  await openTarget();
  await page.waitForFunction((n) => window.__reviewOpens > n, opensBefore);
  await side.getByRole('button', { name: words.capture, exact: true }).waitFor();
  await pickTarget('settings');
  await reviewTab(2).click();
  await side.getByRole('button', { name: words.updates, exact: true }).click();
  await side.getByRole('button', { name: words.next, exact: true }).waitFor();
  await reviewTab(0).click();
  assert.equal(await side.getByRole('button', { name: words.save, exact: true }).isDisabled(), true);
  // 新しい版で確認: 同じタブの確認項目へ戻る（タブの印から確認を外す）
  await side.getByRole('button', { name: words.next, exact: true }).click();
  await side.locator('.review-checklist').waitFor();
  assert.equal(await page.evaluate(() => window.__reviewRun()), undefined);
  await page.locator('[data-nav="change"]').first().click(); await page.locator('[data-nav="review"]').click(); await page.locator('.review-pick-env input').check();
  await page.locator('.review-candidates button').first().waitFor();
  await page.setViewportSize({ width: 640, height: 900 });
  assert.equal(await page.locator('main .review-workspace').evaluate((el) => el.scrollWidth <= el.clientWidth), true);
  await page.screenshot({ path: path.join(output, `review-narrow.${lang}.png`) });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => window.__reviewDiscovery('gitlab'));
  await page.getByRole('button', { name: lang === 'ja' ? '一覧を更新' : 'Refresh List', exact: true }).click();
  await page.getByText('git.example.test / team/app', { exact: true }).waitFor();
  await page.getByLabel(lang === 'ja' ? 'PR / MR の状態' : 'PR / MR Status', { exact: true }).selectOption('merged');
  const opens = await page.evaluate(() => window.__checklistCounts().openCalls);
  await page.locator('.review-candidates button').first().click();
  await opened();
  await page.locator('.bside-review-mark').getByText('!12', { exact: true }).waitFor();
  await verifyChecklist(page, lang, output, side, sideWidth, opens);
  await side.getByRole('button', { name: lang === 'ja' ? '確認手順（CLI連携）' : 'Review Instructions (CLI)', exact: true }).click();
  await side.locator('.review-guide').waitFor();
  await side.getByText('Save a preference, then reload. The saved preference should remain.', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__reviewGuideCalls()), 0, 'opening the browser and reading the PR needs no AI');
  assert.equal(await page.evaluate(() => window.__reviewHighlightCalls()), 0);
  await side.locator('.review-add-check summary').click();
  const form = side.locator('.review-add-check form');
  await form.locator('[name=kind]').selectOption('preserve');
  await form.locator('[name=title]').fill('Existing preferences stay readable');
  await form.locator('[name=steps]').fill('Read an existing preference');
  await form.locator('[name=expected]').fill('The stored value is unchanged');
  await form.getByRole('button').click();
  await side.getByRole('heading', { name: /Existing preferences stay readable/ }).waitFor();
  assert.equal(await form.locator('[name=title]').inputValue(), '', 'a saved check clears the form');
  const prepare = side.getByRole('button', { name: lang === 'ja' ? 'AI で確認候補を整理' : 'Prepare Check Proposals with AI', exact: true });
  await prepare.click();
  await side.getByText(lang === 'ja' ? '確認候補を整理中' : 'Preparing Check Proposals', { exact: true }).waitFor();
  assert.equal(await page.locator('main .bf-body').isVisible(), true, 'the page stays in the browser while AI prepares');
  await page.evaluate(() => window.__reviewGuide('error'));
  await side.getByRole('alert').getByText('Proposal preparation unavailable').waitFor();
  assert.equal(await side.locator('.review-check').count(), 1, 'manual instructions survive preparation failure');
  await page.evaluate(() => window.__reviewGuide('ready'));
  await prepare.click();
  await side.getByRole('heading', { name: /Retain saved preferences/ }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.__reviewDestinations()), [], 'preparation never navigates');
  assert.equal(await side.locator('.review-check').count(), 2, 'unmapped checks remain visible');
  await renderHighlightedPage(false);
  for (const width of [300, 420]) {
    const style = await sideWidth(width);
    assert.equal(await side.locator('.review-guide').evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await page.screenshot({ path: path.join(output, `review-guide-${width}.${lang}.png`) });
    await style.evaluate(el => el.remove());
  }
  await page.setViewportSize({ width: 640, height: 900 });
  assert.equal(await side.locator('.review-guide').evaluate(el => el.scrollWidth <= el.clientWidth), true);
  await page.screenshot({ path: path.join(output, `review-guide-narrow.${lang}.png`) });
  await page.setViewportSize({ width: 1280, height: 900 });
  // 別のタブへ移って戻っても、確認手順の書きかけは残る
  await form.locator('[name=title]').fill('Keep this draft across tabs');
  const guideTab = await page.evaluate(() => window.__reviewTabs().find((tab) => tab.active).id);
  await page.evaluate(() => window.echo.browserTab('t1'));
  await page.locator('.side-tabs [data-tab="review"]').waitFor({ state: 'detached' });
  await page.evaluate((id) => window.echo.browserTab(id), guideTab);
  await side.getByRole('button', { name: lang === 'ja' ? '確認手順（CLI連携）' : 'Review Instructions (CLI)', exact: true }).click();
  assert.equal(await form.locator('[name=title]').inputValue(), 'Keep this draft across tabs');
  await form.locator('[name=title]').fill('Keep this draft across page highlighting');
  await side.getByRole('button', { name: lang === 'ja' ? '‹ 結果を記録する確認項目' : '‹ Checks and Results', exact: true }).click();
  await side.getByRole('button', { name: lang === 'ja' ? '確認手順（CLI連携）' : 'Review Instructions (CLI)', exact: true }).click();
  assert.equal(await form.locator('[name=title]').inputValue(), 'Keep this draft across page highlighting');
  await side.getByRole('button', { name: lang === 'ja' ? '‹ 結果を記録する確認項目' : '‹ Checks and Results', exact: true }).click();

  await side.getByRole('button', { name: lang === 'ja' ? '変更箇所を強調' : 'Highlight Changes', exact: true }).click();
  await side.getByText(lang === 'ja' ? '変更に関係する画面を探しています' : 'Finding the pages affected by this change', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.__reviewDestinations()), [], 'do not open an arbitrary page before discovering the affected pages');
  await page.evaluate(() => window.__reviewRoutes('error'));
  await side.getByRole('alert').getByText('Page discovery unavailable').waitFor();
  await page.evaluate(() => window.__reviewRoutes('ready'));
  await side.getByRole('button', { name: lang === 'ja' ? '再取得' : 'Retry', exact: true }).click();
  await side.locator('.review-impact-pages button').first().waitFor();
  assert.deepEqual(await page.evaluate(() => window.__reviewDestinations()), ['/settings'], 'the identified page is opened first');
  assert.equal(await side.locator('.review-impact-pages button').count(), 2);
  await side.getByText(lang === 'ja' ? '変更箇所を特定中' : 'Locating changed areas', { exact: true }).waitFor();
  const previousRun = await page.evaluate(() => window.__reviewSnapshot()?.id);
  assert.equal(await side.getByRole('button', { name: lang === 'ja' ? 'AI に動作確認を任せる' : 'Let AI Verify Behaviour', exact: true }).isEnabled(), true, 'analysis does not block the page or the explicit verification action');
  await page.evaluate(() => window.__reviewHighlights('error'));
  await side.getByRole('alert').getByText('Highlight service unavailable').waitFor();
  assert.equal(await side.locator('.review-impact-pages button').count(), 2, 'page destinations survive highlight errors');
  await page.evaluate(() => { window.__reviewHighlights('ready'); window.__reviewHighlightState({ located: [], changed: true, settled: true }); });
  await side.getByRole('heading').filter({ hasText: 'Saved preferences remain' }).waitFor();
  assert.equal(await side.getByRole('alert').count(), 0, 'opening a panel recovers even after initial analysis failure');
  assert.equal(await side.locator('.review-changes:not(.review-guide) .review-change-notes > details').getAttribute('open'), '', 'recorded navigation is visible without an extra click');
  const refresh = side.getByRole('button', { name: lang === 'ja' ? '今の画面で更新' : 'Refresh This Page', exact: true });
  await page.evaluate(() => window.__reviewHighlights('empty'));
  await refresh.click();
  await side.getByText(lang === 'ja' ? 'この画面では影響箇所を特定できませんでした' : 'No affected areas could be identified on this page', { exact: true }).waitFor();
  const calls = await page.evaluate(() => window.__reviewHighlightCalls());
  await page.evaluate(() => { window.__reviewHighlights('ready'); window.__reviewHighlightState({ located: [], changed: true, settled: false }); });
  await side.getByText(lang === 'ja' ? '画面の変化を待っています' : 'Waiting for the Page to Settle', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__reviewHighlightCalls()), calls, 'an unsettled empty result must not start another analysis');
  await page.evaluate(() => window.__reviewHighlightState({ located: [], changed: true, settled: true }));
  await side.getByRole('heading').filter({ hasText: 'Saved preferences remain' }).waitFor();
  // A late answer for a former state is retried, without displaying an error or an empty-result message.
  await page.evaluate(() => window.__reviewHighlights('stale'));
  await refresh.click();
  await side.getByText(lang === 'ja' ? '画面の変化を待っています' : 'Waiting for the Page to Settle', { exact: true }).waitFor();
  await side.getByRole('heading').filter({ hasText: 'Saved preferences remain' }).waitFor();
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => window.__reviewHighlightState({ located: [], changed: true, settled: true }));
    await side.getByRole('heading').filter({ hasText: 'Saved preferences remain' }).waitFor({ state: 'hidden' });
    await side.getByRole('heading').filter({ hasText: 'Saved preferences remain' }).waitFor();
  }
  const limitedCalls = await page.evaluate(() => window.__reviewHighlightCalls());
  await page.evaluate(() => window.__reviewHighlightState({ located: [], changed: true, settled: true }));
  await side.getByText(lang === 'ja' ? '自動更新を一時停止中' : 'Automatic Refresh Paused', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__reviewHighlightCalls()), limitedCalls, 'frequent changes stop after three automatic refreshes');
  await refresh.click();
  await side.getByRole('heading').filter({ hasText: 'Saved preferences remain' }).waitFor();
  assert.equal(await page.evaluate(() => window.__reviewSnapshot()?.id), previousRun, 'finding and opening affected pages never starts verification or tests');
  await side.locator('.review-impact-pages button').nth(1).click();
  await page.waitForFunction(() => window.__reviewDestinations().at(-1) === '/');
  await side.locator('.review-impact-pages button').first().click();
  await page.waitForFunction(() => window.__reviewDestinations().at(-1) === '/settings');
  await side.getByRole('heading').filter({ hasText: 'Saved preferences remain' }).waitFor();
  // 関係する行（テスト）: 確かな行が先・推定は後、判定の案は付けない、外したものは戻せる、未特定とテストが無い画面は人に聞く
  const relatedRows = side.locator('.review-related-row');
  await relatedRows.first().waitFor();
  assert.deepEqual(await relatedRows.locator('.review-related-number').allTextContents(), ['#16', '#14', '#17', '#32']);
  assert.equal(await relatedRows.nth(0).locator('.review-related-why').count(), 4, 'marks beyond four fold into +N');
  await relatedRows.nth(0).getByRole('button', { name: '+1', exact: true }).click();
  assert.equal(await relatedRows.nth(0).locator('.review-related-why').count(), 5);
  assert.equal(await side.locator('.review-related-verdict').count(), 0, 'rows carry no verdict proposals');
  await relatedRows.nth(3).getByRole('button', { name: lang === 'ja' ? '関係あり' : 'Related', exact: true }).click();
  await side.locator('.review-related-row.is-estimated').waitFor({ state: 'hidden' });
  await relatedRows.nth(2).getByRole('button', { name: lang === 'ja' ? '外す' : 'Remove', exact: true }).click();
  await side.locator('.review-related-dismissed').waitFor();
  assert.equal(await relatedRows.count(), 4, 'a removed row stays under the folded list');
  await side.locator('.review-related-dismissed summary').click();
  await side.locator('.review-related-dismissed').getByRole('button', { name: lang === 'ja' ? '元に戻す' : 'Undo', exact: true }).click();
  await side.locator('.review-related-dismissed').waitFor({ state: 'hidden' });
  const unmapped = side.locator('.review-related-unmapped');
  await unmapped.getByRole('combobox').selectOption('83');
  await unmapped.getByRole('button', { name: lang === 'ja' ? 'この行に結ぶ' : 'Link to This Row', exact: true }).click();
  await side.locator('.review-related-ask').filter({ hasText: 'src/jobs/digest.ts' }).waitFor({ state: 'hidden' });
  assert.deepEqual(await relatedRows.locator('.review-related-number').allTextContents(), ['#16', '#14', '#32', '#17', '#83']);
  assert.equal(await page.evaluate(() => window.__reviewSnapshot()?.id), previousRun, 'linking rows never starts verification');
  for (const width of [300, 420]) {
    const style = await sideWidth(width);
    await side.locator('.review-related').evaluate(el => el.scrollIntoView({ block: 'start' }));
    assert.equal(await side.locator('.review-related').evaluate(el => el.scrollWidth <= el.clientWidth), true, `related rows fit in ${width}px`);
    await page.screenshot({ path: path.join(output, `review-related-${width}.${lang}.png`) });
    await style.evaluate(el => el.remove());
  }
  // Represent the native browser with a real page and the production overlay script in renderer screenshots.
  async function renderHighlightedPage() {
    await page.locator('main .bf-body').evaluate(el => {
      el.querySelector('#review-fixture-page')?.remove();
      const frame = document.createElement('iframe'); frame.id = 'review-fixture-page';
      frame.style.cssText = 'border:0;width:100%;height:100%;background:white';
      frame.srcdoc = '<body style="font:14px system-ui;padding:32px;color:#202431;background:#fcfcfd"><small>Workspace / Preferences</small><h1>Notifications</h1><p>Choose how you hear about updates.</p><section style="margin-top:32px;padding:24px;background:white;border:1px solid #ddd;border-radius:12px"><h2>Email updates</h2><label><input type="checkbox" checked> Product notifications</label><p>Get updates about your projects.</p><button style="margin-top:16px;background:#202431;color:white;border:0;padding:12px 22px;border-radius:6px">Save settings</button></section></body>';
      el.append(frame);
    });
    const frame = await (await page.locator('#review-fixture-page').elementHandle()).contentFrame();
    await frame.locator('button').waitFor();
    await frame.evaluate(RECORDER_JS);
    const elements = await frame.evaluate(highlightSnapshotScript('screens'));
    await frame.evaluate(id => window.__echoChangePaint('screens', [id]), elements.elements.find(e => e.name === 'Save settings').id);
  }
  await renderHighlightedPage();
  for (const width of [300, 420]) {
    const style = await sideWidth(width);
    assert.equal(await side.locator('.review-changes:not(.review-guide)').evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await page.screenshot({ path: path.join(output, `review-highlights-${width}.${lang}.png`) });
    await style.evaluate(el => el.remove());
  }
  await page.setViewportSize({ width: 640, height: 900 });
  assert.equal(await side.locator('.review-changes:not(.review-guide)').evaluate(el => el.scrollWidth <= el.clientWidth), true);
  await page.screenshot({ path: path.join(output, `review-highlights-narrow.${lang}.png`) });
  await page.setViewportSize({ width: 1280, height: 900 });
  await side.getByRole('button', { name: lang === 'ja' ? '強調を隠す' : 'Hide Highlights', exact: true }).click();
  await side.getByRole('button', { name: lang === 'ja' ? '強調を表示' : 'Show Highlights', exact: true }).click();
  await side.getByRole('heading').filter({ hasText: 'Saved preferences remain' }).waitFor();
  await side.getByRole('button', { name: lang === 'ja' ? '異常値で確認' : 'Check Abnormal Inputs', exact: true }).click();
  const inputStart = side.getByRole('button', { name: lang === 'ja' ? '異常値の確認を開始' : 'Start Input Checks', exact: true });
  assert.equal(await inputStart.isDisabled(), true, 'input checks require an isolated test environment confirmation');
  for (const width of [300, 420]) {
    const style = await sideWidth(width);
    assert.equal(await side.locator('.review-input-start').evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await page.screenshot({ path: path.join(output, `review-input-start-${width}.${lang}.png`) });
    await style.evaluate(el => el.remove());
  }
  await side.locator('.review-input-start input[type="checkbox"]').check();
  await inputStart.click();
  await side.locator('.review-summary-line').getByText('AI completed its observations', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__reviewInputCheck.confirmed), true);
  assert.equal(await page.evaluate(() => window.__reviewSnapshot().automation.tests.length), 0);
  assert.equal(await page.evaluate(() => window.__reviewRun()), await page.evaluate(() => window.__reviewSnapshot().id), 'the result belongs to the PR tab');
  await reviewTab(0).click();
  await side.locator('.review-input-result').getByText('Contact', { exact: true }).waitFor();
  assert.equal(await side.getByRole('button', { name: lang === 'ja' ? 'AI に続きから確認させる' : 'Resume AI Review', exact: true }).isDisabled(), true);
  await side.locator('.review-input-result pre').getByText('"echo-invalid"', { exact: true }).waitFor();
  await side.locator('.review-target-detail > .review-input-evidence').getByText(lang === 'ja' ? '入力形式が不正です' : 'The input format is invalid', { exact: true }).waitFor();
  // The native view is represented by a real validation fixture in renderer-only screenshots.
  await page.locator('main .bf-body').evaluate(el => {
    el.querySelector('iframe')?.remove();
    const frame = document.createElement('iframe');
    frame.style.cssText = 'border:0;width:100%;height:100%;background:white';
    frame.srcdoc = '<body style="font:14px system-ui;padding:32px;color:#202431;background:#fcfcfd"><small>Workspace / Preferences</small><h1>Contact details</h1><section style="margin-top:32px;padding:24px;background:white;border:1px solid #ddd;border-radius:12px"><label style="display:grid;gap:10px;max-width:320px">Contact<input type="email" required value="echo-invalid" aria-invalid="true" style="font:inherit;padding:12px;border:1px solid #bb2638;border-radius:6px"></label><p style="color:#bb2638">Enter a valid email address.</p><button type="button" disabled style="margin-top:16px;padding:10px 20px">Save settings</button></section></body>';
    el.append(frame);
  });
  await page.frameLocator('main .bf-body iframe').getByLabel('Contact', { exact: true }).waitFor();
  for (const width of [300, 420]) {
    const style = await sideWidth(width);
    assert.equal(await side.locator('.review-input-result').evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await page.screenshot({ path: path.join(output, `review-input-result-${width}.${lang}.png`) });
    await style.evaluate(el => el.remove());
  }
  await side.locator('.review-input-result summary').getByText(lang === 'ja' ? '再試行の手順' : 'How to Retry', { exact: true }).click();
  await side.locator('.review-input-result').getByRole('button', { name: lang === 'ja' ? '新しい確認' : 'New Review', exact: true }).click();
  await side.locator('.review-checklist').waitFor();
  // AI が確認項目を作っている間もブラウザはそのまま。作れなかったら確認項目へ戻れる（#725）
  await page.evaluate(() => { window.__reviewAutoHold = new Promise((resolve) => { window.__reviewAutoRelease = resolve; }); });
  await side.locator('.review-checklist').getByRole('button', { name: lang === 'ja' ? 'AI に動作確認を任せる' : 'Let AI Verify Behaviour', exact: true }).click();
  await side.locator('.review-notice[role=status]').filter({ hasText: lang === 'ja' ? '差分・遷移図・探索の記録から確認項目を作成中' : 'Preparing checks from the diff, map and exploration history' }).waitFor();
  assert.equal(await page.locator('main .bf-body').isVisible(), true, 'planning keeps the browser');
  assert.equal(await page.locator('.review-candidates').count(), 0, 'planning never returns to the PR list');
  await page.screenshot({ path: path.join(output, `review-planning.${lang}.png`) });
  await page.evaluate(() => window.__reviewAutoRelease('AI limit reached'));
  await side.getByRole('alert').getByText('AI limit reached', { exact: false }).waitFor();
  assert.equal(await page.locator('main .bf-body').isVisible(), true, 'a planning failure stays beside the browser');
  await side.getByRole('button', { name: `‹ ${lang === 'ja' ? '結果を記録する確認項目' : 'Checks and Results'}`, exact: true }).click();
  await side.locator('.review-checklist').waitFor();
  await side.getByRole('button', { name: lang === 'ja' ? '変更箇所を強調' : 'Highlight Changes', exact: true }).click();
  await side.getByRole('heading').filter({ hasText: 'Saved preferences remain' }).waitFor();
  await side.getByRole('button', { name: lang === 'ja' ? 'AI に動作確認を任せる' : 'Let AI Verify Behaviour', exact: true }).click();
  await side.locator('.review-summary-line').getByText('AI completed its observations', { exact: true }).waitFor();
  assert.equal((await page.evaluate(() => window.__reviewSnapshot())).pr.url, 'https://git.example.test/team/app/-/merge_requests/12', 'selected MR starts automatic review without URL entry');
  const viewport = await page.locator('main .bf-body').boundingBox();
  assert.ok(viewport.width > 600, 'the browser keeps the stage while results are in the right panel');
  await page.screenshot({ path: path.join(output, `review-browser.${lang}.png`) });
  await reviewTab(1).click();
  await side.locator('.review-regression > div > p').getByText('Preference reset after reload', { exact: true }).waitFor();
  await side.locator('.review-regression summary').click();
  await side.locator('.review-regression details').getByText('Earlier navigation was interrupted', { exact: true }).waitFor();
  assert.equal(await side.locator('.review-regression details article').count(), 2, 'past attempts remain inspectable');
  await page.screenshot({ path: path.join(output, `review-test-history.${lang}.png`) });
  await reviewTab(0).click();
  assert.equal(await side.getByLabel(words.actual, { exact: true }).isVisible(), false, 'manual judgement is optional');
  await side.locator('.review-observed').getByText('The saved value reverted after reload', { exact: true }).waitFor();
  await page.screenshot({ path: path.join(output, `review-automatic.${lang}.png`) });
  await page.setViewportSize({ width: 640, height: 900 });
  assert.equal(await side.locator('.review-run').evaluate((el) => el.scrollWidth <= el.clientWidth), true);
  await page.screenshot({ path: path.join(output, `review-narrow-results.${lang}.png`) });
  await side.locator('.review-history-list').evaluate((el) => { el.open = true; });
  await side.getByRole('button', { name: words.evidence, exact: true }).click();
  await side.getByRole('button', { name: lang === 'ja' ? '最新の証拠に戻る' : 'Back to Latest Evidence', exact: true }).waitFor();
  await page.screenshot({ path: path.join(output, `review-narrow-browser.${lang}.png`) });
  // Progress may change while a person is reading evidence or drafting a judgement.
  await page.setViewportSize({ width: 1280, height: 900 });
  // ほかの確認が動いている間に押すと、エラーで断らず順番待ちになる。やめられ、順番が来たら押し直さずに始まる（#1559）
  const resume = side.getByRole('button', { name: lang === 'ja' ? 'AI に続きから確認させる' : 'Resume AI Review', exact: true });
  const leave = side.getByRole('button', { name: lang === 'ja' ? '順番待ちをやめる' : 'Leave Queue', exact: true });
  await page.evaluate(() => { window.__reviewQueue = true; });
  await resume.click();
  await side.locator('.review-summary-line').filter({ hasText: lang === 'ja' ? '順番待ち' : 'Queued' }).waitFor();
  assert.equal(await side.getByRole('alert').count(), 0, 'a busy AI queues the review instead of refusing it');
  await page.screenshot({ path: path.join(output, `review-queued.${lang}.png`) });
  await leave.click();
  await resume.waitFor();
  await page.evaluate(() => { window.__reviewQueue = true; });
  await resume.click();
  await leave.waitFor();
  await page.evaluate(() => window.__reviewTurn());
  await side.locator('.review-status-dot.running').waitFor();
  await pickTarget('settings');
  await reviewTab(0).click();
  await side.locator('.review-inspector details').filter({ has: page.getByLabel(words.actual, { exact: true }) }).locator('summary').click();
  await side.getByLabel(words.actual, { exact: true }).fill('Keep this draft while AI moves');
  await side.locator('.review-history-list').evaluate((el) => { el.open = true; });
  await side.getByRole('button', { name: words.evidence, exact: true }).click();
  await page.waitForTimeout(1200);
  assert.equal(await side.locator('.review-target-list [data-target="settings"]').getAttribute('aria-current'), 'true');
  assert.equal(await side.locator('.review-inspector textarea').inputValue(), 'Keep this draft while AI moves');
  // 別のタブへ移って戻っても、右の欄の「PR」は書きかけのまま
  await page.evaluate(() => window.echo.browserTab('t1'));
  await page.locator('.side-tabs [data-tab="review"]').waitFor({ state: 'detached' });
  const back = await page.evaluate(() => window.__reviewTabs().find((tab) => tab.review.label === '!12').id);
  await page.evaluate((id) => window.echo.browserTab(id), back);
  await page.locator('.side-tabs [data-tab="review"][aria-selected="true"]').waitFor();
  assert.equal(await side.locator('.review-inspector textarea').inputValue(), 'Keep this draft while AI moves');

  await page.evaluate(() => window.__reviewProgress('done'));
  await side.locator('.review-status-dot:not(.running)').waitFor();
  await page.locator('[data-nav="change"]').first().click(); await page.locator('[data-nav="review"]').click(); await page.locator('.review-pick-env input').check();
  await page.getByLabel(lang === 'ja' ? 'PR / MR の状態' : 'PR / MR Status', { exact: true }).selectOption('open');
  await page.locator('.review-candidates button').first().click();
  let environment = page.locator('.review-environment-setup');
  await environment.waitFor();
  await environment.locator('input[type="url"]').fill('http://localhost:3444');
  await page.screenshot({ path: path.join(output, `review-environment.${lang}.png`) });
  for (const width of [300, 420]) {
    const style = await page.addStyleTag({ content: `.review-environment-setup { max-width:${width}px }` });
    assert.equal(await environment.evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await environment.screenshot({ path: path.join(output, `review-environment-${width}.${lang}.png`) });
    await style.evaluate(el => el.remove());
  }
  const priorRun = await page.evaluate(() => window.__reviewSnapshot().id);
  await openHighlights(page, environment, lang, side);
  await side.locator('.review-changes .review-environment-status').getByText(/localhost:3444/).waitFor();
  await side.getByRole('heading').filter({ hasText: 'Saved preferences remain' }).waitFor();
  assert.equal((await page.evaluate(() => window.__reviewEnvironment())).kind, 'local');
  assert.equal(await side.getByRole('button', { name: lang === 'ja' ? '異常値で確認' : 'Check Abnormal Inputs', exact: true }).count(), 0, 'input checks cannot start in an unconfirmed alternate environment');
  assert.equal(await page.evaluate(() => window.__reviewSnapshot().id), priorRun, 'opening local changes must not start automatic verification');
  await page.evaluate(() => window.__reviewBrowserNavigate('https://identity.example.test/sign-in'));
  await side.locator('.review-changes').getByText(lang === 'ja' ? 'ログイン待ち' : 'Waiting for Login', { exact: true }).waitFor();
  assert.equal(await side.locator('.review-changes [role=alert]').count(), 0, 'authentication is a waiting state, not a stale-page error');
  await page.evaluate(() => window.__reviewBrowserNavigate('http://localhost:3444/settings'));
  await side.getByRole('heading').filter({ hasText: 'Saved preferences remain' }).waitFor();
  await renderHighlightedPage();
  await page.screenshot({ path: path.join(output, `review-environment-highlights.${lang}.png`) });
  // 実行先を変える: 右の欄で選び直すと、その実行先の PR 用のタブができる
  environment = side.locator('.review-environment-setup');
  await side.getByRole('button', { name: lang === 'ja' ? '実行先を変更' : 'Change Environment', exact: true }).click();
  assert.equal(await environment.locator('input[type="url"]').inputValue(), 'http://localhost:3444');
  await environment.locator('select').selectOption('server');
  await environment.locator('input[type="url"]').fill('https://preview.example.test');
  await openHighlights(page, environment, lang, side);
  await side.locator('.review-changes .review-environment-status').getByText(/preview.example.test/).waitFor();
  await side.getByRole('heading').filter({ hasText: 'Saved preferences remain' }).waitFor();
  assert.equal((await page.evaluate(() => window.__reviewEnvironment())).kind, 'server');
  assert.equal(await page.evaluate(() => window.__reviewSnapshot().id), priorRun, 'changing environments must not start automatic verification');
  assert.equal(await page.evaluate(() => window.__reviewTabs().filter((tab) => tab.review.environment).length), 2, 'each environment has its own PR tab');
  await side.getByRole('button', { name: lang === 'ja' ? '実行先を変更' : 'Change Environment', exact: true }).click();
  await environment.locator('select').selectOption('local');
  assert.equal(await environment.locator('input[type="url"]').inputValue(), 'http://localhost:3444', 'each environment keeps its URL when returning');
  await environment.locator('select').selectOption('server');
  assert.equal(await environment.locator('input[type="url"]').inputValue(), 'https://preview.example.test');
  const tabs = (await page.evaluate(() => window.__reviewTabs())).length;
  await openHighlights(page, environment, lang, side);
  assert.equal((await page.evaluate(() => window.__reviewTabs())).length, tabs, 'the same PR and environment reuses its tab');
  await side.getByRole('heading').filter({ hasText: 'Saved preferences remain' }).waitFor();
  for (const width of [300, 420]) {
    const style = await sideWidth(width);
    assert.equal(await side.locator('.review-changes:not(.review-guide)').evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await style.evaluate(el => el.remove());
  }
  // Automatic review remains an explicit opt-in and keeps the selected environment.
  await side.getByRole('button', { name: lang === 'ja' ? 'AI に動作確認を任せる' : 'Let AI Verify Behaviour', exact: true }).click();
  await side.locator('.review-summary-line').waitFor();
  const server = await page.evaluate(() => window.__reviewSnapshot());
  assert.equal(server.environment.kind, 'server');
  assert.equal(server.settings.after, 'https://preview.example.test');
  await reviewTab(2).click();
  await side.getByRole('button', { name: lang === 'ja' ? '同じ確認項目を別の実行先で使う' : 'Run These Checks in Another Environment', exact: true }).click();
  await environment.locator('select').selectOption('local');
  // この入口から始めた確認も、待っている間は順番待ちとやめるボタンを出す（#1559）
  await page.evaluate(() => { window.__reviewQueue = true; window.__reviewAutoHold = new Promise((resolve) => { window.__reviewAutoRelease = resolve; }); });
  await environment.getByRole('button', { name: lang === 'ja' ? '同じ確認項目で実行' : 'Run the Same Checks', exact: true }).click();
  const waitingNotice = side.locator('.review-notice[role=status]').filter({ hasText: lang === 'ja' ? '順番待ち' : 'Queued' });
  await waitingNotice.waitFor();
  assert.equal(await waitingNotice.getByRole('button').isEnabled(), true, 'a queued run can be cancelled from the environment form');
  await page.evaluate(() => { window.__reviewQueue = false; window.__reviewAutoRelease(); });
  await side.locator('.review-run .review-environment-status').getByText(/localhost:3444/).waitFor();
  const local = await page.evaluate(() => window.__reviewSnapshot());
  assert.equal(local.environment.kind, 'local');
  assert.equal(local.planId, server.id);
  assert.notEqual(server.id, local.id);
  await page.screenshot({ path: path.join(output, `review-environment-result.${lang}.png`) });
}

async function openHighlights(page, environment, lang, side) {
  await environment.getByRole('button', { name: lang === 'ja' ? '確認項目を開く' : 'Open Checks', exact: true }).click();
  await side.locator('.review-checklist').waitFor();
  await side.getByRole('button', { name: lang === 'ja' ? '変更箇所を強調' : 'Highlight Changes', exact: true }).click();
}

// PR を選んだら AI を待たずに確認項目を出す。本文の手順・手入力・AI の候補・結果・下書き・削除の取り消し・保存の失敗
async function verifyChecklist(page, lang, output, side, sideWidth, opens) {
  const w = (ja, en) => lang === 'ja' ? ja : en;
  const notes = side.locator('.review-checklist .review-change-notes');
  const button = (ja, en) => notes.getByRole('button', { name: w(ja, en), exact: true });
  await notes.getByText('Toggle email notifications, save and reload', { exact: true }).waitFor();
  let counts = await page.evaluate(() => window.__checklistCounts());
  assert.equal(counts.openCalls - opens, 1, 'the PR tab opens without waiting for AI');
  assert.equal(counts.impactCalls + counts.suggestCalls, 0, 'opening a PR never calls AI');
  await page.screenshot({ path: path.join(output, `review-checklist-start.${lang}.png`) });
  // 本文の手順を項目にして期待結果を書く
  await notes.locator('.review-check-steps > div').first().getByRole('button').click();
  await notes.getByLabel(w('期待する結果', 'Expected Result'), { exact: true }).fill('The saved preference remains after reload');
  await button('項目を保存', 'Save Check').click();
  await notes.locator('.review-check-item strong').filter({ hasText: 'Toggle email notifications' }).waitFor();
  // 保存に失敗しても下書きは残り、もう一度保存できる
  await button('項目を追加', 'Add Check').click();
  await notes.getByLabel(w('種類', 'Type'), { exact: true }).selectOption('keep');
  await notes.getByLabel(w('確認する操作', 'Steps to Check'), { exact: true }).fill('Open the dashboard');
  await page.evaluate(() => window.__checklistFail(true));
  await button('項目を保存', 'Save Check').click();
  await notes.getByRole('alert').getByText('Disk is full', { exact: true }).waitFor();
  assert.equal(await notes.getByLabel(w('確認する操作', 'Steps to Check'), { exact: true }).inputValue(), 'Open the dashboard');
  // 左の別画面へ行って戻っても、PR 用のタブの確認項目と書きかけが残り、ページは動かさない
  await openMap(page);
  await page.locator('[data-nav="browser"]').click();
  assert.equal(await notes.getByLabel(w('確認する操作', 'Steps to Check'), { exact: true }).inputValue(), 'Open the dashboard');
  counts = await page.evaluate(() => window.__checklistCounts());
  assert.equal(counts.openCalls - opens, 1, 'returning from another screen never moves the page being checked');
  await page.evaluate(() => window.__checklistFail(false));
  await button('項目を保存', 'Save Check').click();
  await notes.locator('.review-check-group').nth(1).getByText('Open the dashboard', { exact: true }).waitFor();
  // 編集中に削除しても、元に戻すと編集の途中から
  const dashboard = notes.locator('.review-check-group').nth(1);
  await dashboard.getByRole('button', { name: w('編集', 'Edit'), exact: true }).click();
  await dashboard.getByLabel(w('期待する結果', 'Expected Result'), { exact: true }).fill('Order is unchanged');
  await dashboard.getByRole('button', { name: w('削除', 'Delete'), exact: true }).click();
  await notes.getByText(w('削除した項目 1 件', '1 Deleted Items'), { exact: true }).waitFor();
  assert.equal(await notes.locator('.review-check-group').count(), 1);
  await button('元に戻す', 'Undo').click();
  assert.equal(await dashboard.getByLabel(w('期待する結果', 'Expected Result'), { exact: true }).inputValue(), 'Order is unchanged');
  await dashboard.getByRole('button', { name: w('項目を保存', 'Save Check'), exact: true }).click();
  await dashboard.getByText('Order is unchanged', { exact: true }).waitFor();
  // AI の候補は押したときだけ。結果とは別の枠で、画面のない確認も残る
  await button('AI で候補を整理', 'Organise Candidates with AI').click();
  await notes.locator('.review-check-candidate').nth(1).waitFor();
  assert.equal(await notes.locator('.review-candidate-badge').count(), 2);
  await notes.locator('.review-check-candidate').nth(1).getByText(w('画面不明 · 画面のない確認', 'Page Unknown · No UI'), { exact: true }).waitFor();
  await notes.locator('.review-check-candidate').first().getByRole('button', { name: w('確認項目にする', 'Add to Checks'), exact: true }).click();
  await notes.locator('.review-check-group').nth(1).getByText('Existing alerts still arrive', { exact: true }).waitFor();
  assert.equal(await notes.locator('.review-check-candidate').count(), 1);
  // 結果を記録する
  const first = notes.locator('.review-check-group').first().locator('.review-check-item').first();
  await first.getByLabel(w('確認の結果', 'Result'), { exact: true }).selectOption('different');
  await first.getByLabel(w('メモ', 'Note'), { exact: true }).fill('Reverted after reload');
  await first.getByRole('button', { name: w('結果を記録', 'Record Result'), exact: true }).click();
  await first.locator('.review-check-result.is-different').waitFor();
  counts = await page.evaluate(() => window.__checklistCounts());
  assert.equal(counts.suggestCalls, 1);
  assert.equal(counts.impactCalls, 0, 'highlights stay optional');
  assert.deepEqual(counts.saved.items.map((x) => x.kind), ['change', 'keep', 'keep']);
  assert.equal(counts.saved.results[0].state, 'different');
  await page.screenshot({ path: path.join(output, `review-checklist.${lang}.png`) });
  for (const width of [300, 420]) {
    const style = await sideWidth(width);
    assert.equal(await notes.evaluate(el => el.scrollWidth <= el.clientWidth), true, `checks fit ${width}px`);
    await page.locator('aside.side').first().screenshot({ path: path.join(output, `review-checklist-${width}.${lang}.png`) });
    await style.evaluate(el => el.remove());
  }
}
