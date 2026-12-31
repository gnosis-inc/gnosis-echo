/**
 * gnosis-echo mcp — 標準入出力で話す MCP サーバー（Claude Code・Claude Desktop・Codex などに「echo の道具」として登録する）。
 *
 * 中身は CLI の browser / app / agent と同じ「動いているアプリへの口」（core の callApp）を呼ぶだけ。できることも守り
 * （保存したパスワード・認証アプリのコードを渡さない、通信・ストレージの秘密は伏せる）も CLI と同じ。
 * MCP の SDK は入れず、使う 4 つ（initialize・tools/list・tools/call・ping）だけを書く。1 行 = JSON-RPC 1 通。
 * 道具の説明は AI が読むものなので英語で書く（画面にも端末にも出ない）。
 */
import fs from 'node:fs';
import readline from 'node:readline';
import { CONTROL_ACCOUNT_ACTIONS, CONTROL_AI_ACTIONS, CONTROL_MEASURES, CONTROL_UPDATE_ACTIONS, callApp, findApp, listRunningApps, openLandedWrong, type AppControlInfo, type ControlAccountAction, type ControlAiAction, type ControlAiDraft, type ControlAsk, type ControlReply, type ControlSettingsPatch, type ControlUpdateAction, CONTROL_AUTHENTICATOR_ACTIONS, CONTROL_SYNC_ACTIONS, CONTROL_SYNC_SECRETS, CONTROL_VAULT_STEPS, type ControlAuthenticatorAction, type ControlSyncAction, type ControlVaultStep } from '@gnosis-echo/core';
import { STEP_REFERENCE } from './help';
import { JOB_ANSWERED, JOB_HOLD, slimJobs } from './jobs';
import { t } from './i18n';

export type McpContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
type Args = Record<string, unknown>;
type JsonSchema = Record<string, unknown>;

export type McpContext = {
  /** args.app（pid か名前）か起動時の --app で選ぶ。無ければ appPicker の決まりで選ぶ */
  pickApp: (want?: string) => Promise<AppControlInfo>;
  call: (info: AppControlInfo, ask: ControlAsk, timeoutMs: number) => Promise<ControlReply>;
  /** サーバーを起動したフォルダのテスト先（無ければ null）。agent_send はアプリが同じテスト先を開いているときだけ受けてもらう */
  near?: () => string | null;
};

export type McpTool = {
  name: string;
  /** 同じことができる CLI のコマンド（scripts/surface-parity.mjs が画面の機能ごとの MCP の有無を数えるのに使う） */
  cli: string;
  description: string;
  readOnly: boolean;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  run: (args: Args, ctx: McpContext) => Promise<McpContent[]>;
};

export const MCP_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const APP_ARG: JsonSchema = {
  type: 'string',
  description: 'Which running echo app to use: pid or name (gnosis-echo / gnosis-echo-dev). Omit to pick the app that has the project of the server\'s folder open, else one with any project open, else the newest one.',
};
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()) : []);
const text = (s: string): McpContent => ({ type: 'text', text: s });

/** 道具の失敗。content があれば中身（手ごとの結果・理由・鍵の選択肢）を残したまま失敗として返す */
class ToolError extends Error {
  constructor(message: string, readonly content?: McpContent[]) {
    super(message);
  }
}

/** アプリは受け付けたら ok を返すので、中身で失敗を見分ける（CLI の終了コード 1 と同じ決まり） */
function failedUnless(done: boolean, content: McpContent[]): McpContent[] {
  if (!done) throw new ToolError('', content);
  return content;
}

function need(args: Args, key: string): string {
  const v = str(args[key]);
  if (!v) throw new ToolError(t('{key} を渡してください', { key }));
  return v;
}

/** 頼んで、ok でなければ道具の失敗にする。答えは ok・op を落として JSON で返す */
async function ask(args: Args, ctx: McpContext, req: ControlAsk, timeoutMs = 60_000): Promise<Extract<ControlReply, { ok: true }>> {
  const r = await ctx.call(await ctx.pickApp(str(args.app)), req, timeoutMs);
  if (!r.ok) throw new ToolError(r.error);
  return r;
}

function body(r: Extract<ControlReply, { ok: true }>): McpContent[] {
  const { ok: _ok, op: _op, ...rest } = r as Record<string, unknown>;
  return [text(JSON.stringify(rest, null, 2))];
}

/** ページの読み（outline）は 1 行 1 要素の文字なので JSON にせずそのまま、ほかは JSON */
function withPage(r: Extract<ControlReply, { ok: true }>): McpContent[] {
  const { page, ...rest } = r as Record<string, unknown> & { page?: { url: string; title: string; outline: string } | null };
  const out = body(rest as Extract<ControlReply, { ok: true }>);
  if (page) out.push(text(`# ${page.title}\n${page.url}\n\n${page.outline}`));
  return out;
}

const simple = (name: string, cli: string, description: string, op: 'status' | 'read' | 'tabs' | 'storage' | 'app' | 'run-continue' | 'run-cancel' | 'ai-browsers' | 'recents' | 'diagnostics', readOnly: boolean): McpTool => ({
  name,
  cli,
  description,
  readOnly,
  run: async (args, ctx) => withPage(await ask(args, ctx, { op } as ControlAsk)),
});

export const MCP_TOOLS: McpTool[] = [
  {
    name: 'echo_apps',
    cli: 'browser apps',
    description: 'List the running echo apps (pid, name, open project). Use the pid or name as `app` in other tools when more than one is running.',
    readOnly: true,
    run: async (_args, ctx) => {
      const apps = listRunningApps();
      const rows = await Promise.all(
        apps.map(async (a) => {
          const r = await ctx.call(a, { op: 'status' }, 5_000).catch(() => null);
          return { pid: a.pid, app: a.app, startedAt: a.startedAt, project: r?.ok && r.op === 'status' ? r.projectName : null };
        }),
      );
      return [text(JSON.stringify({ apps: rows }, null, 2))];
    },
  },
  simple('browser_status', 'browser status', 'Which project is open in echo and which page the visible browser tab shows, plus whether a saved login or authenticator key is available for it.', 'status', true),
  simple('browser_read', 'browser read', 'Read the CLI tab (the one browser_open opened or browser_tab chose; otherwise the visible echo tab): clickable elements, inputs and visible text, one per line. Read before acting.', 'read', true),
  simple('browser_tabs', 'browser tabs', 'List the tabs in echo\'s left sidebar (id, session, title, URL; active = the visible one).', 'tabs', true),
  {
    name: 'browser_act',
    cli: 'browser act',
    description: 'Perform steps in the CLI tab (otherwise the visible echo tab), in order, like a person would. Each step is an object such as {"action":"click","describe":"Press Save","role":"button","name":"Save"} or {"action":"fill","describe":"Type the email","role":"textbox","name":"Email","value":"a@example.com"}. Call browser_steps_help for every action and field. Stops at the first failing step.',
    readOnly: false,
    properties: { steps: { type: 'array', items: { type: 'object' }, minItems: 1, description: 'Steps to run in order' } },
    required: ['steps'],
    run: async (args, ctx) => {
      const steps = Array.isArray(args.steps) ? args.steps : [];
      if (steps.length === 0) throw new ToolError(t('{key} を渡してください', { key: 'steps' }));
      const r = await ask(args, ctx, { op: 'act', steps }, 60_000 + steps.length * 30_000);
      return failedUnless(r.op !== 'act' || (!r.stopped && r.results.every((x) => x.ok)), withPage(r));
    },
  },
  {
    name: 'browser_steps_help',
    cli: 'schema',
    description: 'How to write steps for browser_act: every action, how to point at elements, and examples.',
    readOnly: true,
    run: async () => [text(STEP_REFERENCE)],
  },
  {
    name: 'browser_tab',
    cli: 'browser tab',
    description: 'Make the tab with this id (from browser_tabs) the CLI tab, without switching what the person sees. browser_read, browser_act and browser_shot then work on it.',
    readOnly: false,
    properties: { id: { type: 'string', description: 'Tab id such as t3' } },
    required: ['id'],
    run: async (args, ctx) => withPage(await ask(args, ctx, { op: 'tab', id: need(args, 'id') })),
  },
  {
    name: 'browser_open',
    cli: 'browser open',
    description: 'Open a URL in a new echo tab in the background (the person\'s view does not change) and make it the CLI tab. common = echo\'s shared session; in = the same browser (login state) as that tab; account = the browser of that test account. With none of them, opens in the CLI tab\'s session, or the visible tab\'s.',
    readOnly: false,
    properties: {
      url: { type: 'string' },
      common: { type: 'boolean' },
      in: { type: 'string', description: 'Tab id' },
      account: { type: 'string', description: 'Account id from the project' },
    },
    required: ['url'],
    run: async (args, ctx) => {
      const req = { op: 'open' as const, url: need(args, 'url'), common: args.common === true, ...(str(args.in) ? { in: str(args.in) } : {}), ...(str(args.account) ? { account: str(args.account) } : {}) };
      const r = await ask(args, ctx, req);
      if (r.op === 'tabs') {
        const wrong = openLandedWrong(req, r.tabs);
        if (wrong) throw new ToolError(wrong);
      }
      return withPage(r);
    },
  },
  {
    name: 'browser_close',
    cli: 'browser close',
    description: 'Close the tab with this id (from browser_tabs).',
    readOnly: false,
    properties: { id: { type: 'string' } },
    required: ['id'],
    run: async (args, ctx) => withPage(await ask(args, ctx, { op: 'close', id: need(args, 'id') })),
  },
  {
    name: 'browser_login',
    cli: 'browser login',
    description: 'Log in on the visible tab with the login saved in echo for that site (as a person pressing "Log in" would). The password stays inside echo and is never returned.',
    readOnly: false,
    run: async (args, ctx) => {
      const r = await ask(args, ctx, { op: 'login' }, 180_000);
      return failedUnless(r.op !== 'login' || r.result.kind === 'logged-in', withPage(r));
    },
  },
  {
    name: 'browser_totp',
    cli: 'browser totp',
    description: 'Type a code from the site\'s authenticator key into the code field of the visible tab. Neither the code nor the key is returned, and nothing is submitted. If the site has several keys, the result lists them; call again with key.',
    readOnly: false,
    properties: { key: { type: 'string', description: 'Key id when the site has several' } },
    run: async (args, ctx) => {
      const r = await ask(args, ctx, { op: 'totp', ...(str(args.key) ? { key: str(args.key) } : {}) });
      return failedUnless(r.op !== 'totp' || r.result.kind === 'typed', withPage(r));
    },
  },
  {
    name: 'browser_shot',
    cli: 'browser shot',
    description: 'Screenshot of the CLI tab (otherwise the visible echo tab), returned as an image.',
    readOnly: true,
    run: async (args, ctx) => {
      const r = await ask(args, ctx, { op: 'shot' });
      if (r.op !== 'shot') return body(r);
      const m = /^data:([^;]+);base64,(.*)$/s.exec(r.dataUrl);
      if (!m) throw new ToolError(t('echo のアプリの答えを読めませんでした'));
      return [{ type: 'image', mimeType: m[1]!, data: m[2]! }];
    },
  },
  {
    name: 'browser_console',
    cli: 'browser console',
    description: 'Console errors and warnings of the visible tab (since = ISO time to only get newer ones).',
    readOnly: true,
    properties: { since: { type: 'string' } },
    run: async (args, ctx) => body(await ask(args, ctx, { op: 'console', ...(str(args.since) ? { since: str(args.since) } : {}) })),
  },
  {
    name: 'browser_net',
    cli: 'browser net',
    description: 'Network requests seen by echo\'s browser (tab = only that tab). With id, the headers and body of that one request. Passwords and tokens are redacted.',
    readOnly: true,
    properties: { id: { type: 'string', description: 'Request id from the list' }, tab: { type: 'string', description: 'Tab id' } },
    run: async (args, ctx) => body(await ask(args, ctx, { op: 'net', ...(str(args.id) ? { id: str(args.id) } : {}), ...(str(args.tab) ? { tab: str(args.tab) } : {}) })),
  },
  {
    name: 'browser_measure',
    cli: 'browser audit',
    description: 'Measure the visible tab: audit = quick accessibility audit (unnamed inputs and buttons, images without alt, low contrast, skipped headings), memory = tab memory, timings = how long recent actions took, speed = current download speed.',
    readOnly: true,
    properties: { what: { type: 'string', enum: [...CONTROL_MEASURES] } },
    required: ['what'],
    run: async (args, ctx) => {
      const what = CONTROL_MEASURES.find((w) => w === str(args.what));
      if (!what) throw new ToolError(`what must be one of ${CONTROL_MEASURES.join(', ')}`);
      return body(await ask(args, ctx, { op: 'measure', what }));
    },
  },
  {
    name: 'browser_fill',
    cli: 'browser fill',
    description: 'Fill the input fields of the visible tab with test data. flavor: normal (realistic values), edge (boundary values), broken (invalid values). Only empty fields unless all is true. Returns how many fields were filled.',
    readOnly: false,
    properties: { flavor: { type: 'string', enum: ['normal', 'edge', 'broken'] }, all: { type: 'boolean' } },
    run: async (args, ctx) => {
      const flavor = (['normal', 'edge', 'broken'] as const).find((f) => f === str(args.flavor)) ?? 'normal';
      return body(await ask(args, ctx, { op: 'fill', flavor, onlyEmpty: args.all !== true }));
    },
  },
  {
    name: 'browser_mark',
    cli: 'browser mark',
    description: 'Put a divider with a title into the browser history, so a later report or test can start from here.',
    readOnly: false,
    properties: { title: { type: 'string' } },
    run: async (args, ctx) => body(await ask(args, ctx, { op: 'mark', ...(str(args.title) ? { title: str(args.title) } : {}) })),
  },
  simple('browser_storage', 'browser storage', 'Cookies, localStorage and sessionStorage of the visible tab. HttpOnly cookies and tokens are redacted.', 'storage', true),
  {
    name: 'app_settings',
    cli: 'app settings',
    description: 'Settings of echo on this PC (same as the settings screen): language, theme (light / dark), tab idle hours, run concurrency, test browser, trackers, shared-login sites (carry sites), notifications, your name and this PC\'s label, run storage quota. Pass set to change some of them; prune = true trims stored runs down to the quota. Returns the current settings.',
    readOnly: false,
    properties: {
      set: {
        type: 'object',
        properties: {
          language: { type: 'string', enum: ['system', 'ja', 'en'] },
          theme: { type: 'string', enum: ['system', 'light', 'dark'] },
          tabIdleHours: { type: 'number' },
          runConcurrency: { type: 'number' },
          testBrowser: { type: 'string', enum: ['account', 'fresh'], description: 'account = tests run in the account\'s browser; fresh = a new browser per test, signed in with the same saved login' },
          trackers: { type: 'string', enum: ['block', 'mark', 'send'] },
          carrySites: { type: 'array', items: { type: 'string' } },
          notifications: { type: 'object', properties: { waiting: { type: 'boolean' }, finished: { type: 'boolean' }, sound: { type: 'boolean' } } },
          identity: { type: 'object', properties: { name: { type: 'string' }, hostLabel: { type: 'string' } } },
          runsQuotaMB: { type: 'number' },
        },
      },
      prune: { type: 'boolean' },
    },
    run: async (args, ctx) => {
      const set = args.set && typeof args.set === 'object' ? (args.set as ControlSettingsPatch) : undefined;
      return body(await ask(args, ctx, { op: 'settings', ...(set ? { set } : {}), ...(args.prune === true ? { prune: true } : {}) }));
    },
  },
  {
    name: 'app_jobs',
    cli: 'app jobs',
    description: 'Jobs the echo app handed out (designing each test item, fixing a failed test), with their status and open consultations. action = stop / retry a job, or answer a consultation (answer = your reply; hold = true drops the item).',
    readOnly: false,
    properties: { action: { type: 'string', enum: ['list', 'stop', 'retry', 'answer'] }, job: { type: 'string' }, consultation: { type: 'string' }, answer: { type: 'string' }, hold: { type: 'boolean' } },
    run: async (args, ctx) => {
      const action = str(args.action) ?? 'list';
      const job = str(args.job);
      if (action !== 'list' && !job) throw new ToolError('Pass job (the id from app_jobs).');
      let req: ControlAsk = { op: 'jobs' };
      if (action === 'stop') req = { op: 'jobs', stop: job };
      else if (action === 'retry') req = { op: 'jobs', retry: job };
      else if (action === 'answer') {
        const consultation = str(args.consultation);
        const note = str(args.answer);
        if (!consultation || (!note && args.hold !== true)) throw new ToolError('Pass consultation and answer (or hold: true).');
        req = { op: 'jobs', answer: { jobId: job!, consultationId: consultation, choice: args.hold === true ? JOB_HOLD : JOB_ANSWERED, ...(note ? { note } : {}) } };
      }
      const r = await ask(args, ctx, req);
      return r.op === 'jobs' ? [text(JSON.stringify(slimJobs(r.jobs), null, 2))] : body(r);
    },
  },
  {
    name: 'agent_list',
    cli: 'agent list',
    description: 'Conversations in the echo app (id, title, phase, whether the AI is asking something). Continue one with agent_send and its id.',
    readOnly: true,
    run: async (args, ctx) => body(await ask(args, ctx, { op: 'chats' })),
  },
  {
    name: 'app_update',
    cli: 'app update',
    description: 'Updates of the echo app (same as the update menu). action: status (default) / check / download (starts fetching and returns; with mode auto or source the app installs and restarts by itself once done; with mode manual it only opens the download page) / install (restarts the app; only after download) / cancel. status is null in builds without an update feed.',
    readOnly: false,
    properties: { action: { type: 'string', enum: [...CONTROL_UPDATE_ACTIONS] } },
    run: async (args, ctx) => {
      const action = (CONTROL_UPDATE_ACTIONS as readonly string[]).includes(str(args.action) ?? '') ? (str(args.action) as ControlUpdateAction) : 'status';
      return body(await ask(args, ctx, { op: 'update', action }, 120_000));
    },
  },
  {
    name: 'app_account',
    cli: 'app account',
    description:
      'The echo account (same as the account panel): who is signed in, the accounts on this PC, workspaces and the billing status. action: status (default) / sign-in (opens the sign-in page in the default browser; a person finishes it; add = true adds another account) / sign-out [id] / switch id / workspace id (select it) / billing [id] (plan of that workspace).',
    readOnly: false,
    properties: { action: { type: 'string', enum: [...CONTROL_ACCOUNT_ACTIONS] }, id: { type: 'string' }, add: { type: 'boolean' } },
    run: async (args, ctx) => {
      const action = (CONTROL_ACCOUNT_ACTIONS as readonly string[]).includes(str(args.action) ?? '') ? (str(args.action) as ControlAccountAction) : 'status';
      const id = str(args.id);
      if ((action === 'switch' || action === 'workspace') && !id) throw new ToolError('Pass id (from app_account).');
      return body(await ask(args, ctx, { op: 'account', action, ...(id ? { id } : {}), ...(args.add === true ? { add: true } : {}) }));
    },
  },
  {
    name: 'app_sync',
    cli: 'app sync',
    description:
      'Sync of settings, bookmarks and shared secrets across your PCs (same as the sync settings). action: status (default) / on / off / now / secret (kind + on: which secrets to share) / vault (step: start | approve | deny | revoke with device id, confirm with ok after comparing the number shown on both PCs, reset, rebuild). revoke and rebuild ask a person in a dialog on the screen: the reply comes back at once with waiting (the dialog text) and the step runs only if they confirm. status is null when sync is unavailable.',
    readOnly: false,
    properties: {
      action: { type: 'string', enum: [...CONTROL_SYNC_ACTIONS] },
      kind: { type: 'string', enum: [...CONTROL_SYNC_SECRETS] },
      on: { type: 'boolean' },
      step: { type: 'string', enum: [...CONTROL_VAULT_STEPS] },
      device: { type: 'string' },
      ok: { type: 'boolean' },
    },
    run: async (args, ctx) => {
      const action = (CONTROL_SYNC_ACTIONS as readonly string[]).includes(str(args.action) ?? '') ? (str(args.action) as ControlSyncAction) : 'status';
      if (action === 'secret') return body(await ask(args, ctx, { op: 'sync', action, kind: str(args.kind), on: args.on === true }, 120_000));
      if (action === 'vault') {
        const step = str(args.step) as ControlVaultStep['type'] | undefined;
        if (!step || !(CONTROL_VAULT_STEPS as readonly string[]).includes(step)) throw new ToolError('Pass step.');
        const vault: ControlVaultStep = { type: step, ...(str(args.device) ? { id: str(args.device) } : {}), ...(typeof args.ok === 'boolean' ? { ok: args.ok } : {}) };
        return body(await ask(args, ctx, { op: 'sync', action, vault }, 120_000));
      }
      return body(await ask(args, ctx, { op: 'sync', action }, 120_000));
    },
  },
  {
    name: 'app_authenticators',
    cli: 'app authenticators',
    description:
      'Authenticator-app keys (TOTP) saved in echo (same as the "Auth" tab). Key and code values are never returned; type a code with browser_totp. action: list (default) / here (keys for the visible tab\'s site) / add (site + key: an otpauth:// URI or the base32 secret; user optional) / remove (id) / qr (register from a QR code on the visible tab). Replacing or removing a key asks a person in a dialog on the screen: the reply comes back at once with waiting (the dialog text) instead of the result; check again with action list after they answer.',
    readOnly: false,
    properties: {
      action: { type: 'string', enum: [...CONTROL_AUTHENTICATOR_ACTIONS] },
      site: { type: 'string' },
      key: { type: 'string' },
      user: { type: 'string' },
      id: { type: 'string' },
    },
    run: async (args, ctx) => {
      const action = (CONTROL_AUTHENTICATOR_ACTIONS as readonly string[]).includes(str(args.action) ?? '') ? (str(args.action) as ControlAuthenticatorAction) : 'list';
      if (action === 'add' && (!str(args.site) || !str(args.key))) throw new ToolError('Pass site and key.');
      if (action === 'remove' && !str(args.id)) throw new ToolError('Pass id (from app_authenticators).');
      const req: ControlAsk = { op: 'authenticators', action, ...(str(args.site) ? { site: str(args.site) } : {}), ...(str(args.key) ? { key: str(args.key) } : {}), ...(str(args.user) ? { user: str(args.user) } : {}), ...(str(args.id) ? { id: str(args.id) } : {}) };
      return body(await ask(args, ctx, req, action === 'qr' ? 120_000 : 60_000));
    },
  },
  {
    name: 'app_ai',
    cli: 'app ai',
    description:
      'AI connections of the echo app (same as Settings → AI Connections). Key values are never returned. action: list (default) / usage (calls and tokens per connection) / models (models of a connection, or of a Claude key before saving) / save (add, or edit when id is given; an empty apiKey keeps the current key) / test (try a saved connection or a draft) / default / up / down (move a connection in the order of use; the default is always first) / fallback (whether to switch to the next connection in order when one hits its usage limit; pass on to change it) / delete. The list is in the order of use. id is a connection id or its name. ChatGPT plan connections need the sign-in on the screen.',
    readOnly: false,
    properties: {
      action: { type: 'string', enum: [...CONTROL_AI_ACTIONS] },
      id: { type: 'string' },
      kind: { type: 'string', enum: ['anthropic', 'openai', 'azure', 'compatible', 'bedrock', 'vertex'] },
      label: { type: 'string' },
      model: { type: 'string' },
      endpoint: { type: 'string' },
      apiKey: { type: 'string' },
      on: { type: 'boolean' },
    },
    run: async (args, ctx) => {
      const action = (CONTROL_AI_ACTIONS as readonly string[]).includes(str(args.action) ?? '') ? (str(args.action) as ControlAiAction) : 'list';
      const id = str(args.id);
      if (['default', 'delete', 'up', 'down'].includes(action) && !id) throw new ToolError('Pass id (a connection id or name from app_ai).');
      const draft: ControlAiDraft = {};
      for (const k of ['kind', 'label', 'model', 'endpoint', 'apiKey'] as const) {
        const v = str(args[k]);
        if (v) draft[k] = v;
      }
      const on = typeof args.on === 'boolean' ? args.on : undefined;
      const r = await ask(args, ctx, { op: 'ai', action, ...(id ? { id } : {}), ...(Object.keys(draft).length ? { draft } : {}), ...(on !== undefined ? { on } : {}) });
      // モデルを読めなかったら道具の失敗にする（CLI の --json と同じく、成功に見せない）
      if (r.op === 'ai' && r.modelsError) throw new ToolError(r.modelsError);
      return body(r);
    },
  },
  {
    name: 'app_prompts',
    cli: 'app prompts',
    description:
      'System prompts of the echo app (same as Settings → Prompts): the built-in text and your personal / project overrides for a model. action: view (default; model = which model, default the default connection) / save (layer personal|project, id = prompt kind, onlyModel to apply to one model, mode append|replace, text) / delete (layer, id, onlyModel).',
    readOnly: false,
    properties: {
      action: { type: 'string', enum: ['view', 'save', 'delete'] },
      model: { type: 'string' },
      layer: { type: 'string', enum: ['personal', 'project'] },
      id: { type: 'string' },
      onlyModel: { type: 'string' },
      mode: { type: 'string', enum: ['append', 'replace'] },
      text: { type: 'string' },
    },
    run: async (args, ctx) => {
      const action = str(args.action) === 'save' || str(args.action) === 'delete' ? (str(args.action) as 'save' | 'delete') : 'view';
      if (action !== 'view' && !str(args.id)) throw new ToolError('Pass id (a prompt kind from app_prompts).');
      const override = { layer: str(args.layer) ?? 'personal', id: str(args.id), model: str(args.onlyModel) ?? null, mode: str(args.mode) ?? 'append', text: str(args.text) ?? '' };
      return body(await ask(args, ctx, { op: 'prompts', action, ...(str(args.model) ? { model: str(args.model) } : {}), ...(action === 'view' ? {} : { override }) }));
    },
  },
  simple('app_recents', 'app recents', 'Test targets opened recently in the echo app (name, URL, folder). Open one with app_open.', 'recents', true),
  simple('app_diagnostics', 'app diagnostics', 'Diagnostics of the echo app (version, OS, recent crash summaries). Contains no target URLs, screens, accounts or error message bodies.', 'diagnostics', true),
  {
    name: 'app_logins',
    cli: 'app logins',
    description:
      'Logins saved in the common session of the echo app (same as Settings → Saved logins), per site, and the mail-code links (site × user → inbox). Passwords, keys and codes are never returned. action: list (default) / forget (origin = the site; forgets its saved password and authenticator key) / unlink (id = a mail-code link).',
    readOnly: false,
    properties: { action: { type: 'string', enum: ['list', 'forget', 'unlink'] }, origin: { type: 'string' }, id: { type: 'string' } },
    run: async (args, ctx) => {
      const action = str(args.action) === 'forget' || str(args.action) === 'unlink' ? (str(args.action) as 'forget' | 'unlink') : 'list';
      if (action === 'forget' && !str(args.origin)) throw new ToolError('Pass origin (a site from app_logins).');
      if (action === 'unlink' && !str(args.id)) throw new ToolError('Pass id (a mail-code link from app_logins).');
      return body(await ask(args, ctx, { op: 'logins', action, ...(action === 'forget' ? { origin: str(args.origin) } : action === 'unlink' ? { id: str(args.id) } : {}) }));
    },
  },
  {
    name: 'app_config',
    cli: 'app config',
    description:
      'Settings of the open test target (project.yaml; same as the target settings screen). action: show (default) / set (patch = only the fields to change, merged onto the current values; changing baseUrl needs a person to have confirmed in the app that the URL may be tested) / electron (make it a target that tests the repository\'s Electron app). Returns the config and originConfirmed. Field names are the ones show returns.',
    readOnly: false,
    properties: { action: { type: 'string', enum: ['show', 'set', 'electron'] }, patch: { type: 'object' } },
    run: async (args, ctx) => {
      const action = str(args.action) === 'set' || str(args.action) === 'electron' ? (str(args.action) as 'set' | 'electron') : 'show';
      const patch = args.patch;
      if (action === 'set' && (!patch || typeof patch !== 'object' || Array.isArray(patch))) throw new ToolError('Pass patch (an object of the fields to change).');
      return body(await ask(args, ctx, { op: 'config', action, ...(action === 'set' ? { patch: patch as Record<string, unknown> } : {}) }));
    },
  },
  {
    name: 'app_targets',
    cli: 'app targets',
    description:
      'Test targets listed on the left of the echo app (name, folder, current, whether the AI is working there). action: list (default) / remove (dir = a folder or name from the list; only removes it from the list, closing it if open — files and chats stay, opening it again brings it back).',
    readOnly: false,
    properties: { action: { type: 'string', enum: ['list', 'remove'] }, dir: { type: 'string' } },
    run: async (args, ctx) => {
      if (str(args.action) === 'remove') {
        const dir = str(args.dir);
        if (!dir) throw new ToolError('Pass dir (a folder or name from app_targets).');
        return body(await ask(args, ctx, { op: 'targets', action: 'remove', dir }));
      }
      return body(await ask(args, ctx, { op: 'targets', action: 'list' }));
    },
  },
  simple('browser_ai', 'browser ai', 'Browsers the AI is driving in the background (the "AI" rows of the side bar): what each is doing and whether it waits for a person.', 'ai-browsers', true),
  simple('app_status', 'app status', 'Whether echo is running tests, waiting for a person, or exploring, with the latest runs.', 'app', true),
  {
    name: 'app_run',
    cli: 'app run',
    description: 'Run tests in the echo app (the person sees it). tests = test ids, tags = tests having all these tags, op = one operation of the transition map. With none, runs all tests. Returns the run id at once; follow it with app_status.',
    readOnly: false,
    properties: {
      tests: { type: 'array', items: { type: 'string' } },
      tags: { type: 'array', items: { type: 'string' } },
      op: { type: 'string' },
      project: { type: 'string', description: 'Project folder when it is not the one open in echo' },
    },
    run: async (args, ctx) => {
      const project = str(args.project) ? { project: str(args.project) } : {};
      const op = str(args.op), tags = strs(args.tags), tests = strs(args.tests);
      const req: ControlAsk = op
        ? { op: 'run', mode: 'one', ids: [op], ...project }
        : tags.length
          ? { op: 'run', mode: 'set', tags, ...project }
          : tests.length
            ? { op: 'run', mode: 'set', ids: tests, ...project }
            : { op: 'run', mode: 'all', ...project };
      return body(await ask(args, ctx, req));
    },
  },
  simple('app_continue', 'app continue', 'Continue a run that is waiting for a person to finish a manual step.', 'run-continue', false),
  {
    name: 'app_input',
    cli: 'app input',
    description: 'Give the value a waiting run asks for (for example a one-time code).',
    readOnly: false,
    properties: { value: { type: 'string' } },
    required: ['value'],
    run: async (args, ctx) => {
      if (typeof args.value !== 'string') throw new ToolError(t('{key} を渡してください', { key: 'value' }));
      return body(await ask(args, ctx, { op: 'run-input', value: args.value }));
    },
  },
  simple('app_cancel', 'app cancel', 'Stop the running test or exploration.', 'run-cancel', false),
  {
    name: 'agent_send',
    cli: 'agent send',
    description: 'Ask the AI in echo\'s chat to do a task (it can see and operate echo\'s browser, tests and transition map). Returns the task at once; poll agent_get. With taskId, answers a question the task asked. When the task checks something on screen, the result comes back in check (see agent_get). When this server was started inside a project, the app refuses unless it has that same project open.',
    readOnly: false,
    properties: { text: { type: 'string' }, taskId: { type: 'string' }, title: { type: 'string' } },
    required: ['text'],
    run: async (args, ctx) =>
      body(
        await ask(args, ctx, {
          op: 'task-send',
          text: need(args, 'text'),
          ...(str(args.taskId) ? { taskId: str(args.taskId) } : {}),
          ...(str(args.title) ? { title: str(args.title) } : {}),
          // CLI の agent send と同じく、違うテスト先を開いているアプリには断ってもらう（違う対象を確かめさせない）
          ...(ctx.near?.() ? { projectRoot: ctx.near()! } : {}),
        }),
      ),
  },
  {
    name: 'agent_get',
    cli: 'agent get',
    description: 'State and messages of a task sent with agent_send. state completed only means the AI replied; the outcome is in check: result (passed / failed / unverified = could not be checked, null while checking) and one entry per item. check is null when the task checked nothing on screen. Screenshots are kept in the run record: gnosis-echo show --run <check.runId> --project <check.projectRoot> --json gives their paths.',
    readOnly: true,
    properties: { taskId: { type: 'string' } },
    required: ['taskId'],
    run: async (args, ctx) => body(await ask(args, ctx, { op: 'task-get', taskId: need(args, 'taskId') })),
  },
  {
    name: 'agent_cancel',
    cli: 'agent cancel',
    description: 'Stop a task sent with agent_send.',
    readOnly: false,
    properties: { taskId: { type: 'string' } },
    required: ['taskId'],
    run: async (args, ctx) => body(await ask(args, ctx, { op: 'task-cancel', taskId: need(args, 'taskId') })),
  },
];

function listed(tool: McpTool): Record<string, unknown> {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: { type: 'object', properties: { ...(tool.properties ?? {}), app: APP_ARG }, ...(tool.required ? { required: tool.required } : {}) },
    annotations: { readOnlyHint: tool.readOnly },
  };
}

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

/** 1 通に答える（通知なら null）。stdin を読まずに試せるように分けてある */
export async function handleMcp(msg: Rpc, ctx: McpContext, version: string): Promise<Record<string, unknown> | null> {
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id ?? null, result });
  const error = (code: number, message: string) => ({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } });
  if (msg.id === undefined) return null;
  switch (msg.method) {
    case 'initialize': {
      const want = typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : '';
      return reply({
        protocolVersion: MCP_PROTOCOL_VERSIONS.includes(want) ? want : MCP_PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'gnosis-echo', version },
        instructions: 'Tools for the running gnosis-echo desktop app: read and operate the browser tab a person sees in echo, run tests, and hand tasks to echo\'s chat AI. Start with browser_status.',
      });
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: MCP_TOOLS.map(listed) });
    case 'tools/call': {
      const name = msg.params?.name;
      const tool = MCP_TOOLS.find((x) => x.name === name);
      if (!tool) return error(-32602, `Unknown tool: ${String(name)}`);
      const args = (msg.params?.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {}) as Args;
      try {
        return reply({ content: await tool.run(args, ctx), isError: false });
      } catch (e) {
        return reply({ content: e instanceof ToolError && e.content ? e.content : [text(e instanceof Error ? e.message : String(e))], isError: true });
      }
    }
    default:
      return error(-32601, `Method not found: ${String(msg.method)}`);
  }
}

/**
 * 指定（道具の app・起動時の --app）があればそれ。無くてアプリがいくつも動いていれば、CLI と同じく
 * サーバーを起動したフォルダ（near）のテスト先を開いているもの → テスト先を開いているもの → 新しく起動したもの
 */
export function appPicker(opts: { app?: string; near?: () => string | null; call?: McpContext['call'] }): McpContext['pickApp'] {
  const call = opts.call ?? callApp;
  return async (want) => {
    const apps = listRunningApps();
    if (apps.length === 0) throw new ToolError(t('echo のアプリが動いていません。アプリを開いてから頼んでください（CLI はアプリの中のブラウザを操作します）'));
    const pick = want ?? opts.app;
    if (pick) {
      const found = findApp(apps, pick);
      if (!found) throw new ToolError(t('--app {app} に合うアプリが動いていません（browser apps で pid と名前を確かめる）', { app: pick }));
      return found;
    }
    if (apps.length === 1) return apps[0]!;
    const near = opts.near?.() ?? null;
    const roots = await Promise.all(
      apps.map(async (a) => {
        const r = await call(a, { op: 'status' }, 5_000).catch(() => null);
        if (!(r?.ok && r.op === 'status' && r.projectRoot)) return null;
        try {
          return fs.realpathSync(r.projectRoot);
        } catch {
          return r.projectRoot;
        }
      }),
    );
    const i = near ? roots.indexOf(near) : -1;
    if (i >= 0) return apps[i]!;
    const open = roots.findIndex((x) => x !== null);
    return apps[open >= 0 ? open : 0]!;
  };
}

/** 標準入出力で話し続ける（stdin が閉じたら終わる）。stdout には JSON-RPC だけを書く */
export async function serveMcp(opts: { app?: string; version: string; near?: () => string | null }): Promise<void> {
  const ctx: McpContext = { pickApp: appPicker({ app: opts.app, near: opts.near }), call: callApp, near: opts.near };
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const pending = new Set<Promise<void>>();
  for await (const line of rl) {
    if (!line.trim()) continue;
    let msg: Rpc;
    try {
      msg = JSON.parse(line) as Rpc;
    } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`);
      continue;
    }
    // 長くかかる道具（act・login）の間も ping や別の呼び出しに答える
    const p = handleMcp(msg, ctx, opts.version).then((r) => {
      if (r) process.stdout.write(`${JSON.stringify(r)}\n`);
    });
    pending.add(p);
    void p.finally(() => pending.delete(p));
  }
  await Promise.all(pending);
}
