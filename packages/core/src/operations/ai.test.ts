import { describe, expect, it } from 'vitest';
import { FakeAiClient } from '../../test/fakeAi';
import { makeContext } from '../../test/testContext';
import { buildSentences } from '../words';
import type { Transcript, Word } from '../types';
import { captions, createDefaultRegistry, removeRetakes, removeUnnecessary } from './index';

function mk(texts: string[]): Transcript {
  const words: Word[] = texts.map((t, i) => ({ id: `w${i}`, text: ` ${t}`, start: i * 0.5, end: i * 0.5 + 0.4, confidence: 1 }));
  return { language: 'en', words, sentences: buildSentences(words) };
}
const empty: Transcript = { language: 'en', words: [], sentences: [] };
const tr = mk(['So', 'today', 'we.', 'So', 'today', 'we', 'will', 'build.', 'It', 'works.']);

describe('remove-retakes', () => {
  it('removes non-kept sentences; unknown ids warn', async () => {
    const fake = new FakeAiClient(() => ({ groups: [{ sentenceIds: ['s0', 's1', 's99'], keepId: 's1', reason: 'restart' }] }));
    const { ctx, warnings } = makeContext({ transcript: tr }, { ai: fake });
    const d = await removeRetakes.run(ctx, {});
    expect(d.removals).toHaveLength(1);
    expect(d.removals![0]!.id).toBe('remove-retakes:s0');
    expect(d.removals![0]!.reason).toBe('Retake: restart');
    expect(d.removals![0]!.start).toBeCloseTo(0, 9);
    expect(d.removals![0]!.end).toBeGreaterThan(1.3);
    expect(d.removals![0]!.end).toBeLessThan(1.5);
    expect(warnings.length).toBeGreaterThan(0);
    expect(fake.calls[0]!.prompt).toContain('s0: So today we.');
    expect(/\d+\.\d+/.test(fake.calls[0]!.prompt)).toBe(false);
    // the id list comes before the instructions, so they must not point "below"
    expect(fake.calls[0]!.prompt).not.toMatch(/below/);
    expect(fake.calls[0]!.prompt.indexOf('s0:')).toBeLessThan(fake.calls[0]!.prompt.indexOf('Use only ids'));
  });
  it('drops a group whose keepId is not in sentenceIds', async () => {
    const fake = new FakeAiClient(() => ({ groups: [{ sentenceIds: ['s0', 's1'], keepId: 's2', reason: 'x' }] }));
    const { ctx } = makeContext({ transcript: tr }, { ai: fake });
    expect((await removeRetakes.run(ctx, {})).removals ?? []).toHaveLength(0);
  });
  it('drops a group whose keepId is invented', async () => {
    const fake = new FakeAiClient(() => ({ groups: [{ sentenceIds: ['s0', 's1', 's99'], keepId: 's99', reason: 'x' }] }));
    const { ctx, warnings } = makeContext({ transcript: tr }, { ai: fake });
    expect((await removeRetakes.run(ctx, {})).removals ?? []).toHaveLength(0);
    expect(warnings.length).toBeGreaterThan(0);
  });
  it('never removes a sentence that is the keepId of another group', async () => {
    const fake = new FakeAiClient(() => ({ groups: [
      { sentenceIds: ['s0', 's1'], keepId: 's0', reason: 'a' },
      { sentenceIds: ['s1', 's2'], keepId: 's1', reason: 'b' }] }));
    const { ctx } = makeContext({ transcript: tr }, { ai: fake });
    const d = await removeRetakes.run(ctx, {});
    expect(d.removals).toHaveLength(1);
    expect(d.removals![0]!.reason).toBe('Retake: b');
    expect(d.removals![0]!.start).toBeGreaterThan(2);
  });
});

describe('remove-unnecessary', () => {
  const t = mk(Array.from({ length: 12 }, (_, i) => `x${i}`));
  it('merges overlapping cuts into one removal', async () => {
    const fake = new FakeAiClient(() => ({ cuts: [
      { fromWordId: 'w3', toWordId: 'w6', reason: 'a' }, { fromWordId: 'w5', toWordId: 'w8', reason: 'b' }] }));
    const { ctx } = makeContext({ transcript: t }, { ai: fake });
    const d = await removeUnnecessary.run(ctx, { aggressiveness: 'medium', guidance: 'cut tangents' });
    expect(d.removals).toHaveLength(1);
    expect(d.removals![0]!.id).toBe('remove-unnecessary:w3-w8');
    expect(fake.calls[0]!.prompt).toContain('w3 x3');
    expect(fake.calls[0]!.prompt + fake.calls[0]!.system).toContain('cut tangents');
    expect(fake.calls[0]!.prompt + fake.calls[0]!.system).toContain('medium');
    expect(/\d+\.\d+/.test(fake.calls[0]!.prompt)).toBe(false);
    expect(fake.calls[0]!.prompt).not.toMatch(/below/);
    expect(fake.calls[0]!.prompt.indexOf('w3 x3')).toBeLessThan(fake.calls[0]!.prompt.indexOf('Use only ids'));
  });
  it('normalizes reversed ranges and drops unknown ids with a warning', async () => {
    const fake = new FakeAiClient(() => ({ cuts: [
      { fromWordId: 'w6', toWordId: 'w3', reason: 'a' }, { fromWordId: 'w1', toWordId: 'w99', reason: 'b' }] }));
    const { ctx, warnings } = makeContext({ transcript: t }, { ai: fake });
    const d = await removeUnnecessary.run(ctx, removeUnnecessary.defaultParams);
    expect(d.removals).toHaveLength(1);
    expect(d.removals![0]!.start).toBeLessThan(d.removals![0]!.end);
    expect(warnings.length).toBe(1);
  });
});

describe('AI operation contract', () => {
  it('empty transcript returns {} without calling ai', async () => {
    const fake = new FakeAiClient(() => ({ groups: [], cuts: [] }));
    const { ctx } = makeContext({ transcript: empty }, { ai: fake });
    expect(await removeRetakes.run(ctx, {})).toEqual({});
    expect(await removeUnnecessary.run(ctx, removeUnnecessary.defaultParams)).toEqual({});
    expect(await captions.run(ctx, captions.defaultParams)).toEqual({});
    expect(fake.calls).toHaveLength(0);
  });
  it('ai errors propagate unchanged', async () => {
    const fake = new FakeAiClient(() => { throw new Error('401 invalid token'); });
    const { ctx } = makeContext({ transcript: tr }, { ai: fake });
    await expect(removeRetakes.run(ctx, {})).rejects.toThrow('401 invalid token');
    await expect(removeUnnecessary.run(ctx, removeUnnecessary.defaultParams)).rejects.toThrow('401 invalid token');
  });
  it('registry has 7 operations', () => {
    expect(createDefaultRegistry().list().length).toBe(7);
  });
});

describe('single-request size guard (~2 hours)', () => {
  const TOO_LONG = /too long for one Claude request/;
  const long = (n: number, step: number): Transcript => {
    const words: Word[] = Array.from({ length: n }, (_, i) => ({ id: `w${i}`, text: i % 10 === 9 ? ' end.' : ' x', start: i * step, end: i * step + step / 2, confidence: 1 }));
    return { language: 'en', words, sentences: buildSentences(words) };
  };
  const overDuration = long(2000, 3.7); // last word ends after 7200 s with few words
  const overWords = long(25001, 0.1); // ~42 minutes, but more than 25,000 words
  const justUnder = long(2000, 3.5); // last word ends at ~6998 s

  for (const [name, run] of [
    ['remove-retakes', (ctx: Parameters<typeof removeRetakes.run>[0]) => removeRetakes.run(ctx, {})],
    ['remove-unnecessary', (ctx: Parameters<typeof removeRetakes.run>[0]) => removeUnnecessary.run(ctx, removeUnnecessary.defaultParams)],
  ] as const) {
    it(`${name} fails clearly above ~2 hours or 25,000 words without calling Claude`, async () => {
      for (const t of [overDuration, overWords]) {
        const fake = new FakeAiClient(() => ({ groups: [], cuts: [] }));
        const { ctx } = makeContext({ transcript: t }, { ai: fake });
        await expect(run(ctx)).rejects.toThrow(TOO_LONG);
        expect(fake.calls).toHaveLength(0);
      }
      const fake = new FakeAiClient(() => ({ groups: [], cuts: [] }));
      const { ctx } = makeContext({ transcript: justUnder }, { ai: fake });
      await run(ctx);
      expect(fake.calls).toHaveLength(1);
    });
  }
});

describe('captions', () => {
  it('emits trimmed words with ids and timing, skipping blanks; never calls ai', async () => {
    const t = mk(['Hello', ' ', 'world.']);
    const fake = new FakeAiClient(() => ({}));
    const { ctx } = makeContext({ transcript: t }, { ai: fake });
    const d = await captions.run(ctx, captions.defaultParams);
    expect(d.captions!.style).toEqual({ preset: 'bold-highlight', position: 'bottom', maxWordsPerLine: 4 });
    expect(d.captions!.words).toEqual([
      { wordId: 'w0', text: 'Hello', start: 0, end: 0.4 },
      { wordId: 'w2', text: 'world.', start: 1, end: 1.4 },
    ]);
    expect(fake.calls).toHaveLength(0);
    expect(captions.aiCapable).toBe(false);
  });
});
