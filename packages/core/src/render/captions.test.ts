import { describe, expect, it } from 'vitest';
import { groupLines, toAss, toOutputCaptions, toSrt } from './captions';
import type { CaptionStyle, CaptionTrack, CaptionWord } from '../types';

const w = (id: string, text: string, start: number, end: number): CaptionWord => ({ wordId: id, text, start, end });
const style = (over: Partial<CaptionStyle> = {}): CaptionStyle => ({ preset: 'clean', position: 'bottom', maxWordsPerLine: 4, ...over });
const video = { width: 1920, height: 1080 };

describe('toOutputCaptions', () => {
  it('drops removed words and shifts later words', () => {
    const track: CaptionTrack = {
      style: style(),
      words: [w('a', 'one', 0, 0.5), w('b', 'gone', 1, 1.5), w('c', 'two', 2, 2.5)],
    };
    const out = toOutputCaptions(track, [{ start: 0, end: 0.8 }, { start: 1.8, end: 3 }]);
    expect(out.map((x) => x.wordId)).toEqual(['a', 'c']);
    expect(out[1]!.start).toBeCloseTo(0.8 + 0.2);
    expect(out[1]!.end).toBeCloseTo(0.8 + 0.7);
  });
  it('drops a word whose end is removed and clamps end >= start', () => {
    const track: CaptionTrack = { style: style(), words: [w('a', 'x', 0, 2), w('b', 'y', 3, 3)] };
    const out = toOutputCaptions(track, [{ start: 0, end: 1 }, { start: 3, end: 4 }]);
    expect(out.map((x) => x.wordId)).toEqual(['b']);
    expect(out[0]!.end).toBeGreaterThanOrEqual(out[0]!.start);
  });
});

describe('groupLines', () => {
  it('breaks after maxWordsPerLine', () => {
    const words = ['a', 'b', 'c', 'd', 'e'].map((t, i) => w(t, t, i * 0.3, i * 0.3 + 0.2));
    const lines = groupLines(words, 4);
    expect(lines.map((l) => l.words.length)).toEqual([4, 1]);
    expect(lines[0]!.start).toBe(0);
    expect(lines[0]!.end).toBeCloseTo(0.9 + 0.2);
  });
  it('breaks on a 0.7s gap but not on 0.5s', () => {
    const gap7 = groupLines([w('a', 'a', 0, 1), w('b', 'b', 1.7, 2)], 4);
    expect(gap7).toHaveLength(2);
    const gap5 = groupLines([w('a', 'a', 0, 1), w('b', 'b', 1.5, 2)], 4);
    expect(gap5).toHaveLength(1);
  });
  it('returns [] for no words', () => expect(groupLines([], 4)).toEqual([]));
});

describe('toSrt', () => {
  it('formats timestamps, indices and blank lines', () => {
    const lines = groupLines([w('a', 'Hello', 62.345, 63), w('b', 'world', 63, 63.9996)], 4);
    expect(toSrt(lines)).toBe('1\n00:01:02,345 --> 00:01:04,000\nHello world\n');
  });
  it('separates cues with a blank line', () => {
    const lines = groupLines([w('a', 'a', 0, 1), w('b', 'b', 5, 6)], 4);
    expect(toSrt(lines)).toBe('1\n00:00:00,000 --> 00:00:01,000\na\n\n2\n00:00:05,000 --> 00:00:06,000\nb\n');
  });
  it('keeps UTF-8 text', () => {
    const lines = groupLines([w('a', 'café', 0, 1), w('b', '—', 1, 1.5), w('c', 'naïve', 1.5, 2)], 4);
    expect(toSrt(lines)).toContain('café — naïve');
  });
});

describe('toAss', () => {
  const lines = groupLines([w('a', 'one', 0, 0.5), w('b', 'two', 0.5, 1), w('c', 'three', 1, 2)], 4);
  it('has header with PlayRes and style values', () => {
    const ass = toAss(lines, style(), video, 'Arial');
    expect(ass).toContain('PlayResX: 1920');
    expect(ass).toContain('PlayResY: 1080');
    expect(ass).toContain('ScriptType: v4.00+');
    expect(ass).toContain('WrapStyle: 0');
    expect(ass).toContain('ScaledBorderAndShadow: yes');
    expect(ass).toContain('Style: Default,Arial,59,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,3,0,2,40,40,86,1');
  });
  it('uses bold and center alignment', () => {
    const ass = toAss(lines, style({ preset: 'bold-highlight', position: 'center' }), video, 'Arial');
    expect(ass).toContain(',-1,0,0,0,100,100,0,0,1,3,0,5,40,40,86,1');
  });
  it('clean emits one event per line', () => {
    const ass = toAss(lines, style(), video, 'Arial');
    expect(ass.match(/^Dialogue:/gm)).toHaveLength(1);
    expect(ass).toContain('Dialogue: 0,0:00:00.00,0:00:02.00,Default,,0,0,0,,one two three');
  });
  it('bold-highlight emits N events with the active word coloured', () => {
    const ass = toAss(lines, style({ preset: 'bold-highlight' }), video, 'Arial');
    const ev = ass.match(/^Dialogue:.*$/gm)!;
    expect(ev).toHaveLength(3);
    expect(ev[0]).toContain('0:00:00.00,0:00:00.50');
    expect(ev[0]).toContain('{\\c&H00FFFF&}one{\\c&HFFFFFF&} two three');
    expect(ev[2]).toContain('0:00:01.00,0:00:02.00');
    expect(ev[2]).toContain('one two {\\c&H00FFFF&}three{\\c&HFFFFFF&}');
  });
  it('escapes override characters and newlines, keeps UTF-8', () => {
    const l = groupLines([w('a', '{x}', 0, 1), w('b', 'a\\b\nc', 1, 2), w('c', 'café', 2, 3)], 4);
    const ass = toAss(l, style(), video, 'Arial');
    expect(ass).toContain('\\{x\\} a\\\\b c café');
  });
});
