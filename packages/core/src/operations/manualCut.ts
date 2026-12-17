import { z } from 'zod';
import type { Operation } from '../ports';
import { DEFAULT_PACING, type Removal } from '../types';
import { wordSpanRemoval } from '../words';

const paramsSchema = z.object({
  spans: z.array(z.object({ fromWordId: z.string(), toWordId: z.string() })),
});
export type ManualCutParams = z.infer<typeof paramsSchema>;

/** Removal id of the span from..to (word ids in document order). */
export const manualCutRemovalId = (fromWordId: string, toWordId: string) => `manual-cut:${fromWordId}-${toWordId}`;

export const manualCut: Operation<ManualCutParams> = {
  type: 'manual-cut',
  label: 'Manual cuts',
  description: 'Removes the word ranges you selected in the transcript.',
  version: 2, // 2: content-stable removal ids
  paramsSchema,
  defaultParams: { spans: [] },
  requires: ['transcript'],
  aiCapable: false,
  async run(ctx, params) {
    const { words } = ctx.analysis('transcript');
    const removals: Removal[] = [];
    const seen = new Set<string>();
    params.spans.forEach((span, n) => {
      const a = words.findIndex((w) => w.id === span.fromWordId);
      const b = words.findIndex((w) => w.id === span.toWordId);
      if (a < 0 || b < 0) {
        ctx.log.warn(`manual-cut: unknown word id in span ${n}, skipped`, span);
        return;
      }
      const [from, to] = [Math.min(a, b), Math.max(a, b)];
      const id = manualCutRemovalId(words[from]!.id, words[to]!.id);
      if (seen.has(id)) return; // the same span twice: identical removal
      seen.add(id);
      removals.push(wordSpanRemoval(words, from, to, DEFAULT_PACING, 'Manual cut', id));
    });
    return { removals };
  },
};
