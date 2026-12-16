import { spawn } from 'node:child_process';

export class FfmpegError extends Error {
  constructor(public exitCode: number | null, public stderrTail: string) {
    super(`ffmpeg exited with code ${exitCode}\n${stderrTail}`);
    this.name = 'FfmpegError';
  }
}

export interface RunOpts {
  signal: AbortSignal;
  durationSec?: number;
  onProgress?(pct: number): void;
}

const MAX_STDERR = 2 * 1024 * 1024;
const abortError = () => Object.assign(new Error('Aborted'), { name: 'AbortError' });

export const ffmpegBin = () => process.env.FFMPEG_BIN ?? 'ffmpeg';
export const ffprobeBin = () => process.env.FFPROBE_BIN ?? 'ffprobe';

export function runFfmpeg(args: string[], opts: RunOpts): Promise<{ stderr: string }> {
  const { signal, durationSec, onProgress } = opts;
  if (signal.aborted) return Promise.reject(abortError());
  const full = ['-progress', 'pipe:1', '-nostats', ...(args.includes('-hide_banner') ? [] : ['-hide_banner']), ...args];
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegBin(), full, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    let outBuf = '';
    let aborted = false;
    const onAbort = () => { aborted = true; child.kill('SIGKILL'); };
    signal.addEventListener('abort', onAbort, { once: true });
    const done = () => signal.removeEventListener('abort', onAbort);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
      outBuf += d;
      const lines = outBuf.split('\n');
      outBuf = lines.pop() ?? '';
      for (const line of lines) {
        const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
        if (m && onProgress && durationSec && durationSec > 0) {
          onProgress(Math.min(100, (Number(m[1]) / 1e6 / durationSec) * 100));
        }
      }
    });
    child.stderr.on('data', (d: string) => {
      stderr += d;
      if (stderr.length > MAX_STDERR) stderr = stderr.slice(stderr.length - MAX_STDERR);
    });
    child.on('error', (e) => { done(); reject(e); });
    child.on('close', (code) => {
      done();
      if (aborted) return reject(abortError());
      if (code === 0) return resolve({ stderr });
      reject(new FfmpegError(code, stderr.trimEnd().split('\n').slice(-20).join('\n')));
    });
  });
}
