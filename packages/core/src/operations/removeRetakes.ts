import { z } from 'zod';
import type { Operation } from '../ports';
import { DEFAULT_PACING, type Removal } from '../types';
import { wordSpanRemoval } from '../words';
import { RETAKES_SYSTEM, retakesPrompt } from './prompts';
import { assertTranscriptFitsOneRequest } from './requestSize';

const paramsSchema = z.object({});
const responseSchema = z.object({
  groups: z.array(z.object({ sentenceIds: z.array(z.string()), keepId: z.string(), reason: z.string() })),
});

export const removeRetakes: Operation<Record<string, never>> = {
  type: 'remove-retakes',
  label: 'Remove retakes',
  description: 'Uses Claude to find repeated takes of a sentence and keeps the best one.',
  version: 2, // 2: content-stable removal ids
  paramsSchema: paramsSchema as unknown as Operation<Record<string, never>>['paramsSchema'],
  defaultParams: {},
  requires: ['transcript'],
  aiCapable: true,
  async run(ctx) {
    const { words, sentences } = ctx.analysis('transcript');
    if (words.length === 0 || sentences.length === 0) return {};
    assertTranscriptFitsOneRequest(words);
    const res = await ctx.ai.structured({
      system: RETAKES_SYSTEM, prompt: retakesPrompt(sentences), schema: responseSchema,
    });
    const byId = new Map(sentences.map((s) => [s.id, s]));
    const idx = new Map(words.map((w, i) => [w.id, i]));
    const removed = new Set<string>();
    const removals: Removal[] = [];
    const groups = res.groups.filter((g) => {
      if (!byId.has(g.keepId) || !g.sentenceIds.includes(g.keepId)) {
        ctx.log.warn(`remove-retakes: dropped group, keepId ${g.keepId} is not a real sentence in its sentenceIds`);
        return false;
      }
      return true;
    });
    const kept = new Set(groups.map((g) => g.keepId));
    for (const g of groups) {
      for (const sid of g.sentenceIds) {
        if (kept.has(sid) || removed.has(sid)) continue;
        const s = byId.get(sid);
        const from = s && idx.get(s.wordIds[0]!);
        const to = s && idx.get(s.wordIds[s.wordIds.length - 1]!);
        if (!s || from === undefined || to === undefined) {
          ctx.log.warn(`remove-retakes: unknown sentence id ${sid}`);
          continue;
        }
        removed.add(sid);
        removals.push(wordSpanRemoval(words, from, to, DEFAULT_PACING, `Retake: ${g.reason}`, `remove-retakes:${sid}`));
      }
    }
    return { removals };
  },
};
