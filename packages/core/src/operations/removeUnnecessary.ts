import { z } from 'zod';
import type { Operation } from '../ports';
import { DEFAULT_PACING, type Removal } from '../types';
import { wordSpanRemoval } from '../words';
import { UNNECESSARY_SYSTEM, unnecessaryPrompt } from './prompts';
import { assertTranscriptFitsOneRequest } from './requestSize';

const paramsSchema = z.object({ aggressiveness: z.enum(['light', 'medium', 'strong']), guidance: z.string() });
export type RemoveUnnecessaryParams = z.infer<typeof paramsSchema>;
const responseSchema = z.object({
  cuts: z.array(z.object({ fromWordId: z.string(), toWordId: z.string(), reason: z.string() })),
});

export const removeUnnecessary: Operation<RemoveUnnecessaryParams> = {
  type: 'remove-unnecessary',
  label: 'Remove unnecessary words',
  description: 'Uses Claude to cut false starts, tangents and other unnecessary speech.',
  version: 2, // 2: content-stable removal ids
  paramsSchema,
  defaultParams: { aggressiveness: 'light', guidance: '' },
  requires: ['transcript'],
  aiCapable: true,
  async run(ctx, params) {
    const { words } = ctx.analysis('transcript');
    if (words.length === 0) return {};
    assertTranscriptFitsOneRequest(words);
    const res = await ctx.ai.structured({
      system: UNNECESSARY_SYSTEM,
      prompt: unnecessaryPrompt(words, params.aggressiveness, params.guidance),
      schema: responseSchema,
    });
    const idx = new Map(words.map((w, i) => [w.id, i]));
    const spans: { from: number; to: number; reasons: string[] }[] = [];
    for (const c of res.cuts) {
      const a = idx.get(c.fromWordId);
      const b = idx.get(c.toWordId);
      if (a === undefined || b === undefined) {
        ctx.log.warn(`remove-unnecessary: dropped cut with unknown word id (${c.fromWordId}..${c.toWordId})`);
        continue;
      }
      spans.push({ from: Math.min(a, b), to: Math.max(a, b), reasons: [c.reason] });
    }
    spans.sort((x, y) => x.from - y.from || x.to - y.to);
    const merged: typeof spans = [];
    for (const s of spans) {
      const last = merged[merged.length - 1];
      if (last && s.from <= last.to + 1) {
        last.to = Math.max(last.to, s.to);
        last.reasons.push(...s.reasons);
      } else merged.push(s);
    }
    // Merged spans are disjoint, so from-to ids are unique.
    const removals: Removal[] = merged.map((s) => wordSpanRemoval(words, s.from, s.to, DEFAULT_PACING,
      [...new Set(s.reasons)].join('; '), `remove-unnecessary:${words[s.from]!.id}-${words[s.to]!.id}`));
    return { removals };
  },
};
