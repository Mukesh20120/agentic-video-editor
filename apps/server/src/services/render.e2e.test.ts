import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeAiClient } from '../../../../packages/core/test/fakeAi';
import { makeClip } from '../../test/makeClip';
import { multipart } from '../../test/multipart';
import { buildApp } from '../app';
import { createContext, type AppContext } from '../context';

let dataDir: string;
let ctx: AppContext;
let app: FastifyInstance;
const PORT = 3002;
const HOST = `localhost:${PORT}`;
/** inject with an allowed Host header (the host/origin guard rejects light-my-request's default localhost:80). */
const inj = (o: InjectOptions) => app.inject({ ...o, headers: { host: HOST, ...(o.headers ?? {}) } });

beforeAll(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ave-e2e-'));
  ctx = createContext({
    dataDir,
    transcriber: {
      async transcribe() {
        return {
          language: 'en',
          words: [
            { id: 'w0', text: 'hello', start: 0.2, end: 0.8, confidence: 0.9 },
            { id: 'w1', text: "{world's}", start: 0.9, end: 1.6, confidence: 0.9 },
          ],
          sentences: [{ id: 's0', wordIds: ['w0', 'w1'], start: 0.2, end: 1.6, text: "hello {world's}" }],
        };
      },
    },
    ai: new FakeAiClient(() => { throw new Error('no AI in this test'); }),
    testConnection: async () => ({ ok: false, message: 'n/a' }),
  });
  await ctx.queue.recover();
  app = buildApp(ctx, { logger: false, port: PORT, webPort: 5173 });
  await app.ready();
});
afterAll(async () => {
  await app?.close();
  await fs.rm(dataDir, { recursive: true, force: true });
});

interface Stream { codec_type: string; duration: string }
function ffprobe(file: string): { format: { duration: string }; streams: Stream[] } {
  const r = spawnSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file], { encoding: 'utf8' });
  return JSON.parse(r.stdout);
}

describe('render e2e (real ffmpeg)', () => {
  it('remove-silence (medium) + normalize-loudness export: duration, A/V sync, no tmp files', async () => {
    const clip = path.join(dataDir, 'in.mp4');
    await makeClip(clip, [{ tone: 2, silence: 2 }, { tone: 2, silence: 2 }, { tone: 2, silence: 0 }]);
    const up = await inj({
      method: 'POST', url: '/api/projects',
      ...multipart([{ name: 'e2e', footageType: 'camera', language: 'en' }, { field: 'file', filename: 'in.mp4', content: await fs.readFile(clip) }]),
    });
    expect(up.statusCode).toBe(202);
    const { projectId } = up.json();
    await ctx.queue.onIdle();

    for (const payload of [{ type: 'remove-silence', params: { strength: 'medium' } }, { type: 'normalize-loudness' }]) {
      const r = await inj({ method: 'POST', url: `/api/projects/${projectId}/operations`, payload });
      expect(r.statusCode).toBe(201);
    }
    await ctx.queue.onIdle();

    const exp = await inj({ method: 'POST', url: `/api/projects/${projectId}/export` });
    expect(exp.statusCode).toBe(202);
    const { jobId } = exp.json();
    await ctx.queue.onIdle();
    const job = ctx.queue.get(jobId)!;
    expect(job.error).toBeUndefined();
    expect(job).toMatchObject({ status: 'done', progress: 100, type: 'export' });
    expect(job.warnings ?? []).toEqual([]);

    const { project } = (await inj({ method: 'GET', url: `/api/projects/${projectId}` })).json();
    expect(project.exports).toHaveLength(1);
    const rec = project.exports[0];
    expect(rec.videoFile).toMatch(/^renders\/export-[\w.-]+\.mp4$/);
    expect(rec.srtFile).toBeUndefined();

    const dir = path.join(dataDir, 'projects', projectId);
    const out = path.join(dir, rec.videoFile);
    const info = ffprobe(out);
    const expected = 10 - 2 * (2 - 0.25 - 0.16);
    expect(Math.abs(Number(info.format.duration) - expected)).toBeLessThanOrEqual(0.15);
    const v = info.streams.find((s) => s.codec_type === 'video')!;
    const a = info.streams.find((s) => s.codec_type === 'audio')!;
    expect(Math.abs(Number(v.duration) - Number(a.duration))).toBeLessThanOrEqual(0.05);

    const renders = await fs.readdir(path.join(dir, 'renders'));
    expect(renders.filter((f) => f.includes('.tmp'))).toEqual([]);
    expect(renders.filter((f) => f.startsWith('work-'))).toEqual([]);

    // served by the media route
    const media = await inj({ method: 'GET', url: `/api/projects/${projectId}/media/${rec.videoFile}`, headers: { range: 'bytes=0-9' } });
    expect(media.statusCode).toBe(206);
  }, 60_000);

  it('captions: export writes an SRT next to the mp4; preview renders from the proxy and is reported as latestPreview', async () => {
    const clip = path.join(dataDir, 'cap.mp4');
    await makeClip(clip, [{ tone: 2, silence: 0 }]);
    const up = await inj({
      method: 'POST', url: '/api/projects',
      ...multipart([{ name: 'cap', footageType: 'camera', language: 'en' }, { field: 'file', filename: 'cap.mp4', content: await fs.readFile(clip) }]),
    });
    const { projectId } = up.json();
    await ctx.queue.onIdle();
    const add = await inj({ method: 'POST', url: `/api/projects/${projectId}/operations`, payload: { type: 'captions' } });
    expect(add.statusCode).toBe(201);
    await ctx.queue.onIdle();

    const prev = await inj({ method: 'POST', url: `/api/projects/${projectId}/preview` });
    expect(prev.statusCode).toBe(202);
    await ctx.queue.onIdle();
    const pjob = ctx.queue.get(prev.json().jobId)!;
    expect(pjob.error).toBeUndefined();
    expect(pjob.status).toBe('done');

    const exp = await inj({ method: 'POST', url: `/api/projects/${projectId}/export` });
    await ctx.queue.onIdle();
    expect(ctx.queue.get(exp.json().jobId)?.status).toBe('done');

    const body = (await inj({ method: 'GET', url: `/api/projects/${projectId}` })).json();
    expect(body.latestPreview).toMatch(/^renders\/preview-[\w.-]+\.mp4$/);
    const previewInfo = ffprobe(path.join(dataDir, 'projects', projectId, body.latestPreview));
    expect(previewInfo.streams.some((s: Stream & { height?: number }) => s.codec_type === 'video' && s.height === 240)).toBe(true);
    const rec = body.project.exports[0];
    expect(rec.srtFile).toMatch(/^renders\/export-[\w.-]+\.srt$/);
    const srt = await fs.readFile(path.join(dataDir, 'projects', projectId, rec.srtFile), 'utf8');
    expect(srt).toContain("hello {world's}");
    const media = await inj({ method: 'GET', url: `/api/projects/${projectId}/media/${rec.srtFile}?download=1` });
    expect(media.statusCode).toBe(200);
    expect(media.headers['content-disposition']).toBe(`attachment; filename="${path.basename(rec.srtFile)}"`);
  }, 60_000);
});
