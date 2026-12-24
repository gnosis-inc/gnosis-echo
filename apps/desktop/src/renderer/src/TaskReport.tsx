import type { TaskObserved } from '@gnosis-echo/core';
import { STUCK_KIND_LABEL, TASK_REASON_LABEL, TASK_RESULT_LABEL, taskComparedLines, taskDuration } from './lib/task-view';
import { t } from './lib/i18n';

/** タスクの節の最後の実行のまとめ: 札・数字・詰まった所・感想・前の回との比べ（手は下の紙芝居に並ぶ） */
export function TaskReport({ task }: { task: TaskObserved }) {
  const stuck = STUCK_KIND_LABEL();
  const compared = taskComparedLines(task);
  return (
    <div className={`tp-task ${task.result}`}>
      <div className="tp-task-head">
        <span className={`tp-task-badge ${task.result}`}>{TASK_RESULT_LABEL()[task.result]}</span>
        {task.reason && <span className="tp-task-reason">{TASK_REASON_LABEL()[task.reason]}</span>}
        {task.compared?.slower && <span className="tp-task-slower">{t('前より詰まった')}</span>}
      </div>
      {task.note && <p className="tp-task-note">{task.note}</p>}
      <dl className="tp-task-nums">
        <div><dt>{t('手数')}</dt><dd>{task.actions}</dd></div>
        <div><dt>{t('画面を見た')}</dt><dd>{task.looks}</dd></div>
        <div><dt>{t('かかった時間')}</dt><dd>{taskDuration(task.ms)}</dd></div>
        <div><dt>{t('AI の呼び出し')}</dt><dd>{task.ai.calls}{task.ai.model ? ` · ${task.ai.model}` : ''}</dd></div>
      </dl>
      {task.path.length > 0 && <p className="tp-task-path">{task.path.join(' → ')}</p>}
      {task.stuck.length > 0 && (
        <ul className="tp-task-stuck">
          {task.stuck.map((s, i) => (
            <li key={i}>
              <b>{stuck[s.kind]}</b>
              {s.screen ? ` · ${s.screen}` : ''}
              {` — ${s.note}`}
              <span className="tp-task-hand">{t('{n} 手目', { n: s.hand + 1 })}</span>
            </li>
          ))}
        </ul>
      )}
      {task.impression && <blockquote className="tp-task-impression">{task.impression}</blockquote>}
      {task.verdict && <p className={`tp-task-verdict ${task.verdict.ok ? 'ok' : 'ng'}`}>{`${task.verdict.ok ? '✓' : '✗'} ${task.verdict.reason}`}</p>}
      {compared.length > 0 && <p className="tp-task-compared">{compared.join(' · ')}</p>}
      {task.compared && task.compared.runs.length === 0 && <p className="tp-task-compared">{t('比べる過去なし')}</p>}
    </div>
  );
}
