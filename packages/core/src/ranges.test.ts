import { describe, expect, it } from 'vitest';
import { clampRange, mergeRanges, subtractRanges, totalDuration } from './ranges';

const r = (start: number, end: number) => ({ start, end });

describe('mergeRanges', () => {
  it('merges overlapping ranges', () => {
    expect(mergeRanges([r(0, 1), r(0.5, 2), r(3, 4)])).toEqual([r(0, 2), r(3, 4)]);
  });
  it('merges touching ranges', () => {
    expect(mergeRanges([r(0, 1), r(1, 2)])).toEqual([r(0, 2)]);
  });
  it('sorts unsorted input', () => {
    expect(mergeRanges([r(3, 4), r(0, 1), r(0.5, 2)])).toEqual([r(0, 2), r(3, 4)]);
  });
  it('returns [] for empty input', () => {
    expect(mergeRanges([])).toEqual([]);
  });
  it('does not mutate input', () => {
    const input = [r(3, 4), r(0, 1)];
    mergeRanges(input);
    expect(input).toEqual([r(3, 4), r(0, 1)]);
  });
});

describe('subtractRanges', () => {
  it('cuts holes out of the base', () => {
    expect(subtractRanges(r(0, 10), [r(2, 3), r(5, 6)])).toEqual([r(0, 2), r(3, 5), r(6, 10)]);
  });
  it('returns [] when a cut covers everything', () => {
    expect(subtractRanges(r(0, 10), [r(-1, 11)])).toEqual([]);
  });
  it('clamps a cut extending past the end', () => {
    expect(subtractRanges(r(0, 10), [r(8, 15)])).toEqual([r(0, 8)]);
  });
  it('returns the base when there are no cuts', () => {
    expect(subtractRanges(r(0, 10), [])).toEqual([r(0, 10)]);
  });
  it('handles unsorted overlapping cuts', () => {
    expect(subtractRanges(r(0, 10), [r(5, 7), r(2, 3), r(6, 8)])).toEqual([r(0, 2), r(3, 5), r(8, 10)]);
  });
  it('ignores zero-length cuts', () => {
    expect(subtractRanges(r(0, 10), [r(5, 5)])).toEqual([r(0, 10)]);
  });
  it('ignores inverted cuts', () => {
    expect(subtractRanges(r(0, 10), [r(6, 4)])).toEqual([r(0, 10)]);
  });
  it('ignores cuts entirely before the base', () => {
    expect(subtractRanges(r(5, 10), [r(1, 3)])).toEqual([r(5, 10)]);
  });
  it('ignores cuts entirely after the base', () => {
    expect(subtractRanges(r(0, 5), [r(6, 8)])).toEqual([r(0, 5)]);
  });
  it('handles a cut starting before the base start', () => {
    expect(subtractRanges(r(5, 10), [r(3, 7)])).toEqual([r(7, 10)]);
  });
  it('treats touching cuts as one hole', () => {
    expect(subtractRanges(r(0, 10), [r(2, 3), r(3, 4)])).toEqual([r(0, 2), r(4, 10)]);
  });
});

describe('clampRange', () => {
  it('clamps into bounds', () => {
    expect(clampRange(r(-1, 5), 0, 3)).toEqual(r(0, 3));
  });
  it('returns null when outside bounds', () => {
    expect(clampRange(r(5, 6), 0, 3)).toBeNull();
  });
  it('returns null when clamped range is empty', () => {
    expect(clampRange(r(3, 4), 0, 3)).toBeNull();
  });
});

describe('totalDuration', () => {
  it('sums durations', () => {
    expect(totalDuration([r(0, 1), r(2, 4.5)])).toBe(3.5);
  });
  it('is 0 for empty', () => {
    expect(totalDuration([])).toBe(0);
  });
});
