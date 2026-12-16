import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildSentences, type Language, type Transcriber, type TranscribeOptions, type Transcript, type Word } from '@ave/core';

export class TranscriberUnavailableError extends Error {
  constructor(detail: string) {
    super(`${detail}. Run \`npm run setup:whisper\` to build whisper.cpp and download the model.`);
    this.name = 'TranscriberUnavailableError';
  }
}

export class TranscriberError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TranscriberError';
  }
}

interface WhisperEntry {
  text?: string;
  offsets?: { from: number; to: number };
  tokens?: { p?: number }[];
}

const FILLER_PROMPT = 'Umm, uh, so, hmm, you know, I mean.';
const abortError = () => Object.assign(new Error('Aborted'), { name: 'AbortError' });

export function parseWhisperJson(json: unknown, language: Language): Transcript {
  const entries = ((json as { transcription?: WhisperEntry[] }).transcription ?? []);
  const words: Word[] = [];
  for (const e of entries) {
    const text = (e.text ?? '').trim();
    if (!text || !e.offsets) continue;
    const ps = (e.tokens ?? []).map((t) => t.p).filter((p): p is number => typeof p === 'number');
    words.push({
      id: `w${words.length}`,
      text,
      start: e.offsets.from / 1000,
      end: e.offsets.to / 1000,
      confidence: ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : 1,
    });
  }
  return { language, words, sentences: buildSentences(words) };
}

export interface WhisperOptions { binPath: string; modelsDir: string; model?: string }

async function exists(p: string): Promise<boolean> {
  try { await fs.access(p); return true; } catch { return false; }
}

export class WhisperCppTranscriber implements Transcriber {
  private readonly model: string;
  constructor(private readonly opts: WhisperOptions) {
    this.model = opts.model ?? 'small.en';
  }

  async transcribe(wavPath: string, { language, signal, onProgress }: TranscribeOptions): Promise<Transcript> {
    if (language !== 'en') throw new TranscriberError('Only English is supported in this version');
    const modelPath = path.join(this.opts.modelsDir, `ggml-${this.model}.bin`);
    if (!(await exists(this.opts.binPath))) throw new TranscriberUnavailableError(`whisper-cli not found at ${this.opts.binPath}`);
    if (!(await exists(modelPath))) throw new TranscriberUnavailableError(`Whisper model not found at ${modelPath}`);
    if (signal.aborted) throw abortError();

    const tmpBase = path.join(os.tmpdir(), `ave-whisper-${randomBytes(6).toString('hex')}`);
    const args = [
      '-m', modelPath, '-f', wavPath, '-l', 'en', '-ml', '1', '-sow', '-oj', '-of', tmpBase,
      '--prompt', FILLER_PROMPT, '-t', String(os.availableParallelism()), '-pp',
    ];
    try {
      await this.run(args, signal, onProgress);
      let raw: string;
      try {
        raw = await fs.readFile(`${tmpBase}.json`, 'utf8');
      } catch {
        throw new TranscriberError('whisper-cli produced no output file');
      }
      return parseWhisperJson(JSON.parse(raw), 'en');
    } finally {
      await fs.rm(`${tmpBase}.json`, { force: true });
    }
  }

  private run(args: string[], signal: AbortSignal, onProgress: (pct: number) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.opts.binPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
      let aborted = false;
      let tail = '';
      let last = -1;
      const onAbort = () => { aborted = true; child.kill('SIGKILL'); };
      signal.addEventListener('abort', onAbort, { once: true });
      const done = () => signal.removeEventListener('abort', onAbort);
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (d: string) => {
        tail = (tail + d).slice(-8192);
        for (const m of d.matchAll(/progress\s*=\s*(\d+)%/g)) {
          const pct = Number(m[1]);
          if (pct !== last) { last = pct; onProgress(pct); }
        }
      });
      child.on('error', (e) => { done(); reject(new TranscriberUnavailableError(`Cannot run whisper-cli (${e.message})`)); });
      child.on('close', (code) => {
        done();
        if (aborted) return reject(abortError());
        if (code !== 0) return reject(new TranscriberError(`whisper-cli exited with code ${code}\n${tail.slice(-1000)}`));
        resolve();
      });
    });
  }
}
