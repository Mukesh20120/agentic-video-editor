import fs from 'node:fs/promises';
import path from 'node:path';
import type { Analyzer, TimeRange } from '@ave/core';
import { runFfmpeg } from './ffmpeg';
import { probe } from './probe';

export const probeAnalyzer: Analyzer<'probe'> = {
  key: 'probe',
  dependsOn: [],
  run: ({ projectDir }) => probe(path.join(projectDir, 'source.mp4')),
};

export const audioAnalyzer: Analyzer<'audio'> = {
  key: 'audio',
  dependsOn: [],
  async run({ projectDir, signal, onProgress }) {
    const dir = path.join(projectDir, 'analysis');
    await fs.mkdir(dir, { recursive: true });
    const wavPath = path.join(dir, 'audio.wav');
    const tmp = path.join(dir, 'audio.tmp.wav');
    const src = path.join(projectDir, 'source.mp4');
    try {
      const { durationSec } = await probe(src);
      await runFfmpeg(['-y', '-i', src, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'wav', tmp],
        { signal, durationSec, onProgress });
      await fs.rename(tmp, wavPath);
    } catch (e) {
      await fs.rm(tmp, { force: true });
      throw e;
    }
    return { wavPath };
  },
};

export function parseSilences(stderr: string, durationSec: number): TimeRange[] {
  const out: TimeRange[] = [];
  let open: number | undefined;
  for (const line of stderr.split('\n')) {
    const s = /silence_start:\s*(-?[\d.]+)/.exec(line);
    if (s) { open = Math.max(0, Number(s[1])); continue; }
    const e = /silence_end:\s*(-?[\d.]+)/.exec(line);
    if (e && open !== undefined) { out.push({ start: open, end: Number(e[1]) }); open = undefined; }
  }
  if (open !== undefined && durationSec > open) out.push({ start: open, end: durationSec });
  return out;
}

export const silencesAnalyzer: Analyzer<'silences'> = {
  key: 'silences',
  dependsOn: ['audio', 'probe'],
  async run({ get, signal, onProgress }) {
    const { wavPath } = get('audio');
    const { durationSec } = get('probe');
    const { stderr } = await runFfmpeg(
      ['-i', wavPath, '-af', 'silencedetect=noise=-35dB:d=0.3', '-f', 'null', '-'],
      { signal, durationSec, onProgress },
    );
    return parseSilences(stderr, durationSec);
  },
};
