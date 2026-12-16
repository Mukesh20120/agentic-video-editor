import type { PacingConfig, Removal, Sentence, Word } from './types';

/**
 * Removal covering words[fromIdx..toIdx], padded into the surrounding gaps
 * (at most half of each gap, so neighbours are never clipped).
 */
export function wordSpanRemoval(
  words: Word[], fromIdx: number, toIdx: number, pacing: PacingConfig, reason: string, id: string,
): Removal {
  if (!Number.isInteger(fromIdx) || !Number.isInteger(toIdx) || fromIdx < 0 || toIdx >= words.length || fromIdx > toIdx) {
    throw new RangeError(`Invalid word span ${fromIdx}..${toIdx} for ${words.length} words`);
  }
  const first = words[fromIdx]!;
  const last = words[toIdx]!;
  const prev = words[fromIdx - 1];
  const next = words[toIdx + 1];
  const start = prev ? prev.end + Math.min(pacing.edgePadding, Math.max(0, first.start - prev.end) / 2) : first.start;
  const end = next ? next.start - Math.min(pacing.edgePadding, Math.max(0, next.start - last.end) / 2) : last.end;
  return { id, start, end, reason, prePadded: true };
}

const SENTENCE_GAP = 0.8;
const TERMINATOR = /[.?!।][)\]}"'”’»]*$/;

export function buildSentences(words: Word[]): Sentence[] {
  const out: Sentence[] = [];
  let cur: Word[] = [];
  const flush = () => {
    if (cur.length === 0) return;
    out.push({
      id: `s${out.length}`,
      wordIds: cur.map((w) => w.id),
      start: cur[0]!.start,
      end: cur[cur.length - 1]!.end,
      text: cur.map((w) => w.text.trim()).join(' ').trim(),
    });
    cur = [];
  };
  words.forEach((w, i) => {
    cur.push(w);
    const next = words[i + 1];
    if (!next || TERMINATOR.test(w.text.trim()) || next.start - w.end > SENTENCE_GAP) flush();
  });
  return out;
}
