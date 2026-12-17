import { manualCutRemovalId, type OperationInstance, type Word } from '@ave/core';
import type { ProjectDetail } from '../api';

export interface Span { fromWordId: string; toWordId: string }
export type OpPatch = { params?: unknown; restoredRemovalIds?: string[] };

const spansOf = (op: OperationInstance): Span[] => {
  const spans = (op.params as { spans?: Span[] } | undefined)?.spans;
  return Array.isArray(spans) ? spans : [];
};

/**
 * Patch that restores one removal. A manual-cut restore removes the span itself (keeping a restore
 * id for a span the user no longer wants cut would only clutter the params): the removal id
 * `manual-cut:<from>-<to>` names the span, so drop every span with those ends (either orientation).
 * Returns null if the removal id does not belong to a span.
 */
export function restorePatch(op: OperationInstance, removalId: string): OpPatch | null {
  if (op.type === 'manual-cut') {
    const spans = spansOf(op);
    const named = (s: Span) => manualCutRemovalId(s.fromWordId, s.toWordId) === removalId
      || manualCutRemovalId(s.toWordId, s.fromWordId) === removalId;
    const rest = spans.filter((s) => !named(s));
    if (rest.length === spans.length) return null;
    return { params: { spans: rest } };
  }
  const restored = op.overrides.restoredRemovalIds;
  return { restoredRemovalIds: restored.includes(removalId) ? restored : [...restored, removalId] };
}

/** The span in document order (fromWordId first), or null if either id is unknown. */
export function orderedSpan(words: Word[], a: string, b: string): Span | null {
  const ia = words.findIndex((w) => w.id === a);
  const ib = words.findIndex((w) => w.id === b);
  if (ia < 0 || ib < 0) return null;
  return ia <= ib ? { fromWordId: a, toWordId: b } : { fromWordId: b, toWordId: a };
}

export type ManualCutAction =
  | { kind: 'add'; params: { spans: Span[] } }
  | { kind: 'patch'; opId: string; params: { spans: Span[] } };

/** Add the span to the single manual-cut instance, or ask for one to be created. */
export function manualCutAction(operations: OperationInstance[], span: Span): ManualCutAction {
  const existing = operations.find((o) => o.type === 'manual-cut');
  if (!existing) return { kind: 'add', params: { spans: [span] } };
  return { kind: 'patch', opId: existing.id, params: { spans: [...spansOf(existing), span] } };
}

/** Replace a job in the detail's list (or append it) without refetching. */
export function withJob(detail: ProjectDetail, job: ProjectDetail['jobs'][number]): ProjectDetail {
  const jobs = detail.jobs.some((j) => j.id === job.id)
    ? detail.jobs.map((j) => (j.id === job.id ? job : j))
    : [...detail.jobs, job];
  return { ...detail, jobs };
}
