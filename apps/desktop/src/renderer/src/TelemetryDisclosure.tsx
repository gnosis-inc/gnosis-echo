import { t } from './lib/i18n';

/** 利用状況の送信で、選ぶ前に見せる内容。同意の画面と設定で同じものを出す */
export function TelemetryDisclosure() {
  const sends = [t('使った日、使った機能と回数・始め方（起動・テスト先を開く・テストの実行・ブラウザ・会話・AI・CLI のコマンド）'), t('件数と所要時間のおおまかな段階、成否（途中で止めたかを含む）'), t('アプリの版、OS と CPU の種類'), t('この PC に割り当てたランダムな ID')];
  const neverSends = [t('テスト対象や開いたページの URL・画面・スクリーンショット'), t('アカウント・パスワード'), t('会話の文・添付、テストの内容、コマンドの引数、ファイルの場所')];
  // 会社名だけをリンクにするので、差し込みの前後で分ける（日英で語順が違う）
  const [before, after] = t('送信先は{company}が管理する Google Cloud です。').split('{company}');
  return (
    <>
      <div className="onb-telemetry">
        <div>
          <h2>{t('送るもの')}</h2>
          <ul className="onb-ul">
            {sends.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </div>
        <div>
          <h2>{t('送らないもの')}</h2>
          <ul className="onb-ul">
            {neverSends.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </div>
      </div>
      <p className="onb-note">
        {before}
        <button className="link" onClick={() => void window.echo.openLegal('company')}>
          {t('合同会社gnosis')}
        </button>
        {after} {t('IP アドレスは保存しません。')} {t('受け取ってから 13 か月以内に削除します。')}{' '}
        {t('あとから「設定 → プライバシー」で止められますが、それまでに送った分は個別には削除できません。')}{' '}
        <button className="link" onClick={() => void window.echo.openLegal('privacy')}>
          {t('プライバシーポリシー')}
        </button>
      </p>
    </>
  );
}

/** クラッシュの要約の送信で、選ぶ前に見せる内容。公開の Issue になるので利用状況とは別に聞く */
export function CrashDisclosure() {
  const sends = [t('異常終了の種類とエラーの名前'), t('echo の中で起きた場所（ファイルと行）'), t('アプリの版、OS と CPU の種類')];
  const neverSends = [t('エラーの文、テスト対象や開いたページ'), t('テスト対象のタブが落ちたこと'), t('この PC に割り当てたランダムな ID')];
  return (
    <>
      <div className="onb-telemetry">
        <div>
          <h2>{t('送るもの')}</h2>
          <ul className="onb-ul">
            {sends.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </div>
        <div>
          <h2>{t('送らないもの')}</h2>
          <ul className="onb-ul">
            {neverSends.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </div>
      </div>
      <p className="onb-note">
        {t('送った要約は gnosis-echo の GitHub に Issue として公開され、誰でも読めます。自動では消えません。')}{' '}
        {t('on にする前に記録したものは送りません。')}
      </p>
    </>
  );
}
