import { useEffect, useMemo, useState } from 'react';
import type { ScheduleView, TestSummary } from '../../main/index';
import { cronPreview } from '@gnosis-echo/core/cron';
import { DEFAULT_WHEN, HOUR_STEPS, WEEKDAYS, describeCron, describeOutcome, formatAt, fromCron, toCron, type When } from './lib/schedule-text.js';
import { t, tc } from './lib/i18n';
import { filterByTags, tagCandidates, tagFromInput } from './lib/test-tags';
import { TAG_MAX_LENGTH } from '@gnosis-echo/core/test-tags';

const KINDS: Array<{ kind: When['kind']; label: string }> = [
  { kind: 'daily', label: t('毎日') },
  { kind: 'weekdays', label: t('平日') },
  { kind: 'weekly', label: t('曜日を選ぶ') },
  { kind: 'hourly', label: t('数時間ごと') },
];

/** 対象の選び方: ぜんぶ / テストを選ぶ / タグ（どれか 1 つ） */
type By = ScheduleView['by'];

/** きっかけの種類（Notion「きっかけ（何が来たら、何をするか）」）。時刻 = 旧「定期実行」、手元のコミット = 旧「コミットで自動で始める」 */
type Kind = 'time' | 'commit';

/**
 * 設定の「きっかけ」。何が来たら何をするかを行で並べる（この PC・開いているテスト先の分）。
 * 手元のコミット → AI の確認（change:auto。テスト先ごとに 1 つ・足すと on、消すと off）と、
 * 時刻 → テスト（以下、旧「定期実行」）。アプリ内で決めた時刻に実行する。
 * 行ごとに 入/切・いつ・対象（どれで選んだか）・次回かエラー。タグで選ぶ行は、合うのに人がまだ確かめていないテストを「保留」として
 * 2 行目に出し、「入れる」で走らせる側に入れる。対象が使うのにログインを保存していないアカウントは「ログイン」を並べる
 * （定期実行は人に頼めず、そのテストを飛ばすため）。その下に最後の回に実際に起きたこと（来ていた時刻と走らせた時刻・結果。
 * 決まった説明文は置かない）。下の欄で足す・書き換える。いつは 毎日・平日・曜日・数時間ごと から選び、
 * 保存は cron（main の時計が読む）。cron は画面に出さない（手で書いた cron の行だけ、言い換えられないのでそのまま出す）
 */
export function SchedulePanel(p: {
  rowProps: (id: string, base: string) => Record<string, string>;
  onError: (message: string | null) => void;
  /** そのアカウントでログインする（設定を閉じてブラウザに切り替え、アプリの中のブラウザでログインしてもらう） */
  onLogin: (accountId: string) => void;
}) {
  const [list, setList] = useState<ScheduleView[]>([]);
  const [tests, setTests] = useState<TestSummary[]>([]);
  /** 書き換え中の行（null は新しく足す） */
  const [editing, setEditing] = useState<string | null>(null);
  const [when, setWhen] = useState<When>(DEFAULT_WHEN);
  const [by, setBy] = useState<By>('all');
  /** 「選ぶ」で選んだテスト */
  const [picked, setPicked] = useState<Set<string>>(new Set());
  /** 「タグ」のタグと、入力中の文字 */
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  /** 「タグ」で合うテストのうち、入れる（チェックを付けた）もの。外したものは保留のまま */
  const [accepted, setAccepted] = useState<Set<string>>(new Set());
  const [now, setNow] = useState(() => new Date());
  /** 手元のコミットのきっかけ（on なら行が 1 つ） */
  const [commit, setCommit] = useState(false);
  /** 足す欄で選んでいるきっかけ */
  const [kind, setKind] = useState<Kind>('time');

  useEffect(() => {
    void window.echo.schedules().then(setList);
    void window.echo.testsList().then(setTests);
    const readCommit = () => void window.echo.changeAuto().then((v) => setCommit(v.auto)).catch(() => undefined);
    readCommit();
    // CLI（changes auto on|off）で変えたときも行を出し直す
    const off = window.echo.onChangeChanged(readCommit);
    // 次回の表示を進める（待っている回が走ったかも拾う）
    const timer = setInterval(() => {
      setNow(new Date());
      void window.echo.schedules().then(setList);
      void window.echo.testsList().then(setTests);
    }, 30_000);
    return () => { clearInterval(timer); off(); };
  }, []);

  const cron = toCron(when);
  const preview = useMemo(() => (cron ? cronPreview(cron, now) : null), [cron, now]);
  const titleOf = useMemo(() => new Map(tests.map((x) => [x.id, x.title])), [tests]);
  /** テストに付いているタグ（候補に出す） */
  const allTags = useMemo(() => tagCandidates(tests), [tests]);
  /** 入力中のタグ全部を持つテスト */
  const matched = useMemo(() => (tags.length === 0 ? [] : filterByTags(tests, tags)), [tests, tags]);

  const act = async (f: () => Promise<ScheduleView[]>) => {
    try {
      setList(await f());
      p.onError(null);
      return true;
    } catch (e) {
      p.onError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));
      return false;
    }
  };

  const reset = () => {
    setEditing(null);
    setKind('time');
    setWhen(DEFAULT_WHEN);
    setBy('all');
    setPicked(new Set());
    setTags([]);
    setTagInput('');
    setAccepted(new Set());
  };

  const edit = async (s: ScheduleView) => {
    try { setTests(await window.echo.testsList()); } catch (e) { p.onError(String(e)); return; }
    setEditing(s.id);
    setKind('time');
    setWhen(fromCron(s.cron) ?? DEFAULT_WHEN);
    setBy(s.by);
    setPicked(new Set(s.tests ?? []));
    setTags(s.tags ?? []);
    setTagInput('');
    // 入れてあるものだけチェック。保留は外したまま（時刻だけ直しても保留が入らない）
    setAccepted(new Set(s.known ?? []));
  };

  /** タグを変えたら、新しく合うテストは入れる側に（画面に並ぶので見てから保存する）。書き換え中の行の保留は外したまま */
  const setTagsAndAccept = (next: string[]) => {
    setTagInput('');
    setTags(next);
    const held = new Set(editing ? (list.find((s) => s.id === editing)?.held ?? []).map((h) => h.id) : []);
    setAccepted(() => {
      const ids = filterByTags(tests, next).map((x) => x.id);
      return new Set(ids.filter((id) => !held.has(id)));
    });
  };

  /** 入力中の文字をタグにする（空白・カンマ区切りで複数も可） */
  const commitTagInput = () => {
    const words = tagInput.split(/[\s,]+/).filter(Boolean);
    const add = words.map(tagFromInput);
    if (add.some((x) => x === null)) {
      p.onError(t('タグは英数字と - _ だけ、{max} 文字まで', { max: TAG_MAX_LENGTH }));
      return;
    }
    p.onError(null);
    if (add.length) setTagsAndAccept([...new Set([...tags, ...(add as string[])])]);
    else setTagInput('');
  };

  const canSave = !!cron && (by === 'all' || (by === 'tests' && picked.size > 0) || (by === 'tags' && tags.length > 0 && matched.length > 0));

  /** 手元のコミットのきっかけを足す（on）・消す（off） */
  const saveCommit = async (on: boolean) => {
    try {
      setCommit((await window.echo.changeAuto(on)).auto);
      p.onError(null);
      if (on) reset();
    } catch (e) {
      p.onError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));
    }
  };

  const save = async () => {
    if (kind === 'commit') return saveCommit(true);
    if (!canSave) return;
    const shown = matched.map((x) => x.id);
    const ok = await act(() =>
      window.echo.saveSchedule({
        ...(editing ? { id: editing } : {}),
        cron,
        tests: by === 'tests' ? [...picked] : [],
        tags: by === 'tags' ? tags : [],
        // 画面に並べたテストのうちチェックを付けたものだけを「入れた」として送る（保存のときに数え直さない）
        ...(by === 'tags' ? { known: shown.filter((id) => accepted.has(id)) } : {}),
      }),
    );
    if (ok) reset();
  };

  const target = (s: ScheduleView) => {
    if (s.by === 'tags') return t('タグ {tags}', { tags: (s.tags ?? []).join(' ') });
    if (s.by === 'tests') return t('テスト {names}', { names: (s.tests ?? []).map((id) => titleOf.get(id) ?? id).join(t('、')) });
    return t('ぜんぶ');
  };

  return (
    <section>
      <h3 className="set-h">{t('きっかけ')}</h3>
      <ul {...p.rowProps('triggers.list', 'set-list')}>
        {commit && (
          <li className="set-row sched-row">
            {/* 手元のコミットは on の間だけ行がある（止める = 消す）。チェックは置かず、時刻の行と並びだけそろえる */}
            <input type="checkbox" className="sched-gap" tabIndex={-1} aria-hidden="true" checked readOnly />
            <span className="set-k sched-when">{t('手元のコミット')}</span>
            <span className="set-v sched-target">{t('AI の確認')}</span>
            <span className="sched-acts">
              <button className="link" onClick={() => void saveCommit(false)}>
                {t('消す')}
              </button>
            </span>
          </li>
        )}
        {list.map((s) => (
          <li key={s.id} className={`set-row sched-row ${editing === s.id ? 'on' : ''}`}>
            <input
              type="checkbox"
              title={s.enabled ? tc('schedule', '止める') : t('動かす')}
              checked={s.enabled}
              onChange={(e) => void act(() => window.echo.saveSchedule({ id: s.id, enabled: e.target.checked }))}
            />
            <span className="set-k sched-when">{describeCron(s.cron)}</span>
            <span className="set-v sched-target">
              {target(s)}
              {s.by !== 'all' && <span className="sched-count">{t('{n} 件', { n: s.count })}</span>}
            </span>
            {s.error ? (
              <span className="pill failed">{s.error}</span>
            ) : s.next ? (
              <span className="sched-next">{formatAt(s.next)}</span>
            ) : null}
            <span className="sched-acts">
              <button className="link" onClick={() => void edit(s)}>
                {t('変える')}
              </button>
              <button
                className="link"
                onClick={() =>
                  void act(async () => {
                    if (editing === s.id) reset();
                    return window.echo.removeSchedule(s.id);
                  })
                }
              >
                {t('消す')}
              </button>
            </span>
            {s.held.length > 0 && (
              <div className="sched-held">
                <span className="pill">{t('保留 {n} 件', { n: s.held.length })}</span>
                {s.held.map((h) => (
                  <span key={h.id} className="sched-held-item">
                    <span className="sched-held-title">{h.title}</span>
                    <button className="link" onClick={() => void act(() => window.echo.acceptScheduleTests(s.id, [h.id]))}>
                      {tc('schedule', '入れる')}
                    </button>
                  </span>
                ))}
              </div>
            )}
            {s.login.length > 0 && (
              <div className="sched-held">
                {s.login.map((a) => (
                  <span key={a.id} className="sched-held-item">
                    <span className="sched-held-title">{a.label}</span>
                    <button className="link" onClick={() => p.onLogin(a.id)}>
                      {tc('schedule', 'ログイン')}
                    </button>
                  </span>
                ))}
              </div>
            )}
            {s.last && <LastOutcome s={s} />}
          </li>
        ))}
        {list.length === 0 && !commit && <li className="empty">{t('きっかけはありません')}</li>}
      </ul>

      <h3 className="set-h">{editing ? t('変える') : t('足す')}</h3>
      <div {...p.rowProps('triggers.add', 'set-rows sched-form')}>
        {!editing && (
          <div className="set-row">
            <span className="set-k">{tc('form', 'きっかけ')}</span>
            <span className="sched-seg">
              <button className={kind === 'time' ? 'on' : ''} onClick={() => setKind('time')}>
                {t('時刻')}
              </button>
              <button className={kind === 'commit' ? 'on' : ''} disabled={commit} onClick={() => setKind('commit')}>
                {t('手元のコミット')}
              </button>
            </span>
          </div>
        )}
        {kind === 'commit' ? (
          <div className="set-row">
            <span className="set-k">{t('すること')}</span>
            <span className="set-v">{t('AI の確認')}</span>
          </div>
        ) : (
        <>
        <div className="set-row">
          <span className="set-k">{t('くり返し')}</span>
          <span className="sched-seg">
            {KINDS.map((k) => (
              <button
                key={k.kind}
                className={when.kind === k.kind ? 'on' : ''}
                onClick={() => setWhen(switchKind(when, k.kind))}
              >
                {k.label}
              </button>
            ))}
          </span>
        </div>
        {when.kind === 'weekly' && (
          <div className="set-row">
            <span className="set-k">{t('曜日')}</span>
            <span className="sched-seg">
              {[1, 2, 3, 4, 5, 6, 0].map((d) => (
                <button
                  key={d}
                  className={when.days.includes(d) ? 'on' : ''}
                  onClick={() =>
                    setWhen({ ...when, days: when.days.includes(d) ? when.days.filter((x) => x !== d) : [...when.days, d] })
                  }
                >
                  {WEEKDAYS[d]}
                </button>
              ))}
            </span>
          </div>
        )}
        <div className="set-row">
          <span className="set-k">{when.kind === 'hourly' ? t('間隔') : t('時刻')}</span>
          {when.kind === 'hourly' ? (
            <select value={when.every} onChange={(e) => setWhen({ kind: 'hourly', every: Number(e.target.value) })}>
              {HOUR_STEPS.map((n) => (
                <option key={n} value={n}>
                  {t('{n} 時間ごと', { n })}
                </option>
              ))}
            </select>
          ) : (
            <input
              className="set-input sched-time"
              type="time"
              value={when.time}
              onChange={(e) => e.target.value && setWhen({ ...when, time: e.target.value })}
            />
          )}
          {preview?.next && <span className="sched-next">{t('次回 {at}', { at: formatAt(preview.next.toISOString()) })}</span>}
        </div>
        <div className="set-row set-row-tall">
          <span className="set-k">{t('テスト')}</span>
          <span className="set-devices">
            <label className="set-check">
              <input type="radio" checked={by === 'all'} onChange={() => setBy('all')} />
              {t('ぜんぶ')}
            </label>
            <label className="set-check">
              <input type="radio" checked={by === 'tests'} onChange={() => setBy('tests')} />
              {t('選ぶ')}
            </label>
            <label className="set-check">
              <input type="radio" checked={by === 'tags'} onChange={() => setBy('tags')} />
              {t('タグ')}
            </label>
          </span>
        </div>
        {by === 'tests' && (
          <div className="set-devices sched-tests">
            {tests.map((test) => (
              <label key={test.id} className="set-check">
                <input
                  type="checkbox"
                  checked={picked.has(test.id)}
                  onChange={(e) => {
                    const next = new Set(picked);
                    if (e.target.checked) next.add(test.id);
                    else next.delete(test.id);
                    setPicked(next);
                  }}
                />
                {test.title}
              </label>
            ))}
            {tests.length === 0 && <span className="empty">{t('テストがありません')}</span>}
          </div>
        )}
        {by === 'tags' && (
          <>
            <div className="set-devices sched-tests sched-tags">
              {tags.map((tag) => (
                <span key={tag} className="pill sched-tag">
                  {tag}
                  <button className="link" title={t('外す')} onClick={() => setTagsAndAccept(tags.filter((x) => x !== tag))}>
                    ×
                  </button>
                </span>
              ))}
              <input
                className="set-input sched-tag-input"
                list="sched-tag-options"
                value={tagInput}
                placeholder={t('タグ')}
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ',') {
                    e.preventDefault();
                    commitTagInput();
                  } else if (e.key === 'Backspace' && !tagInput && tags.length) setTagsAndAccept(tags.slice(0, -1));
                }}
                onBlur={commitTagInput}
              />
              <datalist id="sched-tag-options">
                {allTags
                  .filter((x) => !tags.includes(x))
                  .map((x) => (
                    <option key={x} value={x} />
                  ))}
              </datalist>
            </div>
            {tags.length > 0 && (
              <div className="set-devices sched-tests">
                {matched.map((test) => (
                  <label key={test.id} className="set-check">
                    <input
                      type="checkbox"
                      checked={accepted.has(test.id)}
                      onChange={(e) => {
                        const next = new Set(accepted);
                        if (e.target.checked) next.add(test.id);
                        else next.delete(test.id);
                        setAccepted(next);
                      }}
                    />
                    {test.title}
                    {!accepted.has(test.id) && <span className="pill">{t('保留')}</span>}
                  </label>
                ))}
                {matched.length === 0 && <span className="empty">{t('タグ「{tags}」に合うテストがありません', { tags: tags.join(' ') })}</span>}
              </div>
            )}
          </>
        )}
        </>
        )}
        <div className="set-row">
          <button disabled={kind === 'commit' ? commit : !canSave} onClick={() => void save()}>
            {editing ? t('保存') : t('足す')}
          </button>
          {editing && (
            <button className="link" onClick={reset}>
              {t('やめる')}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

/** 2 段目: 最後の回に実際に起きたこと。狭い幅では折り返す */
function LastOutcome({ s }: { s: ScheduleView }) {
  const o = describeOutcome(s.last!, { running: s.running, waiting: s.waiting });
  return (
    <span className="sched-last" title={`${o.when} ${o.what}`}>
      <span className="sched-last-when">{o.when}</span>
      <b className={o.tone}>{o.what}</b>
    </span>
  );
}

/** くり返しを切り替える。時刻は持ち越す（数時間ごとから戻るときは 9:00） */
function switchKind(w: When, kind: When['kind']): When {
  const time = w.kind === 'hourly' ? '09:00' : w.time;
  if (kind === 'hourly') return { kind, every: w.kind === 'hourly' ? w.every : 1 };
  if (kind === 'weekly') return { kind, days: w.kind === 'weekly' ? w.days : [1], time };
  return { kind, time };
}
