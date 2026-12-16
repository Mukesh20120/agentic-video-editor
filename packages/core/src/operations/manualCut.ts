import { z } from 'zod';
import type { Operation } from '../ports';
import { DEFAULT_PACING, type Removal } from '../types';
import { wordSpanRemoval } from '../words';

const paramsSchema = z.object({
  spans: z.array(z.object({ fromWordId: z.string(), toWordId: z.string() })),
});
export type ManualCutParams = z.infer<typeof paramsSchema>;

export const manualCut: Operation<ManualCutParams> = {
  type: 'manual-cut',
  label: 'Manual cuts',
  description: 'Removes the word ranges you selected in the transcript.',
  version: 1,
  paramsSchema,
  defaultParams: { spans: [] },
  requires: ['transcript'],
  aiCapable: false,
  async run(ctx, params) {
    const { words } = ctx.analysis('transcript');
    const removals: Removal[] = [];
    params.spans.forEach((span, n) => {
      const a = words.findIndex((w) => w.id === span.fromWordId);
      const b = words.findIndex((w) => w.id === span.toWordId);
      if (a < 0 || b < 0) {
        ctx.log.warn(`manual-cut: unknown word id in span ${n}, skipped`, span);
        return;
      }
      removals.push(wordSpanRemoval(words, Math.min(a, b), Math.max(a, b), DEFAULT_PACING, 'Manual cut', `manual-cut:${n}`));
    });
    return { removals };
  },
};
