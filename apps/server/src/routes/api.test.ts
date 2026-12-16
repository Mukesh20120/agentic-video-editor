import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Transcriber, Transcript } from '@ave/core';
import { FakeAiClient } from '../../../../packages/core/test/fakeAi';
import { makeClip, type ClipSegment } from '../../test/makeClip';
import { multipart } from '../../test/multipart';
import { buildApp } from '../app';
import { createContext, type AppContext } from '../context';

const T = 30_000;

/** Words covering the whole clip (the last one runs past the end and is clamped). */
const TRANSCRIPT: Transcript = {
  language: 'en',
  words: [
    { id: 'w0', text: 'hello', start: 0, end: 0.5, confidence: 0.9 },
    { id: 'w1', text: 'there', start: 0.5, end: 1, confidence: 0.9 },
    { id: 'w2', text: 'big', start: 1, end: 1.5, confidence: 0.9 },
    { id: 'w3', text: 'world.', start: 1.5, end: 100, confidence: 0.9 },
  ],
  sentences: [{ id: 's0', wordIds: ['w0', 'w1', 'w2', 'w3'], start: 0, end: 100, text: 'hello there big world.' }],
};
const fakeTranscriber: Transcriber = { async transcribe() { return structuredClone(TRANSCRIPT); } };

let dataDir: string;
let clipDir: string;
let ctx: AppContext;
let app: FastifyInstance;
const clips = new Map<string, Buffer>();

async function clip(pattern: ClipSegment[]): Promise<Buffer> {
  const key = JSON.stringify(pattern);
  let buf = clips.get(key);
  if (!buf) {
    const f = path.join(clipDir, `clip-${clips.size}.mp4`);
    await makeClip(f, pattern);
    buf = await fs.readFile(f);
    clips.set(key, buf);
  }
  return buf;
}

async function upload(content: Buffer, filename = 'my clip ü.mp4', fields: Record<string, string> = {}) {
  const body = multipart([
    { name: 'Test', footageType: 'camera', language: 'en', ...fields },
    { field: 'file', filename, content },
  ]);
  return app.inject({ method: 'POST', url: '/api/projects', ...body });
}

/** Uploads and waits for ingest; returns the project id. */
async function ingested(pattern: ClipSegment[]): Promise<string> {
  const res = await upload(await clip(pattern));
  expect(res.statusCode).toBe(202);
  await ctx.queue.onIdle();
  const { projectId, jobId } = res.json();
  expect(ctx.queue.get(jobId)?.status).toBe('done');
  return projectId;
}

const getProject = async (id: string) => (await app.inject({ method: 'GET', url: `/api/projects/${id}` })).json();

beforeAll(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ave-api-'));
  clipDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ave-api-clips-'));
  ctx = createContext({
    dataDir,
    transcriber: fakeTranscriber,
    ai: new FakeAiClient(() => { throw new Error('no AI in this test'); }),
    testConnection: async () => ({ ok: false, message: 'Add a Claude token in Settings' }),
  });
  await ctx.queue.recover();
  await ctx.ops.recover();
  app = buildApp(ctx, { logger: false });
  await app.ready();
});
afterAll(async () => {
  await app?.close();
  await ctx?.queue.onIdle();
  await fs.rm(dataDir, { recursive: true, force: true });
  await fs.rm(clipDir, { recursive: true, force: true });
});

describe('projects', () => {
  it('Review Focus 1: a text file upload is accepted, the ingest job fails readably and the project is gone', async () => {
    const res = await upload(Buffer.from('hello, this is not a video\n'), 'notes.txt');
    expect(res.statusCode).toBe(202);
    const { projectId, jobId } = res.json();
    await ctx.queue.onIdle();
    const job = await app.inject({ method: 'GET', url: `/api/jobs/${jobId}` });
    expect(job.statusCode).toBe(200);
    expect(job.json()).toMatchObject({ id: jobId, projectId, type: 'ingest', status: 'failed', error: 'No video stream found' });
    const list = (await app.inject({ method: 'GET', url: '/api/projects' })).json();
    expect(list.some((p: { id: string }) => p.id === projectId)).toBe(false);
    expect((await app.inject({ method: 'GET', url: `/api/projects/${projectId}` })).statusCode).toBe(404);
    await expect(fs.stat(path.join(dataDir, 'projects', projectId))).rejects.toThrow();
  }, T);

  it('a valid clip ingests; the decision keeps the whole duration; files use fixed names', async () => {
    const id = await ingested([{ tone: 2, silence: 0 }]);
    const body = await getProject(id);
    expect(body.project.durationSec).toBeGreaterThan(1.9);
    expect(body.decision.outputDurationSec).toBeCloseTo(body.project.durationSec, 6);
    expect(body.history).toEqual({ canUndo: false, canRedo: false });
    expect(body.jobs.map((j: { type: string }) => j.type)).toEqual(['ingest']);
    const files = await fs.readdir(path.join(dataDir, 'projects', id));
    expect(files).toEqual(expect.arrayContaining(['original.mp4', 'source.mp4', 'proxy.mp4', 'project.json']));
    expect(files.some((f) => f.includes('clip') || f.includes('upload'))).toBe(false);

    const list = (await app.inject({ method: 'GET', url: '/api/projects' })).json();
    const entry = list.find((p: { id: string }) => p.id === id);
    expect(Object.keys(entry).sort()).toEqual(['createdAt', 'durationSec', 'footageType', 'id', 'language', 'name', 'updatedAt']);
    expect(entry.name).toBe('Test');
  }, T);

  it('accepts fields after the file', async () => {
    const body = multipart([
      { field: 'file', filename: 'x.mp4', content: await clip([{ tone: 2, silence: 0 }]) },
      { name: 'Later', footageType: 'screen', language: 'en' },
    ]);
    const res = await app.inject({ method: 'POST', url: '/api/projects', ...body });
    expect(res.statusCode).toBe(202);
    await ctx.queue.onIdle();
    const p = (await getProject(res.json().projectId)).project;
    expect(p).toMatchObject({ name: 'Later', footageType: 'screen', language: 'en' });
  }, T);

  it('rejects a non-English language with 400 and leaves no project behind', async () => {
    const before = (await app.inject({ method: 'GET', url: '/api/projects' })).json().length;
    const res = await upload(await clip([{ tone: 2, silence: 0 }]), 'a.mp4', { language: 'hinglish' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'Only English is supported in this version' });
    expect((await app.inject({ method: 'GET', url: '/api/projects' })).json().length).toBe(before);
  }, T);

  it('rejects a bad footage type and a missing file with 400', async () => {
    const bad = await upload(await clip([{ tone: 2, silence: 0 }]), 'a.mp4', { footageType: 'drone' });
    expect(bad.statusCode).toBe(400);
    const nofile = await app.inject({ method: 'POST', url: '/api/projects', ...multipart([{ name: 'x', language: 'en' }]) });
    expect(nofile.statusCode).toBe(400);
    expect(nofile.json()).toEqual({ error: 'Missing file' });
  }, T);

  it('unknown and invalid project ids are 404 with {error}', async () => {
    for (const id of ['not-a-uuid', '00000000-0000-0000-0000-000000000000']) {
      const res = await app.inject({ method: 'GET', url: `/api/projects/${id}` });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: expect.any(String) });
      const op = await app.inject({ method: 'POST', url: `/api/projects/${id}/operations`, payload: { type: 'remove-silence' } });
      expect(op.statusCode).toBe(404);
    }
  });

  it('DELETE /api/projects/:id removes the project', async () => {
    const id = await ingested([{ tone: 2, silence: 0 }]);
    expect((await app.inject({ method: 'DELETE', url: `/api/projects/${id}` })).statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: `/api/projects/${id}` })).statusCode).toBe(404);
  }, T);
});

describe('operations', () => {
  it('GET /api/operations lists all 7 types', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/operations' });
    expect(res.statusCode).toBe(200);
    expect(res.json().map((o: { type: string }) => o.type).sort()).toEqual([
      'captions', 'manual-cut', 'normalize-loudness', 'remove-fillers', 'remove-retakes', 'remove-silence', 'remove-unnecessary',
    ]);
  });

  it('remove-silence shortens the decision; undo restores it; redo shortens it again', async () => {
    const id = await ingested([{ tone: 1, silence: 1.5 }, { tone: 1, silence: 0 }]);
    const full = (await getProject(id)).decision.outputDurationSec;

    const add = await app.inject({ method: 'POST', url: `/api/projects/${id}/operations`, payload: { type: 'remove-silence', params: { strength: 'medium' } } });
    expect(add.statusCode).toBe(201);
    expect(add.json()).toMatchObject({ type: 'remove-silence', status: 'pending' });
    await ctx.queue.onIdle();
    const after = await getProject(id);
    expect(after.project.operations[0].status).toBe('done');
    expect(after.decision.outputDurationSec).toBeLessThan(full - 0.5);
    expect(after.history).toEqual({ canUndo: true, canRedo: false });

    const undo = await app.inject({ method: 'POST', url: `/api/projects/${id}/undo` });
    expect(undo.statusCode).toBe(200);
    expect(undo.json().decision.outputDurationSec).toBeCloseTo(full, 6);
    expect(undo.json().history).toEqual({ canUndo: false, canRedo: true });
    expect((await app.inject({ method: 'POST', url: `/api/projects/${id}/undo` })).statusCode).toBe(409);

    const redo = await app.inject({ method: 'POST', url: `/api/projects/${id}/redo` });
    expect(redo.statusCode).toBe(200);
    await ctx.queue.onIdle();
    expect((await getProject(id)).decision.outputDurationSec).toBeCloseTo(after.decision.outputDurationSec, 6);
    const again = await app.inject({ method: 'POST', url: `/api/projects/${id}/redo` });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ error: 'Nothing to redo' });
  }, T);

  it('bad params / unknown type are 400; PATCH and DELETE work; unknown op is 404', async () => {
    const id = await ingested([{ tone: 2, silence: 0 }]);
    const bad = await app.inject({ method: 'POST', url: `/api/projects/${id}/operations`, payload: { type: 'remove-silence', params: { strength: 'max' } } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toMatch(/strength/);
    const unknown = await app.inject({ method: 'POST', url: `/api/projects/${id}/operations`, payload: { type: 'nope' } });
    expect(unknown.statusCode).toBe(400);

    const op = (await app.inject({ method: 'POST', url: `/api/projects/${id}/operations`, payload: { type: 'normalize-loudness' } })).json();
    const patch = await app.inject({ method: 'PATCH', url: `/api/projects/${id}/operations/${op.id}`, payload: { enabled: false } });
    expect(patch.statusCode).toBe(200);
    expect(patch.json().enabled).toBe(false);
    const missing = await app.inject({ method: 'PATCH', url: `/api/projects/${id}/operations/nope`, payload: { enabled: true } });
    expect(missing.statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: `/api/projects/${id}/operations/${op.id}` })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url: `/api/projects/${id}/operations/${op.id}` })).statusCode).toBe(404);
    await ctx.queue.onIdle();
  }, T);

  it('export (and preview) with everything removed by a manual cut is 409', async () => {
    const id = await ingested([{ tone: 2, silence: 0 }]);
    const add = await app.inject({
      method: 'POST', url: `/api/projects/${id}/operations`,
      payload: { type: 'manual-cut', params: { spans: [{ fromWordId: 'w0', toWordId: 'w3' }] } },
    });
    expect(add.statusCode).toBe(201);
    await ctx.queue.onIdle();
    const body = await getProject(id);
    expect(body.decision.keptSegments).toEqual([]);
    expect(body.transcript.words).toHaveLength(4);
    for (const mode of ['export', 'preview']) {
      const res = await app.inject({ method: 'POST', url: `/api/projects/${id}/${mode}` });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: 'Nothing left to export' });
    }
  }, T);
});

describe('media', () => {
  it('serves proxy.mp4 with range support; traversal and non-whitelisted files are 404', async () => {
    const id = await ingested([{ tone: 2, silence: 0 }]);
    const range = await app.inject({ method: 'GET', url: `/api/projects/${id}/media/proxy.mp4`, headers: { range: 'bytes=0-99' } });
    expect(range.statusCode).toBe(206);
    expect(range.rawPayload.length).toBe(100);
    expect(range.headers['content-range']).toMatch(/^bytes 0-99\//);
    const whole = await app.inject({ method: 'GET', url: `/api/projects/${id}/media/proxy.mp4` });
    expect(whole.statusCode).toBe(200);

    for (const f of ['../project.json', '..%2Fproject.json', '%2E%2E%2Fproject.json', 'project.json', 'source.mp4',
      'original.mp4', 'renders/../project.json', 'renders/preview-x.mp4.tmp.mp4', 'renders/work-1/seg.mkv', 'renders/preview-missing.mp4']) {
      const res = await app.inject({ method: 'GET', url: `/api/projects/${id}/media/${f}` });
      expect(res.statusCode, f).toBe(404);
      expect(res.json(), f).toEqual({ error: expect.any(String) });
    }
  }, T);
});

describe('settings', () => {
  it('GET never contains the token after a PUT; unknown keys and bad values are 400', async () => {
    const put = await app.inject({ method: 'PUT', url: '/api/settings', payload: { active: 'oauth', oauthToken: 'sk-ant-oat-SECRET-1234', model: 'claude-opus-5-5' } });
    expect(put.statusCode).toBe(200);
    expect(put.body).not.toContain('SECRET');
    const get = await app.inject({ method: 'GET', url: '/api/settings' });
    expect(get.statusCode).toBe(200);
    expect(get.body).not.toContain('SECRET');
    expect(get.json()).toMatchObject({ active: 'oauth', oauthToken: '••••1234', model: 'claude-opus-5-5' });

    expect((await app.inject({ method: 'PUT', url: '/api/settings', payload: { evil: 'x' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: '/api/settings', payload: { active: 'magic' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: '/api/settings', payload: { apiKey: 5 } })).statusCode).toBe(400);
    const cleared = await app.inject({ method: 'PUT', url: '/api/settings', payload: { active: null, oauthToken: '' } });
    expect(cleared.statusCode).toBe(200);
  });

  it('test-connection returns the client result', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/settings/test-connection' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: false, message: 'Add a Claude token in Settings' });
  });
});

describe('jobs', () => {
  it('unknown job is 404; cancel of a finished job is 409; ingest jobs cannot be resumed', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/jobs/nope' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/jobs/nope/cancel' })).statusCode).toBe(404);
    const res = await upload(await clip([{ tone: 2, silence: 0 }]));
    await ctx.queue.onIdle();
    const { jobId } = res.json();
    expect((await app.inject({ method: 'POST', url: `/api/jobs/${jobId}/cancel` })).statusCode).toBe(409);
    expect((await app.inject({ method: 'POST', url: `/api/jobs/${jobId}/resume` })).statusCode).toBe(409);
  }, T);
});

describe('events (SSE)', () => {
  it('streams ServerEvents as data lines and unsubscribes on close', async () => {
    const id = await ingested([{ tone: 2, silence: 0 }]);
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const url = new URL(`/api/projects/${id}/events`, address);
    const text = await new Promise<string>((resolve, reject) => {
      const req = http.get(url, (res) => {
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toMatch(/^text\/event-stream/);
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (d: string) => {
          buf += d;
          if (buf.startsWith(':') && !buf.includes('data:')) ctx.bus.publish(id, { kind: 'project', projectId: id });
          if (buf.includes('\n\ndata:') || /data: .*\n\n/.test(buf)) { req.destroy(); resolve(buf); }
        });
      });
      req.on('error', reject);
    });
    expect(text).toContain(`data: ${JSON.stringify({ kind: 'project', projectId: id })}\n\n`);
    // the server notices the disconnect and drops the subscriber
    for (let i = 0; i < 50 && ctx.bus.subscriberCount(id) > 0; i++) await new Promise((r) => setTimeout(r, 20));
    expect(ctx.bus.subscriberCount(id)).toBe(0);
    expect((await app.inject({ method: 'GET', url: '/api/projects/not-a-uuid/events' })).statusCode).toBe(404);
  }, T);
});
