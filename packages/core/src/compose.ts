import { clampRange, mergeRanges, subtractRanges, totalDuration } from './ranges';
import { DEFAULT_PACING } from './types';
import type { AudioEffect, CaptionTrack, PacingConfig, Project, Removal, Seconds, TimeRange } from './types';

export interface AttributedRemoval extends Removal {
  operationId: string;
  operationType: string;
}

export interface EditDecision {
  /** Source timeline, sorted, non-overlapping. */
  keptSegments: TimeRange[];
  outputDurationSec: number;
  /** Effective (post-override) removals, clamped but unpadded, sorted by start: for UI display. */
  removals: AttributedRemoval[];
  /** Source timeline; words whose midpoint falls in a removed range are dropped. */
  captions?: CaptionTrack;
  audio: AudioEffect[];
}

/** Tolerance for threshold comparisons, so e.g. 0.31 - 2 * 0.08 still counts as 0.15. */
const EPS = 1e-9;

export function compose(project: Project, pacing: PacingConfig = DEFAULT_PACING): EditDecision {
  const duration = Math.max(0, project.durationSec);

  // 1. enabled && done, in order (stable for equal order)
  const ops = project.operations
    .filter((o) => o.enabled && o.status === 'done')
    .sort((a, b) => a.order - b.order);

  // 2. drop restored removals; clamp to [0, duration]
  const removals: AttributedRemoval[] = [];
  for (const o of ops) {
    const restored = new Set(o.overrides.restoredRemovalIds);
    for (const r of o.result?.removals ?? []) {
      if (restored.has(r.id)) continue;
      const clamped = clampRange(r, 0, duration);
      if (!clamped) continue;
      removals.push({ ...r, start: clamped.start, end: clamped.end, operationId: o.id, operationType: o.type });
    }
  }
  removals.sort((a, b) => a.start - b.start || a.end - b.end);

  // 3. edge padding (unless prePadded); an edge touching the video start/end is
  //    never padded (nothing beyond the boundary to protect). Removals are
  //    already clamped, so the check is exact equality with the bounds.
  // 4. drop cuts shorter than minCutGap, 5. merge
  const pad = pacing.edgePadding;
  const cuts = mergeRanges(
    removals
      .map((r) =>
        r.prePadded
          ? { start: r.start, end: r.end }
          : { start: r.start <= 0 ? r.start : r.start + pad, end: r.end >= duration ? r.end : r.end - pad },
      )
      .filter((c) => c.end - c.start >= pacing.minCutGap - EPS),
  );

  // 6. keep = complement
  const kept = subtractRanges({ start: 0, end: duration }, cuts);

  // 7. absorb short interior islands (first/last never absorbed); dropping a kept
  //    segment implicitly merges the removals on either side of it.
  const keptSegments = kept.filter(
    (s, i) => i === 0 || i === kept.length - 1 || s.end - s.start >= pacing.minKeptSegment - EPS,
  );

  // 8. captions: last qualifying op (by order) whose result has captions
  let captionSource: CaptionTrack | undefined;
  for (const o of ops) if (o.result?.captions) captionSource = o.result.captions;
  const captions = captionSource && {
    style: { ...captionSource.style },
    words: captionSource.words
      .filter((w) => sourceToOutput((w.start + w.end) / 2, keptSegments) !== null)
      .map((w) => ({ ...w })),
  };

  // 9. audio: dedupe by kind, last wins
  const audioByKind = new Map<AudioEffect['kind'], AudioEffect>();
  for (const o of ops) {
    for (const e of o.result?.audio ?? []) {
      audioByKind.delete(e.kind);
      audioByKind.set(e.kind, { ...e });
    }
  }

  const decision: EditDecision = {
    keptSegments,
    outputDurationSec: totalDuration(keptSegments),
    removals,
    audio: [...audioByKind.values()],
  };
  if (captions) decision.captions = captions;
  return decision;
}

/**
 * Map a source time to the output timeline. Segment bounds are inclusive
 * (t at a segment's end maps to that segment's output end). Null if t was removed.
 */
export function sourceToOutput(t: Seconds, kept: TimeRange[]): Seconds | null {
  let offset = 0;
  for (const s of kept) {
    if (t < s.start) return null;
    if (t <= s.end) return offset + (t - s.start);
    offset += s.end - s.start;
  }
  return null;
}
