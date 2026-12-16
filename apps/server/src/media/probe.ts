import { execFile } from 'node:child_process';
import type { ProbeInfo } from '@ave/core';
import { ffprobeBin } from './ffmpeg';

export class InvalidMediaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidMediaError';
  }
}

interface Stream { codec_type?: string; width?: number; height?: number; avg_frame_rate?: string; r_frame_rate?: string; duration?: string }
interface ProbeJson { streams?: Stream[]; format?: { duration?: string } }

function rate(s: string | undefined): number {
  const [n, d] = (s ?? '').split('/').map(Number);
  if (!n || !d) return 0;
  return n / d;
}

function runFfprobe(path: string): Promise<ProbeJson> {
  return new Promise((resolve, reject) => {
    execFile(ffprobeBin(), ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', path],
      { maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
        // Non-zero exit means ffprobe could not parse the file; spawn errors (ENOENT...) are not user input problems.
        if (err) return reject(typeof err.code === 'number' ? new InvalidMediaError('No video stream found') : err);
        try { resolve(JSON.parse(stdout) as ProbeJson); } catch { reject(new InvalidMediaError('No video stream found')); }
      });
  });
}

export async function probe(path: string): Promise<ProbeInfo> {
  const j = await runFfprobe(path);
  const streams = j.streams ?? [];
  const v = streams.find((s) => s.codec_type === 'video');
  if (!v) throw new InvalidMediaError('No video stream found');
  if (!streams.some((s) => s.codec_type === 'audio')) throw new InvalidMediaError('No audio track found');
  const fps = rate(v.avg_frame_rate) || rate(v.r_frame_rate);
  if (!(fps > 0)) throw new InvalidMediaError('No video stream found');
  const durationSec = Number(j.format?.duration ?? v.duration);
  return { durationSec: Number.isFinite(durationSec) ? durationSec : 0, fps, width: v.width ?? 0, height: v.height ?? 0, hasAudio: true };
}

/** Number of audio streams in a file (used by ingest to decide on amix). */
export async function countAudioStreams(path: string): Promise<number> {
  return ((await runFfprobe(path)).streams ?? []).filter((s) => s.codec_type === 'audio').length;
}
