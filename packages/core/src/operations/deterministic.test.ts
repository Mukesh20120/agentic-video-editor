import { describe, expect, it } from 'vitest';
import silences from '../../test/fixtures/silences.json';
import transcriptEn from '../../test/fixtures/transcript-en.json';
import { makeContext } from '../../test/testContext';
import type { Transcript } from '../types';
import { createDefaultRegistry, manualCut, normalizeLoudness, removeFillers, removeSilence } from './index';

const transcript = transcriptEn as Transcript;

describe('remove-silence', () => {
  it('medium keeps only silences >= 0.6s, trimmed by pause/2', async () => {
    const { ctx } = makeContext({ silences });
    const d = await removeSilence.run(ctx, { strength: 'medium' });
    expect(d.removals).toHaveLength(1);
    expect(d.removals![0]!.start).toBeCloseTo(3.125, 9);
    expect(d.removals![0]!.end).toBeCloseTo(3.875, 9);
    expect(d.removals![0]).toMatchObject({ id: 'remove-silence:3.000' });
    expect(d.removals![0]!.prePadded).toBeFalsy();
  });
  it('aggressive also includes the short silence', async () => {
    const { ctx } = makeContext({ silences });
    const d = await removeSilence.run(ctx, { strength: 'aggressive' });
    expect(d.removals!.map((r) => r.id)).toEqual(['remove-silence:1.000', 'remove-silence:3.000', 'remove-silence:6.000']);
    expect(d.removals![2]!.start).toBeCloseTo(6.075, 9);
    expect(d.removals![2]!.end).toBeCloseTo(6.285, 9);
  });
  it('treats exact min length as qualifying', async () => {
    const { ctx } = makeContext({ silences: [{ start: 0.1, end: 0.7 }] });
    const d = await removeSilence.run(ctx, { strength: 'medium' });
    expect(d.removals).toHaveLength(1);
  });
});

describe('remove-fillers', () => {
  it('removes "um", "you know" and "uh" but not "umbrella"', async () => {
    const { ctx } = makeContext({ transcript });
    const d = await removeFillers.run(ctx, removeFillers.defaultParams);
    expect(d.removals!.map((r) => r.id)).toEqual(['remove-fillers:w1', 'remove-fillers:w5', 'remove-fillers:w7']);
    expect(d.removals!.map((r) => r.reason)).toEqual(['Filler: "um"', 'Filler: "you know"', 'Filler: "uh"']);
    expect(d.removals!.every((r) => r.prePadded)).toBe(true);
    // "you know" spans w5..w6
    expect(d.removals![1]!.start).toBeGreaterThan(2.6);
    expect(d.removals![1]!.end).toBeLessThan(4.5);
    // umbrella (1.8..2.3) is not covered
    expect(d.removals!.some((r) => r.start < 2.3 && r.end > 1.8)).toBe(false);
  });
  it('honours custom words, case-insensitively', async () => {
    const { ctx } = makeContext({ transcript });
    const d = await removeFillers.run(ctx, { words: ['SO'] });
    expect(d.removals).toHaveLength(1);
    expect(d.removals![0]!.reason).toBe('Filler: "so"');
  });
  it('prefers the longest phrase and does not reuse words', async () => {
    const { ctx } = makeContext({ transcript });
    const d = await removeFillers.run(ctx, { words: ['you', 'you know', 'know'] });
    expect(d.removals).toHaveLength(1);
    expect(d.removals![0]!.reason).toBe('Filler: "you know"');
  });
});

describe('manual-cut', () => {
  it('cuts a span of words', async () => {
    const { ctx, warnings } = makeContext({ transcript });
    const d = await manualCut.run(ctx, { spans: [{ fromWordId: 'w1', toWordId: 'w2' }] });
    expect(d.removals).toHaveLength(1);
    expect(d.removals![0]).toMatchObject({ id: 'manual-cut:w1-w2', reason: 'Manual cut', prePadded: true });
    expect(warnings).toHaveLength(0);
  });
  it('normalizes reversed spans', async () => {
    const { ctx } = makeContext({ transcript });
    const a = await manualCut.run(ctx, { spans: [{ fromWordId: 'w2', toWordId: 'w1' }] });
    const b = await manualCut.run(ctx, { spans: [{ fromWordId: 'w1', toWordId: 'w2' }] });
    expect(a.removals).toEqual(b.removals);
  });
  it('skips unknown ids with one warning and keeps stable ids', async () => {
    const { ctx, warnings } = makeContext({ transcript });
    const d = await manualCut.run(ctx, {
      spans: [{ fromWordId: 'nope', toWordId: 'w1' }, { fromWordId: 'w1', toWordId: 'w1' }],
    });
    expect(d.removals!.map((r) => r.id)).toEqual(['manual-cut:w1-w1']);
    expect(warnings).toHaveLength(1);
  });
  it('yields no removals for the default params', async () => {
    const { ctx } = makeContext({ transcript });
    expect((await manualCut.run(ctx, manualCut.defaultParams)).removals).toEqual([]);
  });
});

describe('normalize-loudness', () => {
  it('defaults to -14 LUFS', async () => {
    const { ctx } = makeContext();
    expect(normalizeLoudness.defaultParams).toEqual({ targetLufs: -14 });
    const d = await normalizeLoudness.run(ctx, normalizeLoudness.defaultParams);
    expect(d.audio).toEqual([{ kind: 'loudnorm', targetLufs: -14, truePeak: -1.5, lra: 11 }]);
  });
  it('bounds targetLufs to -70..-5 LUFS', () => {
    const ok = (targetLufs: number) => normalizeLoudness.paramsSchema.safeParse({ targetLufs }).success;
    expect([-70, -23, -14, -5].map(ok)).toEqual([true, true, true, true]);
    expect([-70.1, -100, -4.9, 0, 3].map(ok)).toEqual([false, false, false, false, false]);
  });
});

describe('createDefaultRegistry', () => {
  it('registers all seven; only retakes and unnecessary are ai-capable', () => {
    const ops = createDefaultRegistry().list();
    expect(ops.map((o) => o.type).sort()).toEqual([
      'captions', 'manual-cut', 'normalize-loudness', 'remove-fillers', 'remove-retakes', 'remove-silence', 'remove-unnecessary',
    ]);
    expect(ops.filter((o) => o.aiCapable).map((o) => o.type).sort()).toEqual(['remove-retakes', 'remove-unnecessary']);
    // removal ops are at version 2 (content-stable removal ids)
    expect(Object.fromEntries(ops.map((o) => [o.type, o.version]))).toEqual({
      'remove-silence': 2, 'remove-fillers': 2, 'manual-cut': 2, 'normalize-loudness': 1,
      'remove-retakes': 2, 'remove-unnecessary': 2, captions: 1,
    });
  });
});
