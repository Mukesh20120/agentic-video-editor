import { z } from 'zod';
import type { Operation } from '../ports';
import { DEFAULT_PACING, type Removal } from '../types';
import { wordSpanRemoval } from '../words';
import { EN_FILLERS } from './fillers';

const paramsSchema = z.object({ words: z.array(z.string()) });
export type RemoveFillersParams = z.infer<typeof paramsSchema>;

const norm = (s: string) => s.toLowerCase().replace(/^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu, '');

export const removeFillers: Operation<RemoveFillersParams> = {
  type: 'remove-fillers',
  label: 'Remove filler words',
  description: 'Cuts filler words and phrases such as "um" and "you know".',
  version: 2, // 2: content-stable removal ids
  paramsSchema,
  defaultParams: { words: EN_FILLERS },
  requires: ['transcript'],
  aiCapable: false,
  async run(ctx, params) {
    const { words } = ctx.analysis('transcript');
    const phrases = params.words.map((p) => p.split(/\s+/).map(norm).filter(Boolean))
      .filter((p) => p.length > 0)
      .sort((a, b) => b.length - a.length);
    const tokens = words.map((w) => norm(w.text));
    const removals: Removal[] = [];
    for (let i = 0; i < words.length; ) {
      const hit = phrases.find((p) => p.every((t, k) => tokens[i + k] === t));
      if (!hit) { i++; continue; }
      const to = i + hit.length - 1;
      removals.push(wordSpanRemoval(words, i, to, DEFAULT_PACING, `Filler: "${hit.join(' ')}"`, `remove-fillers:${words[i]!.id}`));
      i = to + 1;
    }
    return { removals };
  },
};
