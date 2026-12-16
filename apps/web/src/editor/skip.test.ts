import { describe, expect, it } from 'vitest';
import type { CaptionWord } from '@ave/core';
import { activeCaptionWords, nextPlayableTime } from './skip';

const kept = [{ start: 0, end: 2 }, { start: 4, end: 6 }];

describe('nextPlayableTime', () => {
  it('returns t when inside a kept segment', () => expect(nextPlayableTime(1, kept)).toBe(1));
  it('jumps to the next segment start from a gap', () => expect(nextPlayableTime(2.5, kept)).toBe(4));
  it('returns null after the last segment', () => expect(nextPlayableTime(7, kept)).toBeNull());
  it('treats segment end as exclusive', () => {
    expect(nextPlayableTime(2, kept)).toBe(4);
    expect(nextPlayableTime(6, kept)).toBeNull();
  });
  it('returns null for no segments', () => expect(nextPlayableTime(0, [])).toBeNull());
});

describe('activeCaptionWords', () => {
  const w = (i: number, start: number, end: number): CaptionWord => ({ wordId: `w${i}`, text: `t${i}`, start, end });
  const words = [w(0, 0, 0.5), w(1, 0.5, 1), w(2, 1, 1.5), w(3, 1.5, 2), w(4, 2, 2.5), w(5, 2.5, 3)];

  it('returns the line containing t and marks the active word', () => {
    const r = activeCaptionWords(1.2, words, 4);
    expect(r.line.map((x) => x.wordId)).toEqual(['w0', 'w1', 'w2', 'w3']);
    expect(r.activeId).toBe('w2');
  });
  it('selects the next line', () => {
    const r = activeCaptionWords(2.6, words, 4);
    expect(r.line.map((x) => x.wordId)).toEqual(['w4', 'w5']);
    expect(r.activeId).toBe('w5');
  });
  it('returns an empty line outside every line', () => {
    expect(activeCaptionWords(10, words, 4)).toEqual({ line: [] });
    expect(activeCaptionWords(1, [], 4)).toEqual({ line: [] });
  });
  it('has no activeId in a gap between words of a line', () => {
    const gap = [w(0, 0, 0.5), w(1, 0.8, 1)];
    const r = activeCaptionWords(0.6, gap, 4);
    expect(r.line).toHaveLength(2);
    expect(r.activeId).toBeUndefined();
  });
});
