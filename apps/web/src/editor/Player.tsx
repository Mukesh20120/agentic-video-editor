import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { groupLines, type CaptionTrack, type TimeRange } from '@ave/core';
import { activeCaptionLine, nextPlayableTime } from './skip';

export interface PlayerProps {
  src: string;
  kept: TimeRange[];
  captions?: CaptionTrack;
  onTime: (t: number) => void;
  seekRequest?: { t: number; nonce: number };
}

/** Ignore jumps smaller than this so a seek that lands a hair early cannot loop. */
const MIN_JUMP_SEC = 0.01;

type FrameVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

/** Plays the proxy on the source timeline, seeking over removed ranges. */
export function Player({ src, kept, captions, onTime, seekRequest }: PlayerProps) {
  const videoRef = useRef<FrameVideo>(null);
  const keptRef = useRef(kept);
  const onTimeRef = useRef(onTime);
  keptRef.current = kept;
  onTimeRef.current = onTime;
  const [time, setTime] = useState(0);

  const tick = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    const t = v.currentTime;
    const next = nextPlayableTime(t, keptRef.current);
    if (next === null) {
      const last = keptRef.current[keptRef.current.length - 1];
      if (!v.paused) v.pause();
      if (last && t > last.end + MIN_JUMP_SEC) v.currentTime = last.end;
      const shown = last ? Math.min(t, last.end) : t;
      setTime(shown);
      onTimeRef.current(shown);
      return;
    }
    if (next - t > MIN_JUMP_SEC) {
      v.currentTime = next;
      setTime(next);
      onTimeRef.current(next);
      return;
    }
    setTime(t);
    onTimeRef.current(t);
  }, []);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    let handle = 0;
    let raf = 0;
    const hasRvfc = typeof v.requestVideoFrameCallback === 'function';
    const rvfcLoop = () => {
      tick();
      handle = v.requestVideoFrameCallback!(rvfcLoop);
    };
    const rafLoop = () => {
      tick();
      if (!v.paused) raf = requestAnimationFrame(rafLoop);
    };
    const onPlay = () => { raf = requestAnimationFrame(rafLoop); };
    if (hasRvfc) {
      handle = v.requestVideoFrameCallback!(rvfcLoop);
    } else {
      v.addEventListener('play', onPlay);
    }
    v.addEventListener('timeupdate', tick);
    v.addEventListener('seeked', tick);
    return () => {
      if (hasRvfc) v.cancelVideoFrameCallback?.(handle);
      else v.removeEventListener('play', onPlay);
      cancelAnimationFrame(raf);
      v.removeEventListener('timeupdate', tick);
      v.removeEventListener('seeked', tick);
    };
  }, [tick, src]);

  // A new decision may put the playhead inside a removed range; snap it out.
  useEffect(() => { tick(); }, [kept, tick]);

  useEffect(() => {
    const v = videoRef.current;
    if (!seekRequest || !v) return;
    const target = nextPlayableTime(seekRequest.t, keptRef.current);
    v.currentTime = target ?? keptRef.current[keptRef.current.length - 1]?.end ?? 0;
  }, [seekRequest]);

  // Grouping a 30-minute track (~6k words) on every frame is wasted work: group once per track.
  const words = captions?.words;
  const maxWordsPerLine = captions?.style.maxWordsPerLine;
  const lines = useMemo(
    () => (words && maxWordsPerLine !== undefined ? groupLines(words, maxWordsPerLine) : []),
    [words, maxWordsPerLine],
  );
  const { line, activeId } = activeCaptionLine(time, lines);

  return (
    <div className="player">
      <video ref={videoRef} src={src} controls preload="metadata" />
      {captions && line.length > 0 && (
        <div className={`caption-overlay ${captions.style.position} ${captions.style.preset}`}>
          {line.map((w) => (
            <span key={w.wordId} className={w.wordId === activeId ? 'active' : undefined}>{w.text} </span>
          ))}
        </div>
      )}
    </div>
  );
}
