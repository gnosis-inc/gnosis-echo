import { useEffect, useState } from 'react';
import { t } from './lib/i18n.js';
import type { VpnListItem } from '../../preload/index.ts';

/**
 * 設定（アプリ）の「VPN」（#1141）: この PC に取り込んだ接続（WireGuard か、コマンドで開く中継）の一覧・取り込む・確かめる・外す。
 * 中身（鍵）はこの PC の echo に暗号化して置き、画面には鍵を含まない要約だけを出す。テスト先ごとにどれを通すかは
 * 「対象サービス」の「VPN 接続」（{@link NetSelectRow}）か、この画面の一覧の「このテスト先で使う」で選ぶ（#1502: 何ができるか分かるように、
 * 種類を選んで見本を出し、取り込んだ後の使い道を同じ画面に並べた）
 */

const message = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));
const NAME = /^[A-Za-z0-9._-]{1,64}$/;

/** 確かめた結果（今の確かめ。前に通ったことを今つながっていることにしない） */
type Check = { state: 'checking' } | { state: 'ok'; at: number } | { state: 'failed'; error: string };

/** 取り込む接続の種類。見本（プレースホルダー）を変えるだけで、中身の種類は取り込むときに中身から見分ける */
type Kind = 'wireguard' | 'command';
const KINDS: { kind: Kind; label: () => string }[] = [
  { kind: 'wireguard', label: () => 'WireGuard' },
  { kind: 'command', label: () => t('コマンドで開く中継') },
];
/** 貼り付け欄の見本。鍵・宛先は形だけ（本物ではない） */
const SAMPLE: Record<Kind, string> = {
  wireguard: '[Interface]\nPrivateKey = …\nAddress = 10.0.0.2/32\n\n[Peer]\nPublicKey = …\nEndpoint = vpn.example.com:51820\nAllowedIPs = 203.0.113.0/24',
  command: '{"kind":"command","command":["ssh","-N","-D","{port}","user@bastion.example.com"],"direct":[]}',
};

export function useNetList(): [VpnListItem[] | null, () => Promise<void>] {
  const [list, setList] = useState<VpnListItem[] | null>(null);
  const reload = async () => setList((await window.echo.vpnList()) ?? []);
  useEffect(() => {
    void reload();
  }, []);
  return [list, reload];
}

export function NetPanel({
  flash,
  initialName,
  target,
  onUse,
}: {
  flash: (id: string, base: string) => Record<string, string>;
  initialName?: string;
  /** 開いているテスト先と、そこに通している接続（project.yaml の net）。開いていなければ null */
  target: { name: string; net: string | undefined } | null;
  /** このテスト先に通す接続を変える（undefined で通常の接続） */
  onUse: (net: string | undefined) => void;
}) {
  const [list, reload] = useNetList();
  const [kind, setKind] = useState<Kind>('wireguard');
  const [name, setName] = useState(initialName ?? '');
  /** 貼った設定の中身（お客さんから文で届いたとき）。空ならファイルを選ぶ */
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  /** 終えた操作の結果（外した・取り込んだ）。次の操作で消える */
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [checks, setChecks] = useState<Record<string, Check>>({});

  const check = async (n: string) => {
    setChecks((c) => ({ ...c, [n]: { state: 'checking' } }));
    const r = await window.echo.vpnCheck(n).catch((e: unknown) => ({ ok: false as const, error: message(e) }));
    setChecks((c) => ({ ...c, [n]: r.ok ? { state: 'ok', at: Date.now() } : { state: 'failed', error: r.error } }));
  };

  const add = async (pasted?: string) => {
    const n = name.trim();
    setBusy(true);
    setError(null);
    try {
      setDone(null);
      const added = await window.echo.vpnAdd(n, pasted);
      if (!added) return;
      setName('');
      setText('');
      setDone(t('取り込みました: {name}', { name: n }));
      await reload();
      void check(n);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (n: string) => {
    setBusy(true);
    setError(null);
    try {
      setDone(null);
      await window.echo.vpnRemove(n);
      setChecks(({ [n]: _gone, ...rest }) => rest);
      await reload();
      setDone(t('外しました: {name}', { name: n }));
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  if (!list) return null;
  const valid = NAME.test(name.trim());
  return (
    <section>
      <h3 className="set-h">{t('VPN')}</h3>
      <p className="s-hint">{t('IP 制限のあるテスト先へ、echo の中だけで通す接続です。PC の VPN には触りません')}</p>
      <ul {...flash('vpn.list', 'set-list')}>
        {list.length === 0 && <li className="set-row vpn-none">{t('接続はまだありません')}</li>}
        {list.map((c) => {
          const r = checks[c.name];
          const using = target?.net === c.name;
          return (
            <li key={c.name} className="set-row vpn-row" data-vpn={c.name}>
              <span className="set-k mono">{c.name}</span>
              {!('error' in c) && <span className="vpn-kind">{c.kind === 'command' ? t('コマンド中継') : 'WireGuard'}</span>}
              {'error' in c ? (
                <span className="set-v vpn-error">{c.error}</span>
              ) : c.kind === 'command' ? (
                <span className="set-v mono">
                  {t('コマンド: {program}', { program: c.program })}
                  {c.direct.length > 0 && ` · ${t('直接: {list}', { list: c.direct.join(', ') })}`}
                </span>
              ) : (
                <span className="set-v mono">
                  {c.endpoints.join(', ')} → {c.allowedIPs.join(', ')}
                </span>
              )}
              <span className="sp" />
              <span className={`vpn-state${r?.state === 'failed' ? ' vpn-error' : ''}`}>
                {r?.state === 'checking'
                  ? t('確かめています…')
                  : r?.state === 'ok'
                    ? t('つながっています（{time}）', { time: new Date(r.at).toLocaleTimeString() })
                    : r?.state === 'failed'
                      ? t('つながりません: {error}', { error: r.error })
                      : ''}
              </span>
              {!('error' in c) && (
                <button className="link" disabled={busy || r?.state === 'checking'} onClick={() => void check(c.name)}>
                  {t('確かめる')}
                </button>
              )}
              {target &&
                (using ? (
                  <button className="link vpn-using" disabled={busy} title={t('通常の接続に戻す')} onClick={() => onUse(undefined)}>
                    {t('{target} で使用中', { target: target.name })}
                  </button>
                ) : (
                  !('error' in c) && (
                    <button className="link" disabled={busy} onClick={() => onUse(c.name)}>
                      {t('このテスト先で使う')}
                    </button>
                  )
                ))}
              <button className="link" disabled={busy} onClick={() => void remove(c.name)}>
                {t('外す')}
              </button>
            </li>
          );
        })}
      </ul>
      <h3 className="set-h">{t('接続を足す')}</h3>
      <div className="seg vpn-kinds" role="radiogroup" aria-label={t('接続の種類')}>
        {KINDS.map((k) => (
          <button key={k.kind} type="button" role="radio" aria-checked={kind === k.kind} className={kind === k.kind ? 'on' : ''} onClick={() => setKind(k.kind)}>
            {k.label()}
          </button>
        ))}
      </div>
      <form
        {...flash('vpn.add', 'acc-totp')}
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) void add();
        }}
      >
        <input className="set-input mono" type="text" value={name} placeholder={t('名前（例: customer-vpn）')} spellCheck={false} aria-label={t('接続の名前')} onChange={(e) => setName(e.target.value)} />
        <button type="submit" disabled={busy || !valid}>
          {t('設定ファイルを取り込む')}
        </button>
      </form>
      <div className="vpn-paste">
        <textarea className="set-input mono" value={text} rows={kind === 'wireguard' ? 8 : 3} placeholder={SAMPLE[kind]} spellCheck={false} aria-label={t('接続の設定の中身')} onChange={(e) => setText(e.target.value)} />
        <button disabled={busy || !valid || !text.trim()} onClick={() => void add(text)}>
          {t('貼った中身を取り込む')}
        </button>
      </div>
      {error && <div className="conn-result ng">{error}</div>}
      {!error && done && <div className="conn-result ok" role="status">{done}</div>}
    </section>
  );
}

/**
 * 対象サービスの「VPN 接続」: このテスト先にどの接続を通すか（project.yaml の net）。選ばなければ通常の接続。
 * 共有の設定にある名前がこの PC に無ければ、選んだまま「この PC に未登録」と出し、その名前で取り込む VPN の画面へ導く
 * （通常の接続に戻すと意図が変わるので、勝手に外さない）
 */
export function NetSelectRow({
  value,
  disabled,
  flash,
  onChange,
  onImport,
}: {
  value: string | undefined;
  disabled: boolean;
  flash: (id: string, base: string) => Record<string, string>;
  onChange: (net: string | undefined) => void;
  onImport: (name: string) => void;
}) {
  const [list] = useNetList();
  const names = (list ?? []).map((c) => c.name);
  const missing = Boolean(list && value && !names.includes(value));
  return (
    <div {...flash('service.net', 'set-row')}>
      <span className="set-k">{t('VPN 接続')}</span>
      <span className="set-v">
        <select className="set-input" value={value ?? ''} disabled={disabled || !list} aria-label={t('VPN 接続')} onChange={(e) => onChange(e.target.value || undefined)}>
          <option value="">{t('通常の接続')}</option>
          {names.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
          {missing && value && <option value={value}>{t('{name}（この PC に未登録）', { name: value })}</option>}
        </select>
        {missing && value && (
          <button className="link vpn-import" onClick={() => onImport(value)}>
            {t('取り込む')}
          </button>
        )}
      </span>
    </div>
  );
}
