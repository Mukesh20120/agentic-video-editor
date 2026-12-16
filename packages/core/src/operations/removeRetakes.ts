import { z } from 'zod';
import type { Operation } from '../ports';
import { DEFAULT_PACING, type Removal } from '../types';
import { wordSpanRemoval } from '../words';
import { RETAKES_SYSTEM, retakesPrompt } from './prompts';

const paramsSchema = z.object({});
const responseSchema = z.object({
  groups: z.array(z.object({ sentenceIds: z.array(z.string()), keepId: z.string(), reason: z.string() })),
});

export const removeRetakes: Operation<Record<string, never>> = {
  type: 'remove-retakes',
  label: 'Remove retakes',
  description: 'Uses Claude to find repeated takes of a sentence and keeps the best one.',
  version: 1,
  paramsSchema: paramsSchema as unknown as Operation<Record<string, never>>['paramsSchema'],
  defaultParams: {},
  requires: ['transcript'],
  aiCapable: true,
  async run(ctx) {
    const { words, sentences } = ctx.analysis('transcript');
    if (words.length === 0 || sentences.length === 0) return {};
    const res = await ctx.ai.structured({
      system: RETAKES_SYSTEM, prompt: retakesPrompt(sentences), schema: responseSchema,
    });
    const byId = new Map(sentences.map((s) => [s.id, s]));
    const idx = new Map(words.map((w, i) => [w.id, i]));
    const removed = new Set<string>();
    const removals: Removal[] = [];
    for (const g of res.groups) {
      if (!g.sentenceIds.includes(g.keepId)) {
        ctx.log.warn(`remove-retakes: dropped group, keepId ${g.keepId} not in its sentenceIds`);
        continue;
      }
      for (const sid of g.sentenceIds) {
        if (sid === g.keepId || removed.has(sid)) continue;
        const s = byId.get(sid);
        const from = s && idx.get(s.wordIds[0]!);
        const to = s && idx.get(s.wordIds[s.wordIds.length - 1]!);
        if (!s || from === undefined || to === undefined) {
          ctx.log.warn(`remove-retakes: unknown sentence id ${sid}`);
          continue;
        }
        removed.add(sid);
        removals.push(wordSpanRemoval(words, from, to, DEFAULT_PACING, `Retake: ${g.reason}`, `remove-retakes:${removals.length}`));
      }
    }
    return { removals };
  },
};
