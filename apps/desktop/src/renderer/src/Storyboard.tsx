import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Lightbox } from './Lightbox';
import { t } from './lib/i18n';

/**
 * ストーリーボード = テスト詳細の本体。
 *
 * 設計の合意（ユーザーとのモックレビューで確定）:
 * - 1コマ = 1ステップの実画面。全コマ同サイズ（手順として等価）
 * - まとまりは「囲い」で表現: グレー=共有の前提 / 青=本編 / 琥珀=必ず実行ルート
 * - セマンティックズーム: ピンチ（ctrl+wheel）/ Alt+スクロール / ボタンで
 *   L2=全展開（手順書） / L1=共有を要約 / L0=全部要約（俯瞰）
 * - マーカー: カーソル矢印=そこを押す / 緑の枠=そこを確かめる（全確認は同格。ゴール概念は作らない）
 * - 説明の段落を書かない。囲い・チップ・マーカーだけで語る
 *
 * 障害時には人間がこの画面を手順書として同じ操作を再現できる、が品質基準。
 */

type SbStep = {
  step: { action: string; describe: string };
  sourceNode: string;
  sourceTitle: string;
};

type SbRecord = {
  index: number;
  status: 'passed' | 'failed' | 'skipped';
  screenshot?: string;
  /** download で受け取ったファイル（ケースのフォルダからの相対パス）。 */
  file?: string;
  error?: string;
  target?: { x: number; y: number; w: number; h: number };
  /** human = テストの途中で人が挟んだ手（index はその手の前に挟まったテストの手。describe を出す） */
  by?: 'human' | 'ai';
  describe?: string;
};

type Group = {
  key: string;
  kind: 'shared' | 'main' | 'fin';
  title: string;
  /** 通し番号の先頭（0始まり）。 */
  start: number;
  steps: SbStep[];
};

export type StoryboardProps = {
  detailId: string;
  steps: SbStep[];
  finallySteps: SbStep[];
  isTest: boolean;
  accountLabelText: string;
  accountSaved: boolean;
  /** 通しステップ index → 最新実行のスクショ dataURL。 */
  shots: Record<number, string>;
  /** 最新実行の記録（マーカー座標・成否）。未実行なら空。 */
  recs: SbRecord[];
  /** コマの ✎ で手を直す。無ければ ✎ を出さない（テストの節など、ここからは直せないもの） */
  onEditStep?: (sourceNode: string, idxInNode: number) => void;
  /** download で受け取ったファイルの中身を見る。無ければファイルの案内を出さない。 */
  onOpenFile?: (rel: string) => void;
  /** 指定するとコマクリックがこれになる（結果ビュー: 録画シーク）。無ければ拡大表示。 */
  onFrameClick?: (index: number) => void;
  /** 強調するコマ（結果ビューの再生位置連動）。 */
  activeIndex?: number | null;
  /** 先頭のカードの文（どのブラウザで、どこから始まるか）。省略時は「新しいブラウザで、左から順に再生」 */
  envText?: string;
  /**
   * 写しを撮った画面の大きさ（スマホ・タブレットの端末で走らせた結果）。コマの枠をこの縦横比にして、写しを切らずに出す。
   * 無ければ PC（16:10 の枠）
   */
  screen?: { width: number; height: number };
  /** 節ごとの撮影端末。指定時はコマ・俯瞰とも、その節の画面を使う */
  screenForSource?: (sourceNode: string) => { width: number; height: number } | undefined;
};

/** 縦長の端末のコマ（写し）の高さと、俯瞰のカードの写しの高さ。幅は端末の縦横比から */
const PORTRAIT_SHOT_H = 320;
const PORTRAIT_CARD_H = 240;

const CLICKY = new Set(['click', 'fill', 'press', 'select', 'upload', 'hover', 'drag', 'draw', 'scroll', 'download', 'awaitUserInput']);
const CHECKY = new Set(['expectNoOverlap', 'expectVisible', 'expectText', 'expectNumber', 'expectLooks', 'expectAi']);

export function Storyboard(props: StoryboardProps) {
  const { steps, finallySteps, detailId } = props;
  const stylesFor = (sourceNode: string) => {
    const screen = props.screenForSource ? props.screenForSource(sourceNode) : props.screen;
    const portrait = Boolean(screen && screen.height > screen.width);
    return {
      frameStyle: screen && portrait ? { flexBasis: Math.round((PORTRAIT_SHOT_H * screen.width) / screen.height), width: Math.round((PORTRAIT_SHOT_H * screen.width) / screen.height) } : undefined,
      cardStyle: screen && portrait ? { width: Math.round((PORTRAIT_CARD_H * screen.width) / screen.height) } : undefined,
      shotStyle: screen ? { aspectRatio: `${screen.width} / ${screen.height}` } : undefined,
    };
  };

  const groups = useMemo<Group[]>(() => {
    const out: Group[] = [];
    steps.forEach((fs, i) => {
      const last = out[out.length - 1];
      if (!last || last.key !== fs.sourceNode) {
        out.push({
          key: fs.sourceNode,
          kind: fs.sourceNode === detailId ? 'main' : 'shared',
          title: fs.sourceNode === detailId ? t('本編') : fs.sourceTitle,
          start: i,
          steps: [fs],
        });
      } else {
        last.steps.push(fs);
      }
    });
    // 本編ノードにステップが無くても囲いは出す（空の主役を見せて「ここに書く」と分かるように）
    if (!out.some((g) => g.kind === 'main')) {
      out.push({ key: detailId, kind: 'main', title: t('本編'), start: steps.length, steps: [] });
    }
    if (finallySteps.length > 0) {
      out.push({
        key: `${detailId}#finally`,
        kind: 'fin',
        title: t('必ず実行'),
        start: steps.length,
        steps: finallySteps,
      });
    }
    return out;
  }, [steps, finallySteps, detailId]);

  /** ズームレベル: 2=全展開 / 1=共有を要約 / 0=全部要約（俯瞰）。 */
  const [level, setLevel] = useState(2);
  /** 要約カードをクリックして個別に開いたグループ。レベル変更でリセット。 */
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const changeLevel = (next: number) => {
    setLevel(Math.max(0, Math.min(2, next)));
    setOpened(new Set());
  };
  const isCollapsed = (g: Group) =>
    !opened.has(g.key) && (g.kind === 'shared' ? level < 2 : level < 1);

  /** 拡大表示中のコマ（通し index）。 */
  const [zoomed, setZoomed] = useState<number | null>(null);

  const boardRef = useRef<HTMLDivElement>(null);
  const zoomAcc = useRef(0);
  useEffect(() => {
    const board = boardRef.current;
    if (!board) return;
    const onWheel = (e: WheelEvent) => {
      // ピンチ（ブラウザには ctrl+wheel で届く）と Alt/Option+スクロール = セマンティックズーム
      if (e.ctrlKey || e.altKey) {
        e.preventDefault();
        zoomAcc.current += -e.deltaY;
        if (zoomAcc.current > 60) {
          setLevel((l) => Math.min(2, l + 1));
          setOpened(new Set());
          zoomAcc.current = 0;
        } else if (zoomAcc.current < -60) {
          setLevel((l) => Math.max(0, l - 1));
          setOpened(new Set());
          zoomAcc.current = 0;
        }
        return;
      }
      // 修飾なしの縦ホイールは横スクロールへ（フィルムストリップの操作感）
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        board.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    };
    board.addEventListener('wheel', onWheel, { passive: false });
    return () => board.removeEventListener('wheel', onWheel);
  }, []);

  const recOf = (i: number) => props.recs.find((r) => r.index === i && r.by !== 'human');
  /** この手の前（走っている間）に人が挟んだ手 */
  const lastIndex = steps.length + finallySteps.length - 1;
  const humansAt = (i: number) => props.recs.filter((r) => r.by === 'human' && (r.index === i || (i === lastIndex && r.index > lastIndex)));

  const marker = (i: number, action: string) => {
    const rec = recOf(i);
    const t = rec?.target;
    if (!t) return null;
    // スクショはビューポートの写真。ビューポート外（スクロール先）の要素に
    // マーカーを描くと嘘の位置になるので描かない
    if (t.x < -2 || t.y < -2 || t.x > 100 || t.y > 100) return null;
    if (CHECKY.has(action)) {
      return (
        <span
          className="sb-mk check"
          style={{ left: `${t.x}%`, top: `${t.y}%`, width: `${t.w}%`, height: `${t.h}%` }}
        />
      );
    }
    if (CLICKY.has(action)) {
      return (
        <span className="sb-mk click" style={{ left: `${t.x + t.w / 2}%`, top: `${t.y + t.h / 2}%` }}>
          <svg width="22" height="22" viewBox="0 0 24 24">
            <path d="M5 3l14 8-6 1.5L16 19l-3 1.5-3-6.5L5 18z" fill="#fff" stroke="#1d2433" strokeWidth="1.6" />
          </svg>
          <i className="sb-ripple" />
        </span>
      );
    }
    return null;
  };

  const frame = (fs: SbStep, i: number, editable: boolean) => {
    const { frameStyle, shotStyle } = stylesFor(fs.sourceNode);
    const shot = props.shots[i];
    const rec = recOf(i);
    return (
      <figure
        key={i}
        className={`sb-fr ${rec?.status === 'failed' ? 'ng' : ''} ${rec?.status === 'skipped' ? 'skip' : ''} ${props.activeIndex === i ? 'sel' : ''}`}
        style={frameStyle}
      >
        <div
          className="sb-shot"
          style={shotStyle}
          onClick={() => (props.onFrameClick ? props.onFrameClick(i) : shot && setZoomed(i))}
        >
          {shot ? (
            <>
              <img src={shot} alt="" />
              {marker(i, fs.step.action)}
            </>
          ) : (
            <div className="sb-ph">
              <span>{CHECKY.has(fs.step.action) || fs.step.action === 'expectHidden' ? '✓' : '▶'}</span>
              {t('実行すると画面が入ります')}
            </div>
          )}
        </div>
        <figcaption>
          {humansAt(i).map((h, k) => (
            <span key={k} className="sb-human">
              {t('人: {describe}', { describe: h.describe ?? '' })}
            </span>
          ))}
          <b>{i + 1}</b>
          {rec?.status === 'failed' ? ' × ' : rec?.status === 'skipped' ? ' — ' : ' '}
          {fs.step.describe}
          {rec?.error && <span className="sb-err">{rec.error.split('\n')[0]}</span>}
          {rec?.file && props.onOpenFile && (
            <button
              className="link sb-file"
              title={t('受け取ったファイルの中身を見る')}
              onClick={() => props.onOpenFile?.(rec.file!)}
            >
              {rec.file.replace(/^downloads\//, '')}
            </button>
          )}
          {editable && props.onEditStep && (
            <button
              className="link sb-edit"
              title={t('このステップを編集')}
              onClick={() => {
                const first = steps.findIndex((x) => x.sourceNode === fs.sourceNode);
                props.onEditStep?.(fs.sourceNode, i - (first < 0 ? 0 : first));
              }}
            >
              ✎
            </button>
          )}
        </figcaption>
      </figure>
    );
  };

  const arrow = <span className="sb-arrow">→</span>;

  const groupEl = (g: Group) => {
    if (isCollapsed(g)) {
      const coverIdx = g.steps.length > 0 ? g.start + g.steps.length - 1 : -1;
      const cover = coverIdx >= 0 ? props.shots[coverIdx] : undefined;
      const { cardStyle, shotStyle } = stylesFor(g.steps.at(-1)?.sourceNode ?? g.key);
      return (
        <section key={g.key} className={`sb-group ${g.kind} collapsed`}>
          <button
            className="sb-card"
            style={cardStyle}
            title={t('クリックで手順に展開（ピンチ / ⌥スクロールでも）')}
            onClick={() => setOpened((p) => new Set(p).add(g.key))}
          >
            <span className="sb-card-shot" style={shotStyle}>
              {cover ? (
                <img src={cover} alt="" />
              ) : (
                <div className="sb-ph small">
                  <span>▶</span>
                </div>
              )}
            </span>
            <span className="sb-card-cap">
              <b>{g.title}</b>
              <span>
                {t('{n} コマ', { n: g.steps.length })}
                {g.kind === 'shared' ? t(' · 他のテストと共有') : g.kind === 'fin' ? t(' · 成否に問わず実行') : ''}
              </span>
            </span>
          </button>
        </section>
      );
    }
    const frames: ReactNode[] = [];
    g.steps.forEach((fs, k) => {
      if (k > 0) frames.push(<span key={`a${k}`} className="sb-arrow">→</span>);
      frames.push(frame(fs, g.start + k, g.kind !== 'fin'));
    });
    return (
      <section key={g.key} className={`sb-group ${g.kind}`}>
        <span className="sb-glabel">
          {g.kind === 'shared' ? t('共有の前提 — {title}', { title: g.title }) : g.kind === 'fin' ? t('必ず実行（成否に問わず）') : t('本編')}
        </span>
        <div className="sb-gframes">
          {g.steps.length > 0 ? (
            frames
          ) : (
            <div className="sb-ph empty">
              {t('まだステップがありません。「⏺ ここから記録」か「✨ AI で枝」で作れます')}
            </div>
          )}
        </div>
      </section>
    );
  };

  const allForZoom = [...steps, ...finallySteps];

  return (
    <div className="sb">
      <div className="sb-bar">
        <span className="sb-zoom">
          {t('俯瞰')}
          <button onClick={() => changeLevel(level - 1)} disabled={level === 0}>−</button>
          <button onClick={() => changeLevel(level + 1)} disabled={level === 2}>{t('＋')}</button>
          {t('手順')}
        </span>
      </div>
      <div className="sb-board" ref={boardRef}>
        <div className="sb-title-card">
          {props.accountLabelText && (
            <div className="sb-who">
              <div className="sb-av">{props.accountLabelText.slice(0, 1)}</div>
              <div>
                <b>{props.accountLabelText}</b>
                <span>{props.accountSaved ? t('保存済みログインから開始') : t('実行時にログインを依頼')}</span>
              </div>
            </div>
          )}
          <div className="sb-env">🌐 {props.envText ?? t('新しいブラウザで、左から順に再生')}</div>
        </div>
        {groups.map((g) => (
          <div key={g.key} className="sb-seq">
            {arrow}
            {groupEl(g)}
          </div>
        ))}
      </div>
      {zoomed !== null && allForZoom[zoomed] && props.shots[zoomed] && (
        <Lightbox
          src={props.shots[zoomed]!}
          caption={`${zoomed + 1} ${allForZoom[zoomed].step.describe}`}
          onClose={() => setZoomed(null)}
        />
      )}
    </div>
  );
}
