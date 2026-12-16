import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ProjectRepository } from '../storage/projectRepo';
import { EventBus, type ServerEvent } from './events';
import { JOBS_CAP, JobQueue, type JobRecord } from './queue';

let dataDir: string;
let repo: ProjectRepository;
let bus: EventBus;
let queue: JobQueue;
let projectId: string;

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ave-queue-'));
  repo = new ProjectRepository(dataDir);
  bus = new EventBus();
  queue = new JobQueue(repo, bus);
  projectId = (await repo.create({ name: 'p', footageType: 'camera', language: 'en' })).project.id;
});
afterEach(() => fs.rm(dataDir, { recursive: true, force: true }));

const jobsFile = () => path.join(repo.dirOf(projectId), 'jobs.json');
const readJobs = async () => JSON.parse(await fs.readFile(jobsFile(), 'utf8')) as JobRecord[];
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error('timeout'); await tick(2); }
}

describe('EventBus', () => {
  it('delivers per project, unsubscribes, survives throwing subscribers', () => {
    const got: ServerEvent[] = [];
    bus.subscribe('a', () => { throw new Error('boom'); });
    const off = bus.subscribe('a', (e) => got.push(e));
    bus.subscribe('b', (e) => got.push(e));
    expect(() => bus.publish('a', { kind: 'project', projectId: 'a' })).not.toThrow();
    off();
    bus.publish('a', { kind: 'project', projectId: 'a' });
    expect(got).toEqual([{ kind: 'project', projectId: 'a' }]);
  });
});

describe('JobQueue', () => {
  it('runs two jobs sequentially (FIFO, never concurrently) and persists them', async () => {
    let active = 0; let maxActive = 0; const order: unknown[] = [];
    queue.register('analysis', async (job) => {
      active++; maxActive = Math.max(maxActive, active);
      order.push(job.payload);
      await tick(20);
      active--;
    });
    const a = queue.enqueue(projectId, 'analysis', 'A', 'a');
    const b = queue.enqueue(projectId, 'analysis', 'B', 'b');
    expect(a.status).toBe('queued');
    await queue.onIdle();
    expect(maxActive).toBe(1);
    expect(order).toEqual(['a', 'b']);
    const list = await queue.list(projectId);
    expect(list.map((j) => [j.id, j.status, j.progress])).toEqual([[a.id, 'done', 100], [b.id, 'done', 100]]);
    expect((await readJobs()).map((j) => j.status)).toEqual(['done', 'done']);
  });

  it('a throwing handler marks the job failed with the message; next job still runs', async () => {
    queue.register('export', async (job) => { if (job.payload === 'bad') throw new Error('disk full'); });
    const bad = queue.enqueue(projectId, 'export', 'bad', 'bad');
    const good = queue.enqueue(projectId, 'export', 'good', 'good');
    await queue.onIdle();
    const byId = new Map((await queue.list(projectId)).map((j) => [j.id, j]));
    expect(byId.get(bad.id)).toMatchObject({ status: 'failed', error: 'disk full' });
    expect(byId.get(good.id)?.status).toBe('done');
  });

  it('a job type without a handler fails', async () => {
    const j = queue.enqueue(projectId, 'preview', 'x', null);
    await queue.onIdle();
    expect((await queue.list(projectId)).find((r) => r.id === j.id)?.status).toBe('failed');
  });

  it('cancel aborts a running job (cancelled, not failed) and drops a queued one', async () => {
    let seenSignal: AbortSignal | undefined;
    const ran: unknown[] = [];
    queue.register('analysis', (job, ctx) => {
      ran.push(job.payload);
      seenSignal = ctx.signal;
      return new Promise<void>((_res, rej) => {
        ctx.signal.addEventListener('abort', () => rej(Object.assign(new Error('Aborted'), { name: 'AbortError' })));
      });
    });
    const a = queue.enqueue(projectId, 'analysis', 'A', 'a');
    const b = queue.enqueue(projectId, 'analysis', 'B', 'b');
    await until(() => seenSignal !== undefined);
    expect(queue.cancel(b.id)).toBe(true);
    expect((await queue.list(projectId)).find((j) => j.id === b.id)?.status).toBe('cancelled');
    expect(queue.cancel(a.id)).toBe(true);
    await queue.onIdle();
    expect(seenSignal?.aborted).toBe(true);
    expect(ran).toEqual(['a']);
    const st = Object.fromEntries((await readJobs()).map((j) => [j.id, j.status]));
    expect(st).toEqual({ [a.id]: 'cancelled', [b.id]: 'cancelled' });
    expect(queue.cancel(a.id)).toBe(false);
  });

  it('a cancelled job whose handler ignores the abort and resolves is still cancelled', async () => {
    let started = false;
    queue.register('analysis', async () => { started = true; await tick(30); });
    const a = queue.enqueue(projectId, 'analysis', 'A', null);
    await until(() => started);
    expect(queue.activeJobs(projectId).map((j) => j.id)).toEqual([a.id]);
    queue.cancel(a.id);
    await queue.onIdle();
    expect((await queue.list(projectId))[0]?.status).toBe('cancelled');
    expect(queue.activeJobs(projectId)).toEqual([]);
  });

  it('Review Focus 5: recover marks running (and queued) records interrupted; resume runs them again', async () => {
    const base = { projectId, label: 'L', progress: 40, createdAt: '2026-01-01T00:00:00.000Z' };
    const records: JobRecord[] = [
      { ...base, id: 'j-running', type: 'analysis', status: 'running', payload: { keys: ['audio'] } },
      { ...base, id: 'j-queued', type: 'analysis', status: 'queued', payload: { keys: ['probe'] } },
      { ...base, id: 'j-done', type: 'analysis', status: 'done', progress: 100, payload: {} },
    ];
    await fs.writeFile(jobsFile(), JSON.stringify(records));
    const ran: unknown[] = [];
    queue.register('analysis', async (job) => { ran.push(job.payload); });
    await queue.recover();
    const st = Object.fromEntries((await readJobs()).map((j) => [j.id, j.status]));
    expect(st).toEqual({ 'j-running': 'interrupted', 'j-queued': 'interrupted', 'j-done': 'done' });
    expect(ran).toEqual([]);

    const resumed = await queue.resume('j-running');
    expect(resumed).toMatchObject({ id: 'j-running', status: 'queued', progress: 0 });
    await queue.onIdle();
    expect(ran).toEqual([{ keys: ['audio'] }]);
    expect((await readJobs()).find((j) => j.id === 'j-running')?.status).toBe('done');
    await expect(queue.resume('j-done')).rejects.toThrow();
    await expect(queue.resume('nope')).rejects.toThrow();
  });

  it('resume re-runs a failed job and clears its error', async () => {
    let fail = true;
    queue.register('ingest', async () => { if (fail) throw new Error('nope'); });
    const j = queue.enqueue(projectId, 'ingest', 'i', { file: 'x' });
    await queue.onIdle();
    fail = false;
    await queue.resume(j.id);
    await queue.onIdle();
    const rec = (await queue.list(projectId)).find((r) => r.id === j.id);
    expect(rec?.status).toBe('done');
    expect(rec?.error).toBeUndefined();
  });

  it('throttles progress publishes to 4/s but always publishes 0, 100 and status changes', async () => {
    const events: JobRecord[] = [];
    bus.subscribe(projectId, (e) => { if (e.kind === 'job') events.push(structuredClone(e.job)); });
    queue.register('analysis', async (_job, ctx) => {
      for (let p = 0; p <= 100; p += 1) ctx.progress(p);
    });
    queue.enqueue(projectId, 'analysis', 'A', null);
    await queue.onIdle();
    const running = events.filter((e) => e.status === 'running').map((e) => e.progress);
    expect(running[0]).toBe(0);
    expect(running).toContain(100);
    expect(running.length).toBeLessThanOrEqual(4);
    expect(events.map((e) => e.status)).toEqual(expect.arrayContaining(['queued', 'running', 'done']));
    expect(events.at(-1)?.status).toBe('done');
  });

  it(`keeps at most ${JOBS_CAP} records per project`, async () => {
    queue.register('preview', async () => {});
    for (let i = 0; i < JOBS_CAP + 5; i++) queue.enqueue(projectId, 'preview', `p${i}`, i);
    await queue.onIdle();
    const list = await queue.list(projectId);
    expect(list).toHaveLength(JOBS_CAP);
    expect(list.at(-1)?.payload).toBe(JOBS_CAP + 4);
    expect(await readJobs()).toHaveLength(JOBS_CAP);
  });
});
