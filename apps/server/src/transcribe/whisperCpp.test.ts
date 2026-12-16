import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config';
import { parseWhisperJson, TranscriberUnavailableError, WhisperCppTranscriber } from './whisperCpp';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(fs.readFileSync(path.join(here, '../../test/fixtures/whisper-sample.json'), 'utf8'));
const { binPath, modelsDir } = loadConfig().whisper;
const jfk = path.resolve(here, '../../../../vendor/whisper.cpp/samples/jfk.wav');
const haveWhisper = fs.existsSync(binPath) && fs.existsSync(path.join(modelsDir, 'ggml-small.en.bin')) && fs.existsSync(jfk);

describe('parseWhisperJson', () => {
  const t = parseWhisperJson(fixture, 'en');
  const nonEmpty = fixture.transcription.filter((e: { text: string }) => e.text.trim() !== '');

  it('skips empty entries and numbers ids from w0', () => {
    expect(fixture.transcription[0].text.trim()).toBe('');
    expect(t.words).toHaveLength(nonEmpty.length);
    expect(t.words.map((w) => w.id)).toEqual(nonEmpty.map((_: unknown, i: number) => `w${i}`));
    expect(t.language).toBe('en');
  });

  it('trims text, keeps punctuation, converts ms to seconds', () => {
    const first = nonEmpty[0];
    expect(t.words[0]!.text).toBe(first.text.trim());
    expect(t.words[0]!.start).toBeCloseTo(first.offsets.from / 1000, 6);
    expect(t.words[0]!.end).toBeCloseTo(first.offsets.to / 1000, 6);
    expect(t.words.some((w) => /[.,]$/.test(w.text))).toBe(true);
  });

  it('uses confidence 1 without tokens and the mean token p with them', () => {
    expect(t.words.every((w) => w.confidence === 1)).toBe(true);
    const withTokens = parseWhisperJson({
      transcription: [{ text: ' hi', offsets: { from: 0, to: 500 }, tokens: [{ p: 0.5 }, { p: 1 }] }],
    }, 'en');
    expect(withTokens.words[0]!.confidence).toBeCloseTo(0.75);
  });

  it('builds sentences', () => {
    expect(t.sentences.length).toBeGreaterThan(0);
    expect(t.sentences[0]!.wordIds[0]).toBe('w0');
  });
});

describe('WhisperCppTranscriber', () => {
  const opts = () => ({ language: 'en' as const, signal: new AbortController().signal, onProgress() {} });

  it('throws TranscriberUnavailableError for a missing binary, naming setup:whisper', async () => {
    const tr = new WhisperCppTranscriber({ binPath: '/nonexistent/whisper-cli', modelsDir });
    const err = await tr.transcribe('x.wav', opts()).catch((e) => e);
    expect(err).toBeInstanceOf(TranscriberUnavailableError);
    expect(err.message).toContain('npm run setup:whisper');
  });

  it('throws for a missing model', async () => {
    const tr = new WhisperCppTranscriber({ binPath: process.execPath, modelsDir: '/nonexistent' });
    await expect(tr.transcribe('x.wav', opts())).rejects.toBeInstanceOf(TranscriberUnavailableError);
  });

  it('rejects non-English', async () => {
    const tr = new WhisperCppTranscriber({ binPath, modelsDir });
    await expect(tr.transcribe('x.wav', { ...opts(), language: 'hinglish' })).rejects.toThrow(/English/);
  });

  it.skipIf(!haveWhisper)('transcribes jfk.wav with real whisper-cli', async () => {
    const tr = new WhisperCppTranscriber({ binPath, modelsDir });
    const pcts: number[] = [];
    const t = await tr.transcribe(jfk, { ...opts(), onProgress: (p) => pcts.push(p) });
    expect(t.words.length).toBeGreaterThanOrEqual(15);
    expect(t.words.map((w) => w.text).join(' ').toLowerCase()).toContain('country');
    expect(pcts.length).toBeGreaterThan(0);
  }, 120_000);

  it.skipIf(!haveWhisper)('aborts a running transcription', async () => {
    const tr = new WhisperCppTranscriber({ binPath, modelsDir });
    const ac = new AbortController();
    const p = tr.transcribe(jfk, { language: 'en', signal: ac.signal, onProgress() {} });
    setTimeout(() => ac.abort(), 200);
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
  }, 60_000);
});
