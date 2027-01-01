import { t } from './lib/i18n';
import type { CliWaitView } from '../../preload/index.ts';

/** CLI（gnosis-echo login・run の手での操作）が人を待っているお知らせ。操作は echo のタブでして、終わったらここで知らせる */
export function CliWaitNotice({ wait, onShowTab }: { wait: CliWaitView; onShowTab: (() => void) | null }) {
  return (
    <div className="bf-wait cli-wait" role="status" data-testid="cli-wait">
      <i className="sdot wait" />
      <span className="bf-wait-text">{wait.text}</span>
      <div className="cli-wait-acts">
        {onShowTab && (
          <button type="button" onClick={onShowTab}>
            {t('タブを開く')}
          </button>
        )}
        <button type="button" onClick={() => void window.echo.cliWaitAnswer(wait.id, 'done')}>
          {wait.kind === 'login' ? t('ログインできた') : t('続ける')}
        </button>
        <button type="button" onClick={() => void window.echo.cliWaitAnswer(wait.id, 'cancel')}>
          {t('やめる')}
        </button>
      </div>
    </div>
  );
}
