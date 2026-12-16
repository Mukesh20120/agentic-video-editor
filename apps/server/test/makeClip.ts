import { spawn } from 'node:child_process';
import { ffmpegBin } from '../src/media/ffmpeg';

export interface ClipSegment { tone: number; silence: number }
export interface MakeClipOpts { audio?: boolean; audioStreams?: number; size?: string }

/** Generates a 320x240 @30fps test clip: tone/silence segments are concatenated per audio stream. */
export async function makeClip(path: string, pattern: ClipSegment[], opts: MakeClipOpts = {}): Promise<void> {
  const total = pattern.reduce((s, p) => s + p.tone + p.silence, 0);
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc=size=${opts.size ?? '320x240'}:rate=30:duration=${total}`];
  const nAudio = opts.audio === false ? 0 : opts.audioStreams ?? 1;
  const parts: string[] = [];
  for (const p of pattern) {
    if (p.tone > 0) parts.push(`sine=frequency=440:sample_rate=48000:duration=${p.tone}`);
    if (p.silence > 0) parts.push(`anullsrc=r=48000:cl=mono:d=${p.silence}`);
  }
  for (let i = 0; i < nAudio; i++) {
    const inputs = parts.flatMap((p) => ['-f', 'lavfi', '-i', p]);
    args.push(...inputs);
  }
  // Each audio stream concatenates its own copy of the parts (inputs 1..)
  const filters: string[] = [];
  for (let s = 0; s < nAudio; s++) {
    const labels = parts.map((_, i) => `[${1 + s * parts.length + i}:a]`).join('');
    filters.push(`${labels}concat=n=${parts.length}:v=0:a=1[a${s}]`);
  }
  if (nAudio > 0) args.push('-filter_complex', filters.join(';'));
  args.push('-map', '0:v');
  for (let s = 0; s < nAudio; s++) args.push('-map', `[a${s}]`);
  args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p');
  if (nAudio > 0) args.push('-c:a', 'aac', '-ar', '48000');
  args.push('-f', 'mp4', path);
  await new Promise<void>((resolve, reject) => {
    const p = spawn(ffmpegBin(), args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (c) => (c === 0 ? resolve() : reject(new Error(`makeClip failed: ${err}`))));
  });
}
