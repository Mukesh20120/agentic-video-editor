import { describe, expect, it } from 'vitest';
import silences from '../../test/fixtures/silences.json';
import transcriptEn from '../../test/fixtures/transcript-en.json';
import { FakeAiClient } from '../../test/fakeAi';
import { makeContext, makeProject } from '../../test/testContext';
import { compose } from '../compose';
import type { Operation } from '../ports';
import { buildSentences } from '../words';
import type { EditDelta, OperationInstance, Transcript, Word } from '../types';
import { manualCut, removeFillers, removeRetakes, removeSilence, removeUnnecessary } from './index';

const transcript = transcriptEn as Transcript;

function mk(texts: string[]): Transcript {
  const words: Word[] = texts.map((t, i) => ({ id: `w${i}`, text: ` ${t}`, start: i * 0.5, end: i * 0.5 + 0.4, confidence: 1 }));
  return { language: 'en', words, sentences: buildSentences(words) };
}

/** Effective removals (start..end) of one op instance after a restore override, via compose. */
function effective(type: string, result: EditDelta, restoredRemovalIds: string[]) {
  const inst: OperationInstance = {
    id: 'op', type, params: {}, enabled: true, order: 0, result,
    overrides: { restoredRemovalIds }, status: 'done',
  };
  return compose(makeProject({ durationSec: 100, operations: [inst] })).removals.map((r) => [r.start, r.end]);
}

const ids = (d: EditDelta) => (d.removals ?? []).map((r) => r.id);
const spanOf = (d: EditDelta, id: string) => d.removals!.filter((r) => r.id === id).map((r) => [r.start, r.end]);

describe('content-stable removal ids', () => {
  it('remove-fillers: a restored filler stays restored after the word list changes', async () => {
    const { ctx } = makeContext({ transcript });
    const before = await removeFillers.run(ctx, removeFillers.defaultParams);
    expect(ids(before)).toEqual(['remove-fillers:w1', 'remove-fillers:w5', 'remove-fillers:w7']);
    const youKnow = 'remove-fillers:w5';
    const after = await removeFillers.run(ctx, { words: [...removeFillers.defaultParams.words, 'so'] });
    expect(ids(after)).toEqual(['remove-fillers:w0', 'remove-fillers:w1', 'remove-fillers:w5', 'remove-fillers:w7']);
    expect(spanOf(after, youKnow)).toEqual(spanOf(before, youKnow));
    // "you know" (w5..w6, ~3.2..3.8) is still kept; the newly found "so" is cut
    const kept = effective('remove-fillers', after, [youKnow]);
    expect(kept.some(([s, e]) => s! < 3.8 && e! > 3.2)).toBe(false);
    expect(kept).toHaveLength(3);
  });

  it('remove-silence: a restored silence stays restored when the strength changes', async () => {
    const { ctx } = makeContext({ silences });
    const medium = await removeSilence.run(ctx, { strength: 'medium' });
    expect(ids(medium)).toEqual(['remove-silence:3.000']);
    const aggressive = await removeSilence.run(ctx, { strength: 'aggressive' });
    expect(ids(aggressive)).toEqual(['remove-silence:1.000', 'remove-silence:3.000', 'remove-silence:6.000']);
    const kept = effective('remove-silence', aggressive, ['remove-silence:3.000']);
    expect(kept).toHaveLength(2);
    expect(kept.some(([s, e]) => s! < 4 && e! > 3)).toBe(false);
  });

  it('remove-retakes: ids are sentence ids', async () => {
    const tr = mk(['So', 'today', 'we.', 'So', 'today', 'we', 'will', 'build.', 'It', 'works.']);
    const fake = new FakeAiClient(() => ({ groups: [{ sentenceIds: ['s0', 's1'], keepId: 's1', reason: 'r' }] }));
    const { ctx } = makeContext({ transcript: tr }, { ai: fake });
    expect(ids(await removeRetakes.run(ctx, {}))).toEqual(['remove-retakes:s0']);
  });

  it('remove-unnecessary: a restored cut stays restored when a new answer adds an earlier cut', async () => {
    const tr = mk(Array.from({ length: 12 }, (_, i) => `x${i}`));
    let cuts = [{ fromWordId: 'w6', toWordId: 'w8', reason: 'a' }];
    const fake = new FakeAiClient(() => ({ cuts }));
    const { ctx } = makeContext({ transcript: tr }, { ai: fake });
    const light = await removeUnnecessary.run(ctx, { aggressiveness: 'light', guidance: '' });
    expect(ids(light)).toEqual(['remove-unnecessary:w6-w8']);
    cuts = [{ fromWordId: 'w1', toWordId: 'w2', reason: 'b' }, ...cuts];
    const strong = await removeUnnecessary.run(ctx, { aggressiveness: 'strong', guidance: '' });
    expect(ids(strong)).toEqual(['remove-unnecessary:w1-w2', 'remove-unnecessary:w6-w8']);
    const kept = effective('remove-unnecessary', strong, ['remove-unnecessary:w6-w8']);
    expect(kept).toHaveLength(1);
    expect(kept[0]![1]).toBeLessThan(3);
  });

  it('manual-cut: ids name the span, in document order', async () => {
    const { ctx } = makeContext({ transcript });
    const d = await manualCut.run(ctx, { spans: [{ fromWordId: 'w4', toWordId: 'w2' }, { fromWordId: 'w7', toWordId: 'w7' }] });
    expect(ids(d)).toEqual(['manual-cut:w2-w4', 'manual-cut:w7-w7']);
  });
});

describe('removal ids are unique within an op', () => {
  const unique = (d: EditDelta) => new Set(ids(d)).size === ids(d).length;

  it('manual-cut: a span added twice (either orientation) yields one removal', async () => {
    const { ctx } = makeContext({ transcript });
    const d = await manualCut.run(ctx, { spans: [
      { fromWordId: 'w1', toWordId: 'w2' }, { fromWordId: 'w2', toWordId: 'w1' }, { fromWordId: 'w1', toWordId: 'w2' },
    ] });
    expect(ids(d)).toEqual(['manual-cut:w1-w2']);
  });

  it('remove-silence: silences whose starts round to the same millisecond get distinct ids', async () => {
    const { ctx } = makeContext({ silences: [{ start: 2.0001, end: 3 }, { start: 2.0002, end: 4 }] });
    const d = await removeSilence.run(ctx, { strength: 'aggressive' });
    expect(d.removals).toHaveLength(2);
    expect(unique(d)).toBe(true);
  });

  it('every removal op yields unique ids on the fixtures', async () => {
    const tr = mk(['um', 'um', 'So', 'today', 'we.', 'So', 'today', 'we.', 'um', 'uh', 'ok.']);
    const fake = new FakeAiClient((req) => (req.system.includes('retake')
      ? { groups: [{ sentenceIds: ['s0', 's1', 's2'], keepId: 's2', reason: 'r' }, { sentenceIds: ['s0', 's2'], keepId: 's2', reason: 'q' }] }
      : { cuts: [{ fromWordId: 'w0', toWordId: 'w1', reason: 'a' }, { fromWordId: 'w1', toWordId: 'w0', reason: 'b' }, { fromWordId: 'w8', toWordId: 'w9', reason: 'c' }] }));
    const { ctx } = makeContext({ transcript: tr, silences: [...silences, { start: 7, end: 9 }] }, { ai: fake });
    const runs: [Operation<any>, unknown][] = [
      [removeFillers, removeFillers.defaultParams],
      [removeSilence, { strength: 'aggressive' }],
      [removeRetakes, {}],
      [removeUnnecessary, removeUnnecessary.defaultParams],
      [manualCut, { spans: [{ fromWordId: 'w0', toWordId: 'w1' }, { fromWordId: 'w1', toWordId: 'w0' }, { fromWordId: 'w3', toWordId: 'w3' }] }],
    ];
    for (const [op, params] of runs) {
      const d = await op.run(ctx, params);
      expect(d.removals!.length, op.type).toBeGreaterThan(0);
      expect(unique(d), op.type).toBe(true);
      expect(ids(d).every((id) => id.startsWith(`${op.type}:`)), op.type).toBe(true);
    }
  });
});
