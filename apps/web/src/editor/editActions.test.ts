import { describe, expect, it } from 'vitest';
import type { OperationInstance, Word } from '@ave/core';
import { manualCutAction, orderedSpan, restorePatch } from './editActions';

const op = (over: Partial<OperationInstance>): OperationInstance => ({
  id: 'op1', type: 'remove-fillers', params: {}, enabled: true, order: 0,
  overrides: { restoredRemovalIds: ['remove-fillers:w0'] }, status: 'done', ...over,
});
const words: Word[] = ['w0', 'w1', 'w2'].map((id, i) => ({ id, text: id, start: i, end: i + 1, confidence: 1 }));

describe('editActions', () => {
  it('appends to restoredRemovalIds for ordinary operations', () => {
    expect(restorePatch(op({}), 'remove-fillers:w3')).toEqual({ restoredRemovalIds: ['remove-fillers:w0', 'remove-fillers:w3'] });
  });

  it('removes the span named by a manual-cut removal id instead of storing an id', () => {
    const spans = [{ fromWordId: 'w0', toWordId: 'w0' }, { fromWordId: 'w1', toWordId: 'w2' }, { fromWordId: 'w4', toWordId: 'w5' }];
    const mc = op({ type: 'manual-cut', params: { spans } });
    expect(restorePatch(mc, 'manual-cut:w1-w2')).toEqual({ params: { spans: [spans[0], spans[2]] } });
    expect(restorePatch(mc, 'manual-cut:w4-w5')).toEqual({ params: { spans: [spans[0], spans[1]] } });
    expect(restorePatch(mc, 'manual-cut:w0-w0')).toEqual({ params: { spans: [spans[1], spans[2]] } });
    expect(restorePatch(mc, 'manual-cut:w1-w9')).toBeNull();
    expect(restorePatch(mc, 'manual-cut:0')).toBeNull();
  });

  it('a manual-cut restore drops every copy of the span, in either orientation', () => {
    const spans = [{ fromWordId: 'w1', toWordId: 'w2' }, { fromWordId: 'w0', toWordId: 'w0' }, { fromWordId: 'w2', toWordId: 'w1' }];
    expect(restorePatch(op({ type: 'manual-cut', params: { spans } }), 'manual-cut:w1-w2')).toEqual({ params: { spans: [spans[1]] } });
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
