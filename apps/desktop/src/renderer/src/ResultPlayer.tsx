import { useEffect, useRef, useState, type RefObject } from 'react';
import { t } from './lib/i18n';

/** 帯に目盛りを打つ手（録画の中の位置は tStartMs − startMs） */
export type PlayerMark = { index: number; tStartMs: number; failed?: boolean };

/**
 * テスト結果の録画（#1192）。開いたら音なしで勝手に再生して繰り返す。普通のプレイヤーの操作の帯は出さず、
 * 録画を押すと止める / 続ける、下の細い帯は押した所へ送る。帯の目盛りは手の始まり（押すとその手へ）。
 * 再生の位置は onTime で知らせる（いま映っている手のコマに色を付ける）
 */
export function ResultPlayer(props: {
  src: string;
  videoRef: RefObject<HTMLVideoElement | null>;
  /** 録画が始まった時刻（テストの始まりからの ms）。手の時刻からこれを引くと録画の位置 */
  startMs: number;
  marks: PlayerMark[];
  activeIndex: number | null;
  onMark: (index: number) => void;
  /** 再生の位置（テストの始まりからの ms） */
  onTime: (ms: number) => void;
  /** 録画の枠の中で絵が占める大きさ（左上から）。echo のタブの録画は残りが灰色なので、ここだけを切り出して見せる */
  frame?: { width: number; height: number };
}) {
  const { videoRef, startMs, onTime } = props;
  const [pos, setPos] = useState(0);
  const [duration, setDuration] = useState(0);
  const [paused, setPaused] = useState(false);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const onTimeRef = useRef(onTime);
  onTimeRef.current = onTime;

  // 再生中は毎フレーム位置を読む（timeupdate は 4 回/秒ほどで帯がかくつく）
  useEffect(() => {
    let raf = 0;
    let last = -1;
    const tick = () => {
      const v = videoRef.current;
      if (v && v.currentTime !== last) {
        last = v.currentTime;
        setPos(v.currentTime);
        onTimeRef.current(v.currentTime * 1000 + startMs);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [videoRef, startMs, props.src]);

  // 録画の長さ。webm は長さが無い（Infinity）ことがあるので、そのときは最後の手の時刻で代える
  const lastMark = props.marks.reduce((m, k) => Math.max(m, k.tStartMs - startMs), 0) / 1000;
  const total = Number.isFinite(duration) && duration > 0 ? duration : Math.max(lastMark, pos, 1);
  const pct = (sec: number) => `${Math.min(100, Math.max(0, (sec / total) * 100))}%`;

  const toggle = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) void v.play().catch(() => undefined);
    else v.pause();
  };
  const seekAt = (clientX: number, bar: HTMLElement) => {
    const v = videoRef.current;
    if (!v) return;
    const r = bar.getBoundingClientRect();
    v.currentTime = (Math.min(Math.max(clientX - r.left, 0), r.width) / r.width) * total;
  };

  // 見せる範囲（frame が無ければ枠いっぱい）。video は範囲に対する枠の比で大きくして、はみ出た灰色を隠す
  const video = natural ?? { width: 16, height: 9 };
  const shown = props.frame && natural ? { width: Math.min(props.frame.width, video.width), height: Math.min(props.frame.height, video.height) } : video;

  return (
    <div className="rplayer">
      <div className="rp-screen" style={{ aspectRatio: `${shown.width} / ${shown.height}`, width: `min(100%, calc(62vh * ${shown.width} / ${shown.height}))` }}>
      <video
        ref={videoRef}
        src={props.src}
        autoPlay
        muted
        loop
        playsInline
        onClick={toggle}
        onPlay={() => setPaused(false)}
        onPause={() => setPaused(true)}
        onLoadedMetadata={(e) => {
          setDuration(e.currentTarget.duration);
          if (e.currentTarget.videoWidth > 0) setNatural({ width: e.currentTarget.videoWidth, height: e.currentTarget.videoHeight });
        }}
        onDurationChange={(e) => setDuration(e.currentTarget.duration)}
        style={{ width: `${(video.width / shown.width) * 100}%`, height: `${(video.height / shown.height) * 100}%` }}
      />
      </div>
      <div className="rp-bar">
        <button className="rp-toggle" onClick={toggle} title={paused ? t('再生する') : t('一時停止する')} aria-label={paused ? t('再生する') : t('一時停止する')}>
          {paused ? '▶' : '❚❚'}
        </button>
        <div
          className="rp-track"
          onPointerDown={(e) => {
            if ((e.target as HTMLElement).closest('.rp-mark')) return;
            seekAt(e.clientX, e.currentTarget);
          }}
        >
          <div className="rp-fill" style={{ width: pct(pos) }} />
          {props.marks.map((m) => (
            <button
              key={m.index}
              className={`rp-mark ${m.failed ? 'ng' : ''} ${props.activeIndex === m.index ? 'sel' : ''}`}
              style={{ left: pct((m.tStartMs - startMs) / 1000) }}
              onClick={() => props.onMark(m.index)}
              aria-label={String(m.index + 1)}
            />
          ))}
        </div>
        <span className="rp-time">
          {clock(pos)} / {clock(total)}
        </span>
      </div>
    </div>
  );
}

function clock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
