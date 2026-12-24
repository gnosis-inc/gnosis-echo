import { createRequire } from 'node:module';

/**
 * スマホのパスキーの Bluetooth の合図を拾う utilityProcess（hybrid-session.ts が 1 回ごとに起こして、済んだら止める）。
 * main で拾わないのは、配布版の Mac で bluetoothd がアプリ本体（jp.gnosis.echo）の状態を取れず、
 * 合図を 1 件も渡さないため（`Error getting Application State` → 0 advertisements delivered）。
 * ヘルパー（jp.gnosis.echo.helper）からならデーモン扱いで渡ってくる。
 *
 * 引数: [noble を読む起点のファイル, 拾う service data の UUID...]
 * 親へ: { state } / { error } / { uuid, data }（data は base64）
 */
type Noble = {
  state: string;
  on(event: 'stateChange', cb: (state: string) => void): void;
  on(event: 'discover', cb: (p: { advertisement?: { serviceData?: Array<{ uuid: string; data: Buffer }> } }) => void): void;
  startScanningAsync(uuids: string[], allowDuplicates: boolean): Promise<void>;
};

const [from, ...uuids] = process.argv.slice(2);
const post = (msg: unknown) => process.parentPort.postMessage(msg);

try {
  const noble = createRequire(from)('@stoprocent/noble') as Noble;
  let scanning = false;
  const onState = (state: string) => {
    post({ state });
    if (state !== 'poweredOn' || scanning) return;
    scanning = true;
    noble.startScanningAsync([], true).catch((e: unknown) => post({ error: e instanceof Error ? e.message : String(e) }));
  };
  noble.on('stateChange', onState);
  noble.on('discover', (p) => {
    for (const sd of p.advertisement?.serviceData ?? []) {
      const uuid = sd.uuid.toLowerCase();
      if (uuids.includes(uuid)) post({ uuid, data: Buffer.from(sd.data).toString('base64') });
    }
  });
  if (noble.state !== 'unknown') onState(noble.state);
} catch (e) {
  post({ error: e instanceof Error ? e.message : String(e) });
}
