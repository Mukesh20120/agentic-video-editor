import { z } from 'zod';
import type { Operation } from '../ports';
import type { Removal } from '../types';

const paramsSchema = z.object({ strength: z.enum(['light', 'medium', 'aggressive']) });
export type RemoveSilenceParams = z.infer<typeof paramsSchema>;

/** minLength: shortest silence removed. pause: natural pause left in place. */
const STRENGTH = {
  light: { minLength: 1.0, pause: 0.4 },
  medium: { minLength: 0.6, pause: 0.25 },
  aggressive: { minLength: 0.35, pause: 0.15 },
} as const;
const EPS = 1e-9;

export const removeSilence: Operation<RemoveSilenceParams> = {
  type: 'remove-silence',
  label: 'Remove silences',
  description: 'Cuts long silent gaps, leaving a short natural pause.',
  version: 1,
  paramsSchema,
  defaultParams: { strength: 'medium' },
  requires: ['silences'],
  aiCapable: false,
  async run(ctx, params) {
    const { minLength, pause } = STRENGTH[params.strength];
    const removals: Removal[] = [];
    for (const s of ctx.analysis('silences')) {
      if (s.end - s.start < minLength - EPS) continue;
      removals.push({
        id: `remove-silence:${removals.length}`,
        start: s.start + pause / 2,
        end: s.end - pause / 2,
        reason: `Silence ${(s.end - s.start).toFixed(2)}s`,
      });
    }
    return { removals };
  },
};
