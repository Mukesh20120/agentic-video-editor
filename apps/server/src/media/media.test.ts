import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AnalyzerContext } from '@ave/core';
import { makeClip } from '../../test/makeClip';
import { FfmpegError, runFfmpeg } from './ffmpeg';
import { InvalidMediaError, probe } from './probe';
import { ingest } from './ingest';
import { audioAnalyzer, parseSilences, probeAnalyzer, silencesAnalyzer } from './analyzers';

let dir: string;
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ave-media-')); });
afterEach(() => fs.rm(dir, { recursive: true, force: true }));
const T = 30_000;

function ctx(projectDir: string, store: Record<string, unknown> = {}, signal = new AbortController().signal): AnalyzerContext {
  return { projectDir, project: {} as never, get: ((k: string) => store[k]) as never, signal, onProgress: () => {} };
}
const ffprobeJson = (p: string) => JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', p], { encoding: 'utf8' }).stdout);

describe('parseSilences', () => {
  const sample = `
[silencedetect @ 0x1] silence_start: 2.00002
[silencedetect @ 0x1] silence_end: 3.50004 | silence_duration: 1.50002
[silencedetect @ 0x1] silence_start: 5.2
size=N/A time=00:00:06.00 bitrate=N/A speed= 300x`;
  it('parses closed and trailing open silences', () => {
    const r = parseSilences(sample, 6);
    expect(r).toHaveLength(2);
    expect(r[0]).toEqual({ start: 2.00002, end: 3.50004 });
    expect(r[1]).toEqual({ start: 5.2, end: 6 });
  });
  it('returns [] when nothing detected', () => expect(parseSilences('nothing', 5)).toEqual([]));
});

describe('probe', () => {
  it('reads a clip', async () => {
    const f = path.join(dir, 'a.mp4');
    await makeClip(f, [{ tone: 1, silence: 0 }]);
    const p = await probe(f);
    expect(p).toMatchObject({ fps: 30, width: 320, height: 240, hasAudio: true });
    expect(p.durationSec).toBeCloseTo(1, 0);
  }, T);
  it('rejects a clip without audio', async () => {
    const f = path.join(dir, 'na.mp4');
    await makeClip(f, [{ tone: 1, silence: 0 }], { audio: false });
    await expect(probe(f)).rejects.toThrow(InvalidMediaError);
    await expect(probe(f)).rejects.toThrow('No audio track found');
  }, T);
  it('rethrows a missing ffprobe binary instead of calling it invalid media', async () => {
    process.env.FFPROBE_BIN = '/nonexistent/ffprobe';
    try {
      const err = await probe(path.join(dir, 'x.mp4')).catch((e) => e);
      expect(err).not.toBeInstanceOf(InvalidMediaError);
      expect(err.code).toBe('ENOENT');
    } finally { delete process.env.FFPROBE_BIN; }
  });
  it('rejects a text file', async () => {
    const f = path.join(dir, 'a.txt');
    await fs.writeFile(f, 'hello');
    await expect(probe(f)).rejects.toThrow(InvalidMediaError);
  }, T);
});

describe('analyzers', () => {
  it('finds the silence in tone/silence/tone', async () => {
    const pd = dir;
    await makeClip(path.join(pd, 'source.mp4'), [{ tone: 2, silence: 0 }, { tone: 0, silence: 1.5 }, { tone: 2, silence: 0 }]);
    const store: Record<string, unknown> = {};
    store.probe = await probeAnalyzer.run(ctx(pd, store));
    store.audio = await audioAnalyzer.run(ctx(pd, store));
    expect((store.audio as { wavPath: string }).wavPath).toBe(path.join(pd, 'analysis/audio.wav'));
    const wav = ffprobeJson(path.join(pd, 'analysis/audio.wav')).streams[0];
    expect(wav).toMatchObject({ codec_name: 'pcm_s16le', sample_rate: '16000', channels: 1 });
    const s = await silencesAnalyzer.run(ctx(pd, store));
    expect(s).toHaveLength(1);
    expect(s[0]!.start).toBeCloseTo(2, 1);
    expect(s[0]!.end).toBeCloseTo(3.5, 1);
    expect(silencesAnalyzer.dependsOn).toEqual(['audio', 'probe']);
  }, T);
});

describe('ingest', () => {
  it('produces CFR source and <=540p proxy, keeps original', async () => {
    const up = path.join(dir, 'upload.MOV');
    await makeClip(up, [{ tone: 1.5, silence: 0.5 }], { audioStreams: 2 });
    const pd = path.join(dir, 'proj');
    await fs.mkdir(pd);
    const pcts: number[] = [];
    const info = await ingest(up, pd, (p) => pcts.push(p), new AbortController().signal);
    expect(info).toMatchObject({ fps: 30, hasAudio: true });
    const src = ffprobeJson(path.join(pd, 'source.mp4')).streams;
    const v = src.find((s: { codec_type: string }) => s.codec_type === 'video');
    expect(v.r_frame_rate).toBe(v.avg_frame_rate);
    expect(src.filter((s: { codec_type: string }) => s.codec_type === 'audio')).toHaveLength(1);
    const px = ffprobeJson(path.join(pd, 'proxy.mp4')).streams.find((s: { codec_type: string }) => s.codec_type === 'video');
    expect(px.height).toBeLessThanOrEqual(540);
    expect((await fs.readdir(pd)).sort()).toEqual(['original.mov', 'proxy.mp4', 'source.mp4']);
    expect(pcts.at(-1)).toBe(100);
    expect(Math.max(...pcts)).toBeLessThanOrEqual(100);
  }, T);
  it('downscales 1280x720 to 540p and keeps even dims for odd sources', async () => {
    for (const [size, h, evenW] of [['1280x720', 540, 960], ['322x242', 242, 322]] as const) {
      const pd = path.join(dir, `p-${size}`);
      await fs.mkdir(pd);
      const up = path.join(dir, `u-${size}.mp4`);
      await makeClip(up, [{ tone: 1, silence: 0 }], { size });
      await ingest(up, pd, () => {}, new AbortController().signal);
      const px = ffprobeJson(path.join(pd, 'proxy.mp4')).streams.find((s: { codec_type: string }) => s.codec_type === 'video');
      expect(px.height).toBe(h);
      expect(px.width).toBe(evenW);
    }
    // odd source dims: libx264 yuv420p cannot encode them directly; the working copy rounds down to even
    const pd = path.join(dir, 'p-odd');
    await fs.mkdir(pd);
    const up = path.join(dir, 'u-odd.mp4');
    spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=322x242:rate=30:duration=1', '-f', 'lavfi', '-i', 'sine=d=1', '-vf', 'crop=321:241', '-c:v', 'libx264', '-pix_fmt', 'yuv444p', '-c:a', 'aac', up]);
    await ingest(up, pd, () => {}, new AbortController().signal);
    const v = ffprobeJson(path.join(pd, 'source.mp4')).streams.find((s: { codec_type: string }) => s.codec_type === 'video');
    expect(v.width % 2).toBe(0);
    expect(v.height % 2).toBe(0);
  }, 60_000);
  it('abort mid-ingest leaves only the original', async () => {
    const up = path.join(dir, 'big.mp4');
    await makeClip(up, [{ tone: 6, silence: 0 }], { size: '1280x720' });
    const pd = path.join(dir, 'pa');
    await fs.mkdir(pd);
    const ac = new AbortController();
    await expect(ingest(up, pd, () => ac.abort(), ac.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(await fs.readdir(pd)).toEqual(['original.mp4']);
  }, T);
  it('fails early on non-media and keeps original', async () => {
    const up = path.join(dir, 'x.txt');
    await fs.writeFile(up, 'nope');
    const pd = path.join(dir, 'p2');
    await fs.mkdir(pd);
    await expect(ingest(up, pd, () => {}, new AbortController().signal)).rejects.toThrow(InvalidMediaError);
    expect(await fs.readdir(pd)).toEqual(['original.txt']);
  }, T);
});

describe('runFfmpeg', () => {
  it('aborts within 1s and leaves no mp4', async () => {
    const out = path.join(dir, 'out.mp4');
    const ac = new AbortController();
    const p = runFfmpeg(['-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=30:duration=600', '-c:v', 'libx264', '-f', 'mp4', `${out}.tmp.mp4`], { signal: ac.signal, durationSec: 600 });
    p.catch(() => {});
    await new Promise((r) => setTimeout(r, 700));
    const t0 = Date.now();
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(Date.now() - t0).toBeLessThan(1000);
    const mp4s = (await fs.readdir(dir)).filter((f) => f.endsWith('.mp4'));
    expect(mp4s.filter((f) => !f.endsWith('.tmp.mp4'))).toEqual([]);
    expect(mp4s).toEqual(['out.mp4.tmp.mp4']);
  }, T);
  it('rejects with FfmpegError carrying the stderr tail', async () => {
    const err = await runFfmpeg(['-i', path.join(dir, 'missing.mp4'), '-f', 'null', '-'], { signal: new AbortController().signal }).catch((e) => e);
    expect(err).toBeInstanceOf(FfmpegError);
    expect(err.exitCode).not.toBe(0);
    expect(err.stderrTail).toContain('missing.mp4');
  }, T);
  it('reports progress', async () => {
    const pcts: number[] = [];
    await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=30:duration=2', '-f', 'null', '-'], { signal: new AbortController().signal, durationSec: 2, onProgress: (p) => pcts.push(p) });
    expect(pcts.length).toBeGreaterThan(0);
    expect(Math.max(...pcts)).toBeLessThanOrEqual(100);
  }, T);
});
