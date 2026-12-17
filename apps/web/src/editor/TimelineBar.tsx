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

/** Display names for the legend; unknown types fall back to their id, humanised. */
const OPERATION_NAMES: Record<string, string> = {
  'remove-silence': 'Silence',
  'remove-fillers': 'Fillers',
  'manual-cut': 'Manual cuts',
  'remove-retakes': 'Retakes',
  'remove-unnecessary': 'Unnecessary',
};
const nameOf = (type: string) => OPERATION_NAMES[type] ?? type.replace(/[-_]/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

export function TimelineBar({ duration, kept, removals, currentTime, onSeek }: TimelineBarProps) {
  const pct = (t: number) => `${(Math.min(Math.max(t, 0), duration) / duration) * 100}%`;
  const keptTotal = kept.reduce((sum, k) => sum + (k.end - k.start), 0);

  const seek = (e: React.MouseEvent<HTMLDivElement>) => {
    if (duration <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    onSeek(Math.min(Math.max((e.clientX - rect.left) / rect.width, 0), 1) * duration);
  };

  const removedTotal = Math.max(0, duration - keptTotal);
  const legend = [...new Set(removals.map((r) => r.operationType))];
  return (
    <div className="timeline">
      <div className="timeline-totals">
        <span className="stat">Original <b>{formatDuration(duration)}</b></span>
        <span aria-hidden="true">→</span>
        <span className="stat">Edited <b>{formatDuration(keptTotal)}</b></span>
        {removedTotal >= 0.5 && <span className="stat saved">Removed <b>−{formatDuration(removedTotal)}</b></span>}
        <span className="timeline-time">{formatDuration(currentTime)} / {formatDuration(duration)}</span>
      </div>
      <div className="timeline-bar" data-testid="timeline-bar" onClick={seek} title="Click to seek">
        {kept.map((k) => (
          <div key={`k${k.start}`} className="timeline-kept"
            style={{ left: pct(k.start), width: `${((k.end - k.start) / duration) * 100}%` }} />
        ))}
        {removals.map((r) => (
          <div key={`${r.operationId}:${r.id}`} className="timeline-removal"
            title={`${nameOf(r.operationType)}: ${r.label ?? r.reason}`}
            style={{
              left: pct(r.start), width: `${((r.end - r.start) / duration) * 100}%`,
              background: OPERATION_COLORS[r.operationType] ?? FALLBACK_COLOR,
            }} />
        ))}
        <div className="timeline-playhead" style={{ left: pct(currentTime) }} />
      </div>
      {legend.length > 0 && (
        <div className="timeline-legend">
          {legend.map((type) => (
            <span key={type}><i className="swatch" style={{ background: OPERATION_COLORS[type] ?? FALLBACK_COLOR }} />{nameOf(type)}</span>
          ))}
        </div>
      )}
    </div>
  );
}
