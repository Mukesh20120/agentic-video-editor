import { describe, expect, it } from 'vitest';
import { DEFAULT_PACING, type Word } from './types';
import { buildSentences, wordSpanRemoval } from './words';

const w = (i: number, text: string, start: number, end: number): Word => ({ id: `w${i}`, text, start, end, confidence: 1 });

describe('wordSpanRemoval', () => {
  const words = [w(0, 'hi', 0, 0.5), w(1, 'um', 0.9, 1.2), w(2, 'there', 1.25, 2)];
  it('pads into gaps without clipping neighbours', () => {
    const r = wordSpanRemoval(words, 1, 1, DEFAULT_PACING, 'filler', 'r1');
    expect(r.start).toBeCloseTo(0.58, 9);
    expect(r.end).toBeCloseTo(1.225, 9);
    expect(r.prePadded).toBe(true);
    expect(r.reason).toBe('filler');
    expect(r.id).toBe('r1');
  });
  it('uses word edges when no neighbour', () => {
    const r = wordSpanRemoval(words, 0, 2, DEFAULT_PACING, 'x', 'r');
    expect(r).toMatchObject({ start: 0, end: 2, prePadded: true });
  });
  it('throws RangeError on invalid indices', () => {
    expect(() => wordSpanRemoval(words, 2, 1, DEFAULT_PACING, 'x', 'r')).toThrow(RangeError);
    expect(() => wordSpanRemoval(words, -1, 1, DEFAULT_PACING, 'x', 'r')).toThrow(RangeError);
    expect(() => wordSpanRemoval(words, 0, 3, DEFAULT_PACING, 'x', 'r')).toThrow(RangeError);
  });
});

describe('buildSentences', () => {
  it('returns [] for empty input', () => expect(buildSentences([])).toEqual([]));
  it('splits on danda and on a >0.8s gap', () => {
    const s = buildSentences([w(0, 'hello', 0, 0.4), w(1, 'there।', 0.5, 1), w(2, 'next', 1.1, 1.5), w(3, 'one', 2.5, 3)]);
    expect(s.map((x) => x.text)).toEqual(['hello there।', 'next', 'one']);
    expect(s[0]).toEqual({ id: 's0', wordIds: ['w0', 'w1'], start: 0, end: 1, text: 'hello there।' });
    expect(s[2]?.id).toBe('s2');
  });
  it('splits on . ? ! even inside quotes/brackets', () => {
    const s = buildSentences([w(0, 'Hi.', 0, 0.2), w(1, 'Why?"', 0.3, 0.5), w(2, 'Go!)', 0.6, 0.8), w(3, 'ok', 0.9, 1)]);
    expect(s.map((x) => x.wordIds.length)).toEqual([1, 1, 1, 1]);
  });
});
