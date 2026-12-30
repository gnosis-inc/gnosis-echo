import { t } from '../i18n.ts';
import { isDevice, type Device, type Project, type RunnerCommand, type RunnerEvent } from '@gnosis-echo/core';
import { CdpRelay, type RelayTab } from '../browser/cdp-relay.ts';
import type { RunTabLease, RunTabProvider } from './run-controller.ts';

/** ランナーが echo のタブを頼む・CDP を流す知らせ（--attach） */
export type TabBridgeEvent = Extract<RunnerEvent, { type: 'tab:open' | 'tab:close' | 'tab:use' | 'cdp:out' }>;
/** ランナーへ返す指示（tab:ready・tab:waiting・tab:failed・cdp:in・human:step） */
export type TabBridgeCommand = Extract<RunnerCommand, { type: 'tab:ready' | 'tab:waiting' | 'tab:failed' | 'cdp:in' | 'human:step' }>;

export const isTabBridgeEvent = (e: { type?: unknown }): e is TabBridgeEvent =>
  e.type === 'tab:open' || e.type === 'tab:close' || e.type === 'tab:use' || e.type === 'cdp:out';

/**
 * ランナーが頼んだ echo のタブを借りて、CDP をそのタブに中継する（ブラウザ = channel ごとに 1 枚）。
 * そのタブが開いた別窓も同じ channel で見せる。close で全部返す。
 * アプリの中の実行（run-controller）と、CLI の実行（アプリの口を通した中継）の両方で使う
 */
export function tabBridge(input: {
  echoTabs: RunTabProvider;
  project: Project;
  /** 実行の 1 件（AI の欄の行） */
  key: string;
  /** 頼んでよいアカウント（このテストが使うもの。共通のセッションは除く） */
  accounts: string[];
  write: (cmd: TabBridgeCommand) => void;
  /** そのタブを今操作している（AI の欄の行をそのタブに向ける） */
  onUse?: (use: { tabId: string; lease: string; account: string }) => void;
}) {
  type Open = { relay: CdpRelay; lease: RunTabLease | null; ended: boolean; account: string };
  const open = new Map<string, Open>();
  const { write } = input;
  const using = (channel: string) => {
    const o = open.get(channel);
    if (o?.lease && !o.ended) input.onUse?.({ tabId: o.lease.tabId, lease: o.lease.id, account: o.account });
  };
  const returning: Promise<void>[] = [];
  const release = (channel: string) => {
    const o = open.get(channel);
    if (!o || o.ended) return;
    o.ended = true;
    o.relay.close();
    if (o.lease) returning.push(Promise.resolve(o.lease.end()).catch(() => undefined));
  };
  const openTab = async (channel: string, account: string, device: Device) => {
    if (open.has(channel)) return;
    if (!isDevice(device) || !input.accounts.includes(account)) {
      write({ type: 'tab:failed', channel, error: t('このテストのアカウントではありません（{account}）', { account }) });
      return;
    }
    const early: RelayTab[] = [];
    const o: Open = {
      relay: new CdpRelay({ send: (data) => write({ type: 'cdp:in', channel, data }), closeTab: (tab) => o.lease?.closeTab(tab), onInput: (tab, on, kind) => o.lease?.aiInput?.(tab, on, kind), pointer: true }),
      lease: null,
      ended: false,
      account,
    };
    open.set(channel, o);
    try {
      const lease = await input.echoTabs({
        project: input.project,
        key: input.key,
        account,
        device,
        onWaiting: () => write({ type: 'tab:waiting', channel }),
        onPopup: (tab) => (o.lease ? o.relay.add(tab) : early.push(tab)),
        // 手の中身（値・秘密）は送らない。何をしたかの文だけ。文はページの文言を含むので、1 行・長さを切って渡す（記録・判定の AI に入る）
        onHumanStep: (step) => {
          if (!o.ended) write({ type: 'human:step', channel, step: { action: step.action.slice(0, 40), describe: step.describe.replace(/\s+/g, ' ').slice(0, 200) } });
        },
      });
      o.lease = lease;
      // 頼んだランナーがもう居ない・つなぐ前に返した
      if (o.ended) {
        returning.push(Promise.resolve(lease.end()).catch(() => undefined));
        return;
      }
      o.relay.add(lease.tab);
      for (const tab of early) o.relay.add(tab);
      using(channel);
      write({ type: 'tab:ready', channel, ...(lease.note ? { note: lease.note } : {}) });
    } catch (e) {
      release(channel);
      write({ type: 'tab:failed', channel, error: e instanceof Error ? e.message : String(e) });
    }
  };
  return {
    on: (event: TabBridgeEvent) => {
      if (event.type === 'tab:open') void openTab(event.channel, event.account, event.device);
      else if (event.type === 'tab:close') release(event.channel);
      else if (event.type === 'tab:use') using(event.channel);
      else if (event.channel) void open.get(event.channel)?.relay.receive(event.data);
    },
    close: async () => {
      for (const channel of open.keys()) release(channel);
      await Promise.all(returning);
    },
  };
}
