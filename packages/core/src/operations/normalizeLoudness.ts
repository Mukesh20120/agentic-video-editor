import { z } from 'zod';
import type { Operation } from '../ports';

const paramsSchema = z.object({ targetLufs: z.number() });
export type NormalizeLoudnessParams = z.infer<typeof paramsSchema>;

export const normalizeLoudness: Operation<NormalizeLoudnessParams> = {
  type: 'normalize-loudness',
  label: 'Normalize loudness',
  description: 'Evens out the audio level to a target loudness at export.',
  version: 1,
  paramsSchema,
  defaultParams: { targetLufs: -14 },
  requires: [],
  aiCapable: false,
  async run(_ctx, params) {
    return { audio: [{ kind: 'loudnorm', targetLufs: params.targetLufs, truePeak: -1.5, lra: 11 }] };
  },
};
