import { z } from 'zod';
import type { Operation } from '../ports';
import type { CaptionStyle, CaptionWord } from '../types';

const paramsSchema = z.object({
  preset: z.enum(['clean', 'bold-highlight']),
  position: z.enum(['bottom', 'center']),
  maxWordsPerLine: z.number().int().min(1),
});

export const captions: Operation<CaptionStyle> = {
  type: 'captions',
  label: 'Captions',
  description: 'Burns word-timed captions from the transcript.',
  version: 1,
  paramsSchema,
  defaultParams: { preset: 'bold-highlight', position: 'bottom', maxWordsPerLine: 4 },
  requires: ['transcript'],
  aiCapable: false,
  async run(ctx, params) {
    const { words } = ctx.analysis('transcript');
    if (words.length === 0) return {};
    const out: CaptionWord[] = [];
    for (const w of words) {
      const text = w.text.trim();
      if (text) out.push({ wordId: w.id, text, start: w.start, end: w.end });
    }
    return { captions: { style: params, words: out } };
  },
};
