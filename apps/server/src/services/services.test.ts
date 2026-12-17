import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  OperationRegistry, manualCut, type Analyzer, type Operation, type Transcriber, type Transcript,
} from '@ave/core';
import { FakeAiClient } from '../../../../packages/core/test/fakeAi';
import { ProjectRepository } from '../storage/projectRepo';
import { EventBus, type ServerEvent } from '../jobs/events';
import { JobQueue } from '../jobs/queue';
import { AnalysisCycleError, AnalysisService, transcriptAnalyzer } from './analysisService';
import { OperationNotFoundError, OperationService, ProjectLocks, ValidationError } from './operationService';

const TRANSCRIPT: Transcript = {
  language: 'en',
  words: [{ id: 'w0', text: 'hello', start: 1, end: 1.5, confidence: 0.9 }],
  sentences: [{ id: 's0', wordIds: ['w0'], start: 1, end: 1.5, text: 'hello' }],
};

let dataDir: string;
let repo: ProjectRepository;
let projectId: string;
let ran: string[];
let transcriberCalls: { wavPath: string; language: string }[];

const fakeAudio: Analyzer<'audio'> = {
  key: 'audio', dependsOn: [],
  async run({ projectDir, onProgress }) { ran.push('audio'); onProgress(50); return { wavPath: path.join(projectDir, 'a.wav') }; },
};
const fakeProbe: Analyzer<'probe'> = {
  key: 'probe', dependsOn: [],
  async run() { ran.push('probe'); return { durationSec: 10, fps: 30, width: 1920, height: 1080, hasAudio: true }; },
};
const fakeTranscriber: Transcriber = {
  async transcribe(wavPath, opts) {
    ran.push('transcript');
    transcriberCalls.push({ wavPath, language: opts.language });
    opts.onProgress(50);
    return TRANSCRIPT;
  },
};

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ave-svc-'));
  repo = new ProjectRepository(dataDir);
  projectId = (await repo.create({ name: 'p', footageType: 'camera', language: 'en' })).project.id;
  ran = [];
  transcriberCalls = [];
});
afterEach(() => fs.rm(dataDir, { recursive: true, force: true }));

const noCtx = () => ({ signal: new AbortController().signal, progress: () => {} });

describe('AnalysisService', () => {
  it("ensure(['transcript']) runs audio then transcript; a second ensure runs nothing", async () => {
    const svc = new AnalysisService(repo, [fakeAudio, fakeProbe], fakeTranscriber);
    const progress: number[] = [];
    await svc.ensure(projectId, ['transcript'], { signal: new AbortController().signal, progress: (p) => progress.push(p) });
    expect(ran).toEqual(['audio', 'transcript']);
    expect(transcriberCalls).toEqual([{ wavPath: path.join(repo.dirOf(projectId), 'a.wav'), language: 'en' }]);
    expect(await repo.readAnalysis(projectId, 'transcript')).toEqual(TRANSCRIPT);
    expect(progress).toContain(25);
    expect(progress).toContain(75);
    expect(progress.at(-1)).toBe(100);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));

    ran = [];
    await svc.ensure(projectId, ['transcript', 'audio'], noCtx());
    expect(ran).toEqual([]);
  });

  it('transcriptAnalyzer depends on audio', () => {
    expect(transcriptAnalyzer(fakeTranscriber)).toMatchObject({ key: 'transcript', dependsOn: ['audio'] });
  });

  it('throws on a dependency cycle and on an unknown analyzer', async () => {
    const a: Analyzer<'probe'> = { ...fakeProbe, dependsOn: ['silences'] };
    const b: Analyzer<'silences'> = { key: 'silences', dependsOn: ['probe'], run: async () => [] };
    const svc = new AnalysisService(repo, [a, b], fakeTranscriber);
    await expect(svc.ensure(projectId, ['silences'], noCtx())).rejects.toBeInstanceOf(AnalysisCycleError);
    await expect(new AnalysisService(repo, [], undefined).ensure(projectId, ['probe'], noCtx())).rejects.toThrow(/probe/);
  });

  it('stops before running when the signal is already aborted', async () => {
    const svc = new AnalysisService(repo, [fakeAudio], fakeTranscriber);
    const ac = new AbortController(); ac.abort();
    await expect(svc.ensure(projectId, ['transcript'], { signal: ac.signal, progress: () => {} })).rejects.toThrow();
    expect(ran).toEqual([]);
  });
});

// ---- operations ----
const aiSchema = z.object({ cut: z.number() });
const aiOp: Operation<{ tag: string; strength: 'low' | 'high' }> = {
  type: 'ai-op', label: 'AI op', description: 'uses AI', version: 1,
  paramsSchema: z.object({ tag: z.string(), strength: z.enum(['low', 'high']) }),
  defaultParams: { tag: 'x', strength: 'low' },
  requires: ['transcript'], aiCapable: true,
  async run(ctx, params) {
    const words = ctx.analysis('transcript').words;
    const res = await ctx.ai.structured({ system: 's', prompt: `${params.tag}:${words.length}`, schema: aiSchema });
    ctx.log.warn('a warning');
    return { removals: [{ id: `r-${params.tag}`, start: res.cut, end: res.cut + 1, reason: params.strength }] };
  },
};
const detOp: Operation<Record<string, never>> = {
  type: 'det-op', label: 'Deterministic', description: 'no AI', version: 1,
  paramsSchema: z.object({}) as unknown as Operation<Record<string, never>>['paramsSchema'],
  defaultParams: {}, requires: ['probe'], aiCapable: false,
  async run(ctx) { return { removals: [{ id: 'd0', start: 0, end: ctx.analysis('probe').durationSec / 10, reason: 'det' }] }; },
};
const sneakyOp: Operation<Record<string, never>> = {
  ...detOp, type: 'sneaky-op', requires: [],
  async run(ctx) { ctx.analysis('transcript'); return {}; },
};

describe('OperationService', () => {
  let bus: EventBus;
  let queue: JobQueue;
  let ai: FakeAiClient;
  let aiFails: boolean;
  let ops: OperationService;
  let events: ServerEvent[];

  beforeEach(() => {
    bus = new EventBus();
    events = [];
    bus.subscribe(projectId, (e) => events.push(e));
    queue = new JobQueue(repo, bus);
    aiFails = false;
    ai = new FakeAiClient(() => { if (aiFails) throw new Error('401 invalid token'); return { cut: 2 }; });
    const registry = new OperationRegistry();
    registry.register(aiOp); registry.register(detOp); registry.register(sneakyOp);
    const analysis = new AnalysisService(repo, [fakeAudio, fakeProbe], fakeTranscriber);
    ops = new OperationService(repo, registry, analysis, ai, queue, bus);
  });

  const project = async () => (await repo.get(projectId))!;
  const opById = async (id: string) => (await project()).operations.find((o) => o.id === id);

  it('runs an operation: ensures requires, stores the result, publishes project events', async () => {
    const inst = await ops.add(projectId, 'ai-op', { tag: 'a' });
    expect(inst).toMatchObject({ type: 'ai-op', status: 'pending', enabled: true, params: { tag: 'a', strength: 'low' } });
    await queue.onIdle();
    const done = await opById(inst.id);
    expect(done?.status).toBe('done');
    expect(done?.result).toEqual({ removals: [{ id: 'r-a', start: 2, end: 3, reason: 'low' }] });
    expect(done?.resultKey).toMatch(/^[0-9a-f]{16}$/);
    expect(ran).toEqual(['audio', 'transcript']);
    expect(events.some((e) => e.kind === 'project')).toBe(true);
    const job = (await queue.list(projectId))[0];
    expect(job).toMatchObject({ type: 'operation', status: 'done', payload: { operationId: inst.id } });
    expect(job?.warnings).toEqual(['a warning']);
  });

  it("an AI failure ('401 invalid token') fails only that operation; re-running after a fix succeeds", async () => {
    aiFails = true;
    const bad = await ops.add(projectId, 'ai-op');
    const good = await ops.add(projectId, 'det-op');
    await queue.onIdle();
    const badOp = await opById(bad.id);
    expect(badOp?.status).toBe('failed');
    expect(badOp?.error).toContain('401');
    expect((await opById(good.id))?.status).toBe('done');
    const badJob = (await queue.list(projectId)).find((j) => (j.payload as { operationId: string }).operationId === bad.id)!;
    expect(badJob.status).toBe('failed');
    expect(badJob.error).toContain('401');

    aiFails = false;
    await queue.resume(badJob.id);
    await queue.onIdle();
    const fixed = await opById(bad.id);
    expect(fixed?.status).toBe('done');
    expect(fixed?.error).toBeUndefined();

    // rerun() also re-enqueues (served from the cache now)
    await ops.rerun(projectId, bad.id);
    await queue.onIdle();
    expect((await opById(bad.id))?.status).toBe('done');
    expect(ai.calls).toHaveLength(2);
  });

  it('adding the same type with the same params twice is a cache hit (AI called once)', async () => {
    const a = await ops.add(projectId, 'ai-op', { tag: 'same' });
    await queue.onIdle();
    const b = await ops.add(projectId, 'ai-op', { tag: 'same', strength: 'low' });
    await queue.onIdle();
    expect(ai.calls).toHaveLength(1);
    const [ra, rb] = [await opById(a.id), await opById(b.id)];
    expect(rb?.status).toBe('done');
    expect(rb?.resultKey).toBe(ra?.resultKey);
    expect(rb?.result).toEqual(ra?.result);
  });

  it('invalid params throw ValidationError and change nothing', async () => {
    await expect(ops.add(projectId, 'ai-op', { strength: 'extreme' })).rejects.toBeInstanceOf(ValidationError);
    await expect(ops.add(projectId, 'ai-op', { strength: 'extreme' })).rejects.toThrow(/strength/);
    expect((await project()).operations).toEqual([]);
    expect(await queue.list(projectId)).toEqual([]);
    await expect(ops.add(projectId, 'nope')).rejects.toThrow(/Unknown operation/);
  });

  it('update: params change re-runs; enabled/order/restoredRemovalIds do not; every mutation pushes history', async () => {
    const inst = await ops.add(projectId, 'ai-op', { tag: 'a' });
    await queue.onIdle();
    expect(await repo.historyState(projectId)).toEqual({ canUndo: false, canRedo: false });

    const upd = await ops.update(projectId, inst.id, { enabled: false, order: 5, restoredRemovalIds: ['r-a'] });
    expect(upd).toMatchObject({ enabled: false, order: 5, overrides: { restoredRemovalIds: ['r-a'] }, status: 'done' });
    await queue.onIdle();
    expect(await queue.list(projectId)).toHaveLength(1);
    expect(await repo.historyState(projectId)).toEqual({ canUndo: true, canRedo: false });

    await expect(ops.update(projectId, inst.id, { params: { tag: 5 } })).rejects.toBeInstanceOf(ValidationError);
    const re = await ops.update(projectId, inst.id, { params: { tag: 'b' } });
    expect(re).toMatchObject({ status: 'pending', params: { tag: 'b', strength: 'low' } });
    expect(re.result).toBeUndefined();
    await queue.onIdle();
    expect(await queue.list(projectId)).toHaveLength(2);
    expect((await opById(inst.id))?.result?.removals?.[0]?.id).toBe('r-b');
    expect(ai.calls).toHaveLength(2);

    // undo goes back to the 'a' params; job-made status changes are not history entries
    const undone = await repo.undo(projectId);
    expect(undone?.operations[0]).toMatchObject({ params: { tag: 'a', strength: 'low' }, status: 'done' });
  });

  it('remove deletes the instance and cancels its queued job', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    queue.register('preview', () => gate); // keeps the worker busy so the op job stays queued
    queue.enqueue(projectId, 'preview', 'busy', null);
    const inst = await ops.add(projectId, 'det-op');
    await ops.remove(projectId, inst.id);
    release();
    await queue.onIdle();
    expect((await project()).operations).toEqual([]);
    expect((await queue.list(projectId)).map((j) => [j.type, j.status])).toEqual([['preview', 'done'], ['operation', 'cancelled']]);
    await expect(ops.remove(projectId, inst.id)).rejects.toBeInstanceOf(OperationNotFoundError);
  });

  it('runJob finishes quietly when the op was deleted before the job ran', async () => {
    const inst = await ops.add(projectId, 'det-op');
    await queue.onIdle();
    await ops.remove(projectId, inst.id);
    const job = (await queue.list(projectId))[0]!;
    await expect(ops.runJob(job)).resolves.toBeUndefined();
  });

  it('a stale failing job (params changed while it ran) finishes quietly; the newer job wins', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let first = true;
    ai = new FakeAiClient(async () => {
      if (first) { first = false; await gate; throw new Error('401 invalid token'); }
      return { cut: 7 };
    });
    const registry = new OperationRegistry();
    registry.register(aiOp);
    const q2 = new JobQueue(repo, bus);
    const svc = new OperationService(repo, registry, new AnalysisService(repo, [fakeAudio], fakeTranscriber), ai, q2, bus);
    const inst = await svc.add(projectId, 'ai-op', { tag: 'a' });
    const end = Date.now() + 2000;
    while (ai.calls.length === 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 2));
    await svc.update(projectId, inst.id, { params: { tag: 'b' } });
    release();
    await q2.onIdle();
    const jobs = await q2.list(projectId);
    expect(jobs.map((j) => j.status)).toEqual(['done', 'done']);
    expect(await opById(inst.id)).toMatchObject({ status: 'done', params: { tag: 'b' } });
    expect((await opById(inst.id))?.result?.removals?.[0]).toMatchObject({ id: 'r-b', start: 7 });
  });

  it('undo while the op job is running: the op is re-enqueued and ends done with the restored params', async () => {
    const inst = await ops.add(projectId, 'ai-op', { tag: 'a' });
    await queue.onIdle();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    ai = new FakeAiClient(async () => { await gate; return { cut: 9 }; });
    const registry = new OperationRegistry();
    registry.register(aiOp);
    const q2 = new JobQueue(repo, bus);
    const svc = new OperationService(repo, registry, new AnalysisService(repo, [fakeAudio], fakeTranscriber), ai, q2, bus);
    await svc.update(projectId, inst.id, { params: { tag: 'b' } });
    const end = Date.now() + 2000;
    while (ai.calls.length === 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 2));
    expect(ai.calls).toHaveLength(1); // the 'b' job is running (blocked in the AI call)

    await ProjectLocks.run(projectId, () => repo.undo(projectId));
    expect(await svc.enqueuePending(projectId)).toHaveLength(1);
    release();
    await q2.onIdle();
    const op = await opById(inst.id);
    expect(op).toMatchObject({ status: 'done', params: { tag: 'a', strength: 'low' } });
    expect(op?.result?.removals?.[0]?.id).toBe('r-a');
    expect(ai.calls).toHaveLength(1); // 'a' came from the result cache
  });

  describe('inline fast path (non-AI ops with cached analyses)', () => {
    let release: () => void;
    let svc: OperationService;
    let q2: JobQueue;
    const THREE_WORDS: Transcript = {
      language: 'en',
      words: ['a', 'b', 'c'].map((t, i) => ({ id: `w${i}`, text: ` ${t}`, start: i, end: i + 0.5, confidence: 1 })),
      sentences: [],
    };
    const boomOp: Operation<Record<string, never>> = {
      ...detOp, type: 'boom-op', requires: ['transcript'],
      async run() { throw new Error('boom'); },
    };

    beforeEach(async () => {
      await repo.writeAnalysis(projectId, 'transcript', THREE_WORDS);
      const registry = new OperationRegistry();
      registry.register(manualCut); registry.register(aiOp); registry.register(detOp); registry.register(boomOp);
      q2 = new JobQueue(repo, bus);
      svc = new OperationService(repo, registry, new AnalysisService(repo, [fakeAudio, fakeProbe], fakeTranscriber), ai, q2, bus);
      const gate = new Promise<void>((r) => { release = r; });
      q2.register('preview', () => gate); // a slow job holds the single worker
      q2.enqueue(projectId, 'preview', 'busy', null);
    });
    afterEach(async () => { release(); await q2.onIdle(); });

    const opJobs = async () => (await q2.list(projectId)).filter((j) => j.type === 'operation');

    it('add and a params PATCH of manual-cut return the op done with its removals while the queue is busy', async () => {
      const added = await svc.add(projectId, 'manual-cut', { spans: [{ fromWordId: 'w0', toWordId: 'w0' }] });
      expect(added).toMatchObject({ status: 'done' });
      expect(added.result?.removals?.map((r) => r.id)).toEqual(['manual-cut:w0-w0']);
      expect(added.resultKey).toMatch(/^[0-9a-f]{16}$/);
      events.length = 0;

      const patched = await svc.update(projectId, added.id, {
        params: { spans: [{ fromWordId: 'w0', toWordId: 'w0' }, { fromWordId: 'w2', toWordId: 'w1' }] },
      });
      expect(patched).toMatchObject({ status: 'done' });
      expect(patched.result?.removals?.map((r) => r.id)).toEqual(['manual-cut:w0-w0', 'manual-cut:w1-w2']);
      expect(await opById(added.id)).toMatchObject({ status: 'done', result: patched.result, resultKey: patched.resultKey });
      expect(events.some((e) => e.kind === 'project')).toBe(true);
      expect(await opJobs()).toEqual([]); // nothing queued behind the slow job
      expect(await repo.historyState(projectId)).toEqual({ canUndo: true, canRedo: false });

      // undo restores the earlier result from the cache (the snapshot carries its resultKey)
      const undone = await repo.undo(projectId);
      expect(undone?.operations[0]).toMatchObject({ status: 'done', resultKey: added.resultKey });
    });

    it('an enable PATCH on a pending op completes it inline', async () => {
      const p = await project();
      await repo.save({ ...p, operations: [{
        id: 'op-p', type: 'manual-cut', params: { spans: [{ fromWordId: 'w1', toWordId: 'w1' }] }, enabled: false, order: 0,
        overrides: { restoredRemovalIds: [] }, status: 'pending',
      }] });
      const upd = await svc.update(projectId, 'op-p', { enabled: true });
      expect(upd).toMatchObject({ status: 'done', enabled: true });
      expect(upd.result?.removals?.map((r) => r.id)).toEqual(['manual-cut:w1-w1']);
    });

    it('an inline run that throws marks the op failed with the error, without a job', async () => {
      const inst = await svc.add(projectId, 'boom-op');
      expect(inst).toMatchObject({ status: 'failed', error: 'boom' });
      expect(inst.result).toBeUndefined();
      expect(await opById(inst.id)).toMatchObject({ status: 'failed', error: 'boom' });
      expect(await opJobs()).toEqual([]);
    });

    it('AI ops and ops whose analyses are not cached are still queued', async () => {
      const a = await svc.add(projectId, 'ai-op');
      const d = await svc.add(projectId, 'det-op'); // requires probe, not cached yet
      expect(a.status).toBe('pending');
      expect(d.status).toBe('pending');
      expect((await opJobs()).map((j) => (j.payload as { operationId: string }).operationId)).toEqual([a.id, d.id]);
    });
  });

  it('enqueuePending does not duplicate jobs for ops that already have one', async () => {
    const inst = await ops.add(projectId, 'det-op');
    expect(await ops.enqueuePending(projectId)).toEqual([]);
    await queue.onIdle();
    expect((await queue.list(projectId)).filter((j) => (j.payload as { operationId: string }).operationId === inst.id)).toHaveLength(1);
  });

  it('crash recovery: an op left running in project.json ends done after queue.recover() + ops.recover()', async () => {
    const opId = 'op-crashed';
    const p = await project();
    await repo.save({ ...p, operations: [{
      id: opId, type: 'det-op', params: {}, enabled: true, order: 0,
      overrides: { restoredRemovalIds: [] }, status: 'running', error: 'old',
    }] });
    await fs.writeFile(path.join(repo.dirOf(projectId), 'jobs.json'), JSON.stringify([{
      id: 'j-old', projectId, type: 'operation', label: 'Deterministic', status: 'running', progress: 10,
      payload: { operationId: opId }, createdAt: '2026-01-01T00:00:00.000Z',
    }]));
    await queue.recover();
    await ops.recover();
    await ops.recover(); // idempotent: no second job
    await queue.onIdle();
    const op = await opById(opId);
    expect(op?.status).toBe('done');
    expect(op?.error).toBeUndefined();
    expect(op?.result?.removals?.[0]?.id).toBe('d0');
    const jobs = (await queue.list(projectId)).filter((j) => (j.payload as { operationId: string }).operationId === opId);
    expect(jobs.map((j) => [j.id === 'j-old', j.status])).toEqual([[true, 'interrupted'], [false, 'done']]);
  });

  it('analysis(k) outside requires throws and fails the operation', async () => {
    const inst = await ops.add(projectId, 'sneaky-op');
    await queue.onIdle();
    expect((await opById(inst.id))).toMatchObject({ status: 'failed' });
    expect((await opById(inst.id))?.error).toMatch(/transcript/);
  });

  it('serializes concurrent mutations on one project (no lost updates)', async () => {
    await Promise.all([ops.add(projectId, 'det-op'), ops.add(projectId, 'det-op'), ops.add(projectId, 'det-op')]);
    await queue.onIdle();
    const p = await project();
    expect(p.operations).toHaveLength(3);
    expect(p.operations.map((o) => o.order)).toEqual([0, 1, 2]);
    expect(p.operations.every((o) => o.status === 'done')).toBe(true);
  });
});

