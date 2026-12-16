import type { TimeRange } from './types';

/** Sorted copy with overlapping or touching ranges merged. */
export function mergeRanges(ranges: TimeRange[]): TimeRange[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: TimeRange[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end) {
      if (r.end > last.end) last.end = r.end;
    } else {
      out.push({ start: r.start, end: r.end });
    }
  }
  return out;
}

/** Clamp r into [min, max]; null if nothing (non-empty) remains. */
export function clampRange(r: TimeRange, min: number, max: number): TimeRange | null {
  const start = Math.max(r.start, min);
  const end = Math.min(r.end, max);
  return end > start ? { start, end } : null;
}

/** The parts of base not covered by any cut. */
export function subtractRanges(base: TimeRange, cut: TimeRange[]): TimeRange[] {
  const out: TimeRange[] = [];
  let cursor = base.start;
  for (const c of mergeRanges(cut.filter((c) => c.end > c.start))) {
    if (c.end <= cursor) continue;
    if (c.start >= base.end) break;
    if (c.start > cursor) out.push({ start: cursor, end: c.start });
    cursor = Math.max(cursor, c.end);
  }
  if (cursor < base.end) out.push({ start: cursor, end: base.end });
  return out;
}

export function totalDuration(ranges: TimeRange[]): number {
  return ranges.reduce((sum, r) => sum + (r.end - r.start), 0);
}
