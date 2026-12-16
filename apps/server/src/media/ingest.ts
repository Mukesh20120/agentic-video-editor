import fs from 'node:fs/promises';
import path from 'node:path';
import type { ProbeInfo } from '@ave/core';
import { runFfmpeg } from './ffmpeg';
import { countAudioStreams, probe } from './probe';

async function moveFile(from: string, to: string): Promise<void> {
  try {
    await fs.rename(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    await fs.copyFile(from, to);
    await fs.unlink(from);
  }
}

export async function ingest(
  uploadPath: string, dir: string, onProgress: (pct: number) => void, signal: AbortSignal,
): Promise<ProbeInfo> {
  const ext = path.extname(uploadPath).slice(1).toLowerCase() || 'mp4';
  const original = path.join(dir, `original.${ext}`);
  await moveFile(uploadPath, original);
  signal.throwIfAborted();
  const info = await probe(original);
  const nAudio = await countAudioStreams(original);
  signal.throwIfAborted();

  const source = path.join(dir, 'source.mp4');
  const proxy = path.join(dir, 'proxy.mp4');
  const srcTmp = path.join(dir, 'source.tmp.mp4');
  const proxyTmp = path.join(dir, 'proxy.tmp.mp4');
  try {
    const audioArgs = nAudio > 1
      ? ['-filter_complex', `${Array.from({ length: nAudio }, (_, i) => `[0:a:${i}]`).join('')}amix=inputs=${nAudio}:normalize=0[aout]`, '-map', '0:v:0', '-map', '[aout]']
      : ['-map', '0:v:0', '-map', '0:a:0'];
    await runFfmpeg([
      '-y', '-i', original, ...audioArgs,
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
      '-vsync', 'cfr', '-r', String(Math.round(info.fps)),
      '-c:v', 'libx264', '-crf', '16', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
      '-movflags', '+faststart', '-f', 'mp4', srcTmp,
    ], { signal, durationSec: info.durationSec, onProgress: (p) => onProgress(p * 0.7) });
    signal.throwIfAborted();
    await fs.rename(srcTmp, source);

    const srcInfo = await probe(source);
    await runFfmpeg([
      '-y', '-i', source,
      '-vf', 'scale=-2:min(540\\,ih)',
      '-c:v', 'libx264', '-crf', '28', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k',
      '-movflags', '+faststart', '-f', 'mp4', proxyTmp,
    ], { signal, durationSec: srcInfo.durationSec, onProgress: (p) => onProgress(70 + p * 0.3) });
    signal.throwIfAborted();
    await fs.rename(proxyTmp, proxy);
    onProgress(100);
    return srcInfo;
  } catch (e) {
    await fs.rm(source, { force: true }).catch(() => {});
    await Promise.all([srcTmp, proxyTmp].map((f) => fs.rm(f, { force: true })));
    throw e;
  }
}
