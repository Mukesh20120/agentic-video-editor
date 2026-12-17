import { groupLines } from '@ave/core';
import type { CaptionLine, CaptionWord, TimeRange } from '@ave/core';

/**
 * Where playback should be at source time `t`: `t` itself inside a kept segment (half-open
 * `[start, end)`), otherwise the start of the next kept segment, or null past the last one.
 * `kept` is sorted and non-overlapping.
 */
export function nextPlayableTime(t: number, kept: TimeRange[]): number | null {
  for (const seg of kept) {
    if (t < seg.start) return seg.start;
    if (t < seg.end) return t;
  }
  return null;
}

/** The caption line showing at source time `t` (grouped exactly like the burned-in export). */
export function activeCaptionWords(
  t: number,
  words: CaptionWord[],
  maxWordsPerLine: number,
): { line: CaptionWord[]; activeId?: string } {
  return activeCaptionLine(t, groupLines(words, maxWordsPerLine));
}

/** Like activeCaptionWords, over lines already grouped with `groupLines` (memoise them per track). */
export function activeCaptionLine(t: number, lines: CaptionLine[]): { line: CaptionWord[]; activeId?: string } {
  const line = lines.find((l) => t >= l.start && t <= l.end);
  if (!line) return { line: [] };
  const active = line.words.find((w) => t >= w.start && t < w.end);
  return active ? { line: line.words, activeId: active.wordId } : { line: line.words };
}
