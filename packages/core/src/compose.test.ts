import { describe, expect, it } from 'vitest';
import { compose, sourceToOutput } from './compose';
import type { CaptionTrack, EditDelta, OperationInstance, Project, Removal, TimeRange } from './types';

let nextOp = 0;

function op(result: EditDelta, extra: Partial<OperationInstance> = {}): OperationInstance {
  const n = nextOp++;
  return {
    id: `op${n}`,
    type: 'test-op',
    params: {},
    enabled: true,
    order: n,
    result,
    overrides: { restoredRemovalIds: [] },
    status: 'done',
    ...extra,
  };
}

function rm(start: number, end: number, extra: Partial<Removal> = {}): Removal {
  return { id: `r${start}-${end}`, reason: 'test', start, end, ...extra };
}

function makeProject(durationSec: number, operations: OperationInstance[]): Project {
  return {
    id: 'p1',
    name: 'test',
    footageType: 'camera',
    language: 'en',
    durationSec,
    operations,
    exports: [],
    createdAt: '2026-12-16T00:00:00.000Z',
    updatedAt: '2026-12-16T00:00:00.000Z',
  };
}

function expectRanges(actual: TimeRange[], expected: [number, number][]) {
  expect(actual).toHaveLength(expected.length);
  expected.forEach(([start, end], i) => {
    expect(actual[i]?.start).toBeCloseTo(start, 6);
    expect(actual[i]?.end).toBeCloseTo(end, 6);
  });
}

const style: CaptionTrack['style'] = { preset: 'clean', position: 'bottom', maxWordsPerLine: 6 };

describe('compose: removals and pacing', () => {
  it('shrinks a non-prePadded removal by edgePadding on both sides', () => {
    const d = compose(makeProject(10, [op({ removals: [rm(2, 4)] })]));
    expectRanges(d.keptSegments, [
      [0, 2.08],
      [3.92, 10],
    ]);
    expect(d.outputDurationSec).toBeCloseTo(8.16, 6);
  });

  it('does not shrink a prePadded removal', () => {
    const d = compose(makeProject(10, [op({ removals: [rm(2, 4, { prePadded: true })] })]));
    expectRanges(d.keptSegments, [
      [0, 2],
      [4, 10],
    ]);
    expect(d.outputDurationSec).toBeCloseTo(8, 6);
  });

  it('drops a removal that shrinks below minCutGap', () => {
    const d = compose(makeProject(10, [op({ removals: [rm(5, 5.2)] })]));
    expectRanges(d.keptSegments, [[0, 10]]);
    expect(d.outputDurationSec).toBeCloseTo(10, 6);
  });

  it('absorbs a short island between two removals into one cut', () => {
    const d = compose(makeProject(10, [op({ removals: [rm(1, 2), rm(2.1, 3)] })]));
    expectRanges(d.keptSegments, [
      [0, 1.08],
      [2.92, 10],
    ]);
    expect(d.outputDurationSec).toBeCloseTo(10 - 1.84, 6);
  });

  it('keeps an island that is at least minKeptSegment long', () => {
    const d = compose(makeProject(10, [op({ removals: [rm(1, 2), rm(2.5, 3)] })]));
    expectRanges(d.keptSegments, [
      [0, 1.08],
      [1.92, 2.58],
      [2.92, 10],
    ]);
  });

  it('never absorbs the first or last kept segment', () => {
    const d = compose(makeProject(10, [op({ removals: [rm(0.1, 5, { prePadded: true }), rm(5.5, 9.9, { prePadded: true })] })]));
    expectRanges(d.keptSegments, [
      [0, 0.1],
      [5, 5.5],
      [9.9, 10],
    ]);
  });

  it('ignores a restored removal id', () => {
    const d = compose(
      makeProject(10, [
        op({ removals: [rm(2, 4, { id: 'keep-me' }), rm(6, 8, { id: 'restored' })] }, { overrides: { restoredRemovalIds: ['restored'] } }),
      ]),
    );
    expectRanges(d.keptSegments, [
      [0, 2.08],
      [3.92, 10],
    ]);
    expect(d.removals.map((r) => r.id)).toEqual(['keep-me']);
  });

  it('ignores a disabled operation', () => {
    const d = compose(makeProject(10, [op({ removals: [rm(2, 4)] }, { enabled: false })]));
    expectRanges(d.keptSegments, [[0, 10]]);
    expect(d.removals).toEqual([]);
  });

  it('ignores a failed operation', () => {
    const d = compose(makeProject(10, [op({ removals: [rm(2, 4)] }, { status: 'failed' })]));
    expectRanges(d.keptSegments, [[0, 10]]);
  });

  it('ignores pending and running operations', () => {
    const d = compose(
      makeProject(10, [op({ removals: [rm(2, 4)] }, { status: 'pending' }), op({ removals: [rm(6, 8)] }, { status: 'running' })]),
    );
    expectRanges(d.keptSegments, [[0, 10]]);
  });

  it('removing the whole video leaves nothing', () => {
    const d = compose(makeProject(10, [op({ removals: [rm(0, 10, { prePadded: true })] })]));
    expect(d.keptSegments).toEqual([]);
    expect(d.outputDurationSec).toBe(0);
  });

  it('does not pad a whole-video removal: nothing is kept', () => {
    const d = compose(makeProject(10, [op({ removals: [rm(0, 10)] })]));
    expect(d.keptSegments).toEqual([]);
    expect(d.outputDurationSec).toBe(0);
  });

  it('does not pad the leading edge of a removal touching the start', () => {
    const d = compose(makeProject(10, [op({ removals: [rm(0, 3)] })]));
    expectRanges(d.keptSegments, [[2.92, 10]]); // cut {0, 2.92}: only the interior edge is padded
  });

  it('does not pad the trailing edge of a removal touching the end', () => {
    const d = compose(makeProject(10, [op({ removals: [rm(7, 10)] })]));
    expectRanges(d.keptSegments, [[0, 7.08]]); // cut {7.08, 10}
  });

  it('clamps before the boundary check, so out-of-range edges are not padded', () => {
    const d = compose(makeProject(10, [op({ removals: [rm(-2, 3), rm(8, 15)] })]));
    expectRanges(d.keptSegments, [[2.92, 8.08]]); // clamped to {0,3},{8,10}, then interior edges padded
  });

  it('clamps removals to [0, durationSec]', () => {
    const d = compose(makeProject(10, [op({ removals: [rm(-2, 3, { prePadded: true }), rm(8, 15, { prePadded: true })] })]));
    expectRanges(d.keptSegments, [[3, 8]]);
    expectRanges(d.removals, [
      [0, 3],
      [8, 10],
    ]);
  });

  it('merges overlapping removals from different operations', () => {
    const d = compose(makeProject(10, [op({ removals: [rm(2, 4, { prePadded: true })] }), op({ removals: [rm(3, 6, { prePadded: true })] })]));
    expectRanges(d.keptSegments, [
      [0, 2],
      [6, 10],
    ]);
  });

  it('reports effective removals unpadded and attributed, sorted by start', () => {
    const a = op({ removals: [rm(6, 8)] }, { type: 'remove-silence' });
    const b = op({ removals: [rm(2, 4, { label: 'um' })] }, { type: 'remove-fillers' });
    const d = compose(makeProject(10, [a, b]));
    expect(d.removals).toEqual([
      { id: 'r2-4', reason: 'test', start: 2, end: 4, label: 'um', operationId: b.id, operationType: 'remove-fillers' },
      { id: 'r6-8', reason: 'test', start: 6, end: 8, operationId: a.id, operationType: 'remove-silence' },
    ]);
  });

  it('honours a custom pacing config', () => {
    const d = compose(makeProject(10, [op({ removals: [rm(2, 4)] })]), { edgePadding: 0, minKeptSegment: 0.3, minCutGap: 0.15 });
    expectRanges(d.keptSegments, [
      [0, 2],
      [4, 10],
    ]);
  });
});

describe('compose: captions', () => {
  it('drops a caption word inside a removal', () => {
    const captions: CaptionTrack = {
      style,
      words: [
        { wordId: 'w0', text: 'hello', start: 0.5, end: 1 },
        { wordId: 'w1', text: 'um', start: 2.5, end: 3 },
        { wordId: 'w2', text: 'world', start: 5, end: 5.5 },
      ],
    };
    const d = compose(makeProject(10, [op({ removals: [rm(2, 4)] }), op({ captions })]));
    expect(d.captions?.style).toEqual(style);
    expect(d.captions?.words.map((w) => w.wordId)).toEqual(['w0', 'w2']);
  });

  it('keeps a word whose midpoint is outside the removal', () => {
    const captions: CaptionTrack = { style, words: [{ wordId: 'w0', text: 'edge', start: 1.5, end: 2.5 }] };
    // padded removal is {2.08, 3.92}; midpoint 2.0 is kept
    const d = compose(makeProject(10, [op({ removals: [rm(2, 4)] }), op({ captions })]));
    expect(d.captions?.words.map((w) => w.wordId)).toEqual(['w0']);
  });

  it('uses the last done && enabled captions operation by order', () => {
    const first: CaptionTrack = { style, words: [{ wordId: 'w0', text: 'first', start: 1, end: 2 }] };
    const second: CaptionTrack = { style: { ...style, preset: 'bold-highlight' }, words: [{ wordId: 'w0', text: 'second', start: 1, end: 2 }] };
    const third: CaptionTrack = { style, words: [{ wordId: 'w0', text: 'disabled', start: 1, end: 2 }] };
    const ops = [op({ captions: second }, { order: 5 }), op({ captions: first }, { order: 1 }), op({ captions: third }, { order: 9, enabled: false }), op({ removals: [] }, { order: 10 })];
    const d = compose(makeProject(10, ops));
    expect(d.captions?.words[0]?.text).toBe('second');
    expect(d.captions?.style.preset).toBe('bold-highlight');
  });

  it('has no captions when no operation produced them', () => {
    const d = compose(makeProject(10, [op({ removals: [rm(2, 4)] })]));
    expect(d.captions).toBeUndefined();
  });
});

describe('compose: audio', () => {
  it('dedupes effects by kind, last by order wins', () => {
    const early = { kind: 'loudnorm' as const, targetLufs: -16, truePeak: -1, lra: 7 };
    const late = { kind: 'loudnorm' as const, targetLufs: -14, truePeak: -1.5, lra: 11 };
    const d = compose(makeProject(10, [op({ audio: [late] }, { order: 2 }), op({ audio: [early] }, { order: 1 })]));
    expect(d.audio).toEqual([late]);
  });

  it('is empty when no operation produced audio effects', () => {
    expect(compose(makeProject(10, [])).audio).toEqual([]);
  });
});

describe('sourceToOutput', () => {
  const kept = [
    { start: 0, end: 2 },
    { start: 4, end: 10 },
  ];
  it('maps a kept time to the output timeline', () => {
    expect(sourceToOutput(5, kept)).toBe(3);
  });
  it('returns null for a removed time', () => {
    expect(sourceToOutput(3, kept)).toBeNull();
  });
  it('treats a segment end as inside', () => {
    expect(sourceToOutput(2, kept)).toBe(2);
    expect(sourceToOutput(10, kept)).toBe(8);
  });
  it('maps a segment start', () => {
    expect(sourceToOutput(4, kept)).toBe(2);
    expect(sourceToOutput(0, kept)).toBe(0);
  });
  it('returns null outside the video', () => {
    expect(sourceToOutput(-1, kept)).toBeNull();
    expect(sourceToOutput(11, kept)).toBeNull();
    expect(sourceToOutput(0, [])).toBeNull();
  });
});
