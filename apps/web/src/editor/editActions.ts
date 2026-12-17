import type { OperationInstance, Word } from '@ave/core';
import type { ProjectDetail } from '../api';

export interface Span { fromWordId: string; toWordId: string }
export type OpPatch = { params?: unknown; restoredRemovalIds?: string[] };

const spansOf = (op: OperationInstance): Span[] => {
  const spans = (op.params as { spans?: Span[] } | undefined)?.spans;
  return Array.isArray(spans) ? spans : [];
};

/**
 * Patch that restores one removal. Manual-cut removal ids are positional (`manual-cut:n`), so a stored
 * restore id would point at the wrong span after any later edit: drop span n instead.
 * Returns null if the removal id does not belong to a span.
 */
export function restorePatch(op: OperationInstance, removalId: string): OpPatch | null {
  if (op.type === 'manual-cut') {
    const n = Number(removalId.slice(removalId.lastIndexOf(':') + 1));
    const spans = spansOf(op);
    if (!Number.isInteger(n) || n < 0 || n >= spans.length) return null;
    return { params: { spans: spans.filter((_, i) => i !== n) } };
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
