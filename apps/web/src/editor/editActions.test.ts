import { describe, expect, it } from 'vitest';
import type { OperationInstance, Word } from '@ave/core';
import { manualCutAction, orderedSpan, restorePatch } from './editActions';

const op = (over: Partial<OperationInstance>): OperationInstance => ({
  id: 'op1', type: 'remove-fillers', params: {}, enabled: true, order: 0,
  overrides: { restoredRemovalIds: ['remove-fillers:0'] }, status: 'done', ...over,
});
const words: Word[] = ['w0', 'w1', 'w2'].map((id, i) => ({ id, text: id, start: i, end: i + 1, confidence: 1 }));

describe('editActions', () => {
  it('appends to restoredRemovalIds for ordinary operations', () => {
    expect(restorePatch(op({}), 'remove-fillers:3')).toEqual({ restoredRemovalIds: ['remove-fillers:0', 'remove-fillers:3'] });
  });

  it('removes the span for a manual-cut restore instead of storing an id', () => {
    const spans = [{ fromWordId: 'w0', toWordId: 'w0' }, { fromWordId: 'w1', toWordId: 'w2' }];
    const patch = restorePatch(op({ type: 'manual-cut', params: { spans } }), 'manual-cut:0');
    expect(patch).toEqual({ params: { spans: [spans[1]] } });
    expect(restorePatch(op({ type: 'manual-cut', params: { spans } }), 'manual-cut:9')).toBeNull();
  });

  it('orders a span by document position', () => {
    expect(orderedSpan(words, 'w2', 'w1')).toEqual({ fromWordId: 'w1', toWordId: 'w2' });
    expect(orderedSpan(words, 'w0', 'nope')).toBeNull();
  });

  it('creates or extends the single manual-cut instance', () => {
    const span = { fromWordId: 'w1', toWordId: 'w2' };
    expect(manualCutAction([op({})], span)).toEqual({ kind: 'add', params: { spans: [span] } });
    const existing = op({ id: 'mc', type: 'manual-cut', params: { spans: [{ fromWordId: 'w0', toWordId: 'w0' }] } });
    expect(manualCutAction([existing], span)).toEqual({
      kind: 'patch', opId: 'mc', params: { spans: [{ fromWordId: 'w0', toWordId: 'w0' }, span] },
    });
  });
});
