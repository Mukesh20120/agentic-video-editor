import type { AttributedRemoval, TimeRange } from '@ave/core';
import { formatDuration } from './format';

export interface TimelineBarProps {
  duration: number;
  kept: TimeRange[];
  removals: AttributedRemoval[];
  currentTime: number;
  onSeek: (sourceTime: number) => void;
}

export const OPERATION_COLORS: Record<string, string> = {
  'remove-silence': '#e5484d',
  'remove-fillers': '#f5a524',
  'manual-cut': '#8e4ec6',
  'normalize-loudness': '#3e9b4f',
  'remove-retakes': '#0091ff',
  'remove-unnecessary': '#d6409f',
  captions: '#12a594',
};
export const FALLBACK_COLOR = '#8b8d98';

export function TimelineBar({ duration, kept, removals, currentTime, onSeek }: TimelineBarProps) {
  const pct = (t: number) => `${(Math.min(Math.max(t, 0), duration) / duration) * 100}%`;
  const keptTotal = kept.reduce((sum, k) => sum + (k.end - k.start), 0);

  const seek = (e: React.MouseEvent<HTMLDivElement>) => {
    if (duration <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    onSeek(Math.min(Math.max((e.clientX - rect.left) / rect.width, 0), 1) * duration);
  };

  return (
    <div className="timeline">
      <div className="timeline-totals">{formatDuration(duration)} → {formatDuration(keptTotal)}</div>
      <div className="timeline-bar" data-testid="timeline-bar" onClick={seek}>
        {kept.map((k) => (
          <div key={`k${k.start}`} className="timeline-kept"
            style={{ left: pct(k.start), width: `${((k.end - k.start) / duration) * 100}%` }} />
        ))}
        {removals.map((r) => (
          <div key={`${r.operationId}:${r.id}`} className="timeline-removal"
            title={`${r.operationType}: ${r.label ?? r.reason}`}
            style={{
              left: pct(r.start), width: `${((r.end - r.start) / duration) * 100}%`,
              background: OPERATION_COLORS[r.operationType] ?? FALLBACK_COLOR,
            }} />
        ))}
        <div className="timeline-playhead" style={{ left: pct(currentTime) }} />
      </div>
    </div>
  );
}
