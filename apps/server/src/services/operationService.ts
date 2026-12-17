import { randomUUID } from 'node:crypto';
import {
  resultKey,
  type AiClient, type AnalysisKey, type AnalysisMap, type EditDelta, type Operation, type OperationContext,
  type OperationInstance, type OperationRegistry, type Project,
} from '@ave/core';
import type { EventBus } from '../jobs/events';
import type { JobContext, JobQueue, JobRecord } from '../jobs/queue';
import type { ProjectRepository } from '../storage/projectRepo';
import { ProjectNotFoundError, type AnalysisService } from './analysisService';

export { ProjectNotFoundError };

export interface ValidationIssue { path: PropertyKey[]; message: string }

/** Bad operation params (maps to HTTP 400). */
export class ValidationError extends Error {
  constructor(public readonly issues: ValidationIssue[], context = 'Invalid params') {
    super(`${context}: ${issues.map((i) => `${i.path.map(String).join('.') || '(root)'}: ${i.message}`).join('; ')}`);
    this.name = 'ValidationError';
  }
}
export class OperationNotFoundError extends Error {
  constructor(id: string) { super(`Operation not found: ${id}`); this.name = 'OperationNotFoundError'; }
}

const chains = new Map<string, Promise<unknown>>();
/**
 * Per-project async mutex (promise chain keyed by project id). Every read-modify-write of
 * project.json must go through it — including undo/redo callers. Not re-entrant: never nest `run`
 * for the same id.
 */
export const ProjectLocks = {
  run<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
    const prev = chains.get(projectId) ?? Promise.resolve();
    const result = prev.then(fn);
    const tail = result.then(() => undefined, () => undefined);
    chains.set(projectId, tail);
    void tail.then(() => { if (chains.get(projectId) === tail) chains.delete(projectId); });
    return result;
  },
};

export interface OperationPatch {
  /** Full params (merged over the operation's defaultParams), not a partial patch. */
  params?: unknown;
  enabled?: boolean;
  order?: number;
  /** Replaces overrides.restoredRemovalIds. */
  restoredRemovalIds?: string[];
}

export interface OperationJobPayload { operationId: string }

const errMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));
const abortError = () => Object.assign(new Error('Aborted'), { name: 'AbortError' });
const sameParams = (op: Operation<any>, a: unknown, b: unknown) => resultKey(op, a, {}) === resultKey(op, b, {});

type Outcome = 'ok' | 'missing' | 'stale';

export class OperationService {
  /** Running operation job id -> the op params it captured when it started (see enqueuePending). */
  private readonly runningParams = new Map<string, unknown>();

  constructor(
    private readonly repo: ProjectRepository,
    private readonly registry: OperationRegistry,
    private readonly analysis: AnalysisService,
    private readonly ai: AiClient,
    private readonly queue: JobQueue,
    private readonly bus: EventBus,
  ) {
    queue.register('operation', (job, ctx) => this.runJob(job, ctx));
  }

  /** Validates `{...defaultParams, ...params}` and returns the parsed (complete) params. */
  validateParams(op: Operation<any>, params: unknown): unknown {
    if (params !== undefined && (params === null || typeof params !== 'object' || Array.isArray(params))) {
      throw new ValidationError([{ path: [], message: 'params must be an object' }], `Invalid params for ${op.type}`);
    }
    const r = op.paramsSchema.safeParse({ ...(op.defaultParams as object), ...(params as object | undefined) });
    if (!r.success) {
      throw new ValidationError(r.error.issues.map((i) => ({ path: i.path, message: i.message })), `Invalid params for ${op.type}`);
    }
    return r.data;
  }

  async add(projectId: string, type: string, params?: unknown): Promise<OperationInstance> {
    const op = this.registry.get(type); // UnknownOperationError
    const parsed = this.validateParams(op, params);
    return ProjectLocks.run(projectId, async () => {
      const p = await this.load(projectId);
      const inst: OperationInstance = {
        id: randomUUID(), type, params: parsed, enabled: true,
        order: p.operations.reduce((m, o) => Math.max(m, o.order + 1), 0),
        overrides: { restoredRemovalIds: [] }, status: 'pending',
      };
      const inline = await this.runInline(p, op, inst);
      const saved = inline ?? inst;
      await this.commitUserEdit({ ...p, operations: [...p.operations, saved] });
      if (!inline) this.enqueue(projectId, op, inst.id);
      return structuredClone(saved);
    });
  }

  async update(projectId: string, opId: string, patch: OperationPatch): Promise<OperationInstance> {
    return ProjectLocks.run(projectId, async () => {
      const p = await this.load(projectId);
      const cur = p.operations.find((o) => o.id === opId);
      if (!cur) throw new OperationNotFoundError(opId);
      const op = this.registry.get(cur.type);
      const next: OperationInstance = structuredClone(cur);
      let rerun = false;
      if (patch.params !== undefined) {
        const parsed = this.validateParams(op, patch.params);
        if (!sameParams(op, parsed, cur.params)) {
          next.params = parsed;
          next.status = 'pending';
          delete next.result;
          delete next.resultKey;
          delete next.error;
          rerun = true;
        }
      }
      if (patch.enabled !== undefined) {
        if (typeof patch.enabled !== 'boolean') throw new ValidationError([{ path: ['enabled'], message: 'must be a boolean' }]);
        next.enabled = patch.enabled;
      }
      if (patch.order !== undefined) {
        if (!Number.isFinite(patch.order)) throw new ValidationError([{ path: ['order'], message: 'must be a number' }]);
        next.order = patch.order;
      }
      if (patch.restoredRemovalIds !== undefined) {
        const ids = patch.restoredRemovalIds;
        if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string')) {
          throw new ValidationError([{ path: ['restoredRemovalIds'], message: 'must be an array of strings' }]);
        }
        next.overrides = { ...next.overrides, restoredRemovalIds: [...ids] };
      }
      // A pending op (params just changed, or still waiting for its job) is completed inline when it can be.
      const inline = next.status === 'pending' ? await this.runInline(p, op, next) : undefined;
      const saved = inline ?? next;
      await this.commitUserEdit({ ...p, operations: p.operations.map((o) => (o.id === opId ? saved : o)) });
      if (rerun && !inline) this.enqueue(projectId, op, opId);
      return structuredClone(saved);
    });
  }

  /** Removes the instance and cancels its queued job (a running one finishes quietly). */
  async remove(projectId: string, opId: string): Promise<void> {
    await ProjectLocks.run(projectId, async () => {
      const p = await this.load(projectId);
      if (!p.operations.some((o) => o.id === opId)) throw new OperationNotFoundError(opId);
      await this.commitUserEdit({ ...p, operations: p.operations.filter((o) => o.id !== opId) });
      for (const j of this.jobsFor(projectId, opId)) if (j.status === 'queued') this.queue.cancel(j.id);
    });
  }

  /** Re-runs one operation (e.g. "Retry" after a failure). Not a history entry. */
  async rerun(projectId: string, opId: string): Promise<JobRecord> {
    return ProjectLocks.run(projectId, async () => {
      const p = await this.load(projectId);
      const cur = p.operations.find((o) => o.id === opId);
      if (!cur) throw new OperationNotFoundError(opId);
      const op = this.registry.get(cur.type);
      const next: OperationInstance = { ...cur, status: 'pending' };
      delete next.error;
      await this.repo.save({ ...p, operations: p.operations.map((o) => (o.id === opId ? next : o)) });
      this.publishProject(projectId);
      return this.enqueue(projectId, op, opId);
    });
  }

  /**
   * Enqueues a job for every `pending` operation that no active job covers (call after undo/redo,
   * which can leave ops pending). A queued job covers the op (it reads the params when it starts);
   * a running job covers it only if it captured the op's current params — one that captured older
   * params (undo/redo changed them meanwhile) will end 'stale', so the op needs a new job.
   */
  async enqueuePending(projectId: string): Promise<JobRecord[]> {
    const p = await this.load(projectId);
    return p.operations
      .filter((o) => o.status === 'pending' && !this.isCovered(projectId, o))
      .map((o) => this.enqueue(projectId, this.registry.get(o.type), o.id));
  }

  /**
   * Startup reconciliation (call after `queue.recover()`): ops left 'running' in project.json by a crash
   * go back to 'pending' (params kept, error cleared), then every pending op is enqueued.
   */
  async recover(): Promise<void> {
    for (const { id } of await this.repo.list()) {
      await ProjectLocks.run(id, async () => {
        const p = await this.repo.get(id);
        if (!p || !p.operations.some((o) => o.status === 'running')) return;
        const operations = p.operations.map((o): OperationInstance => {
          if (o.status !== 'running') return o;
          const next: OperationInstance = { ...o, status: 'pending' };
          delete next.error;
          return next;
        });
        await this.repo.save({ ...p, operations });
        this.publishProject(id);
      });
      await this.enqueuePending(id);
    }
  }

  /**
   * Job handler for 'operation' jobs (payload {operationId}). Failure handling: the error is recorded
   * on the operation (status 'failed', error = message; 'Cancelled' when aborted) and then rethrown so
   * the job record is marked failed/cancelled too. Deleted operations/projects and stale jobs (params changed meanwhile) finish quietly.
   */
  async runJob(job: JobRecord, ctx?: JobContext): Promise<void> {
    const { operationId } = (job.payload ?? {}) as Partial<OperationJobPayload>;
    const projectId = job.projectId;
    const signal = ctx?.signal ?? new AbortController().signal;
    const project = await this.repo.get(projectId);
    const inst = project?.operations.find((o) => o.id === operationId);
    if (!project || !inst || !operationId) return;
    this.runningParams.set(job.id, inst.params);
    try {
      await this.runCaptured(job, ctx, signal, project, inst, operationId);
    } finally {
      this.runningParams.delete(job.id);
    }
  }

  private async runCaptured(
    job: JobRecord, ctx: JobContext | undefined, signal: AbortSignal,
    project: Project, inst: OperationInstance, operationId: string,
  ): Promise<void> {
    const projectId = job.projectId;
    try {
      const op = this.registry.get(inst.type);
      const params = this.validateParams(op, inst.params);
      await this.analysis.ensure(projectId, op.requires, {
        signal, progress: (pct) => ctx?.progress(pct * 0.9),
      });
      const key = await this.resultKeyFor(projectId, op, params);
      const hit = await this.cachedResult(projectId, key);
      if (hit) {
        await this.finish(projectId, operationId, inst.params, { status: 'done', result: hit, resultKey: key });
        return;
      }
      if ((await this.finish(projectId, operationId, inst.params, { status: 'running' })) !== 'ok') return;

      const analyses = await this.readAnalyses(projectId, op);
      const missing = op.requires.find((k) => !analyses.has(k));
      if (missing) throw new Error(`Analysis '${missing}' is missing`);
      const delta = await this.execute(project, op, params, key, analyses, signal, (msg) => ctx?.warn(msg));
      await this.finish(projectId, operationId, inst.params, { status: 'done', result: delta, resultKey: key });
    } catch (e) {
      let outcome: Outcome;
      try {
        outcome = await this.finish(projectId, operationId, inst.params, {
          status: 'failed', error: signal.aborted ? 'Cancelled' : errMessage(e),
        });
      } catch (finishErr) {
        // Keep the original failure as the job error; attach the bookkeeping failure as its cause.
        if (e instanceof Error && e.cause === undefined) e.cause = finishErr;
        throw e;
      }
      // Deleted op, or params changed meanwhile (a newer job owns the op): nothing to report.
      if (outcome !== 'ok') return;
      throw e;
    }
  }

  // ---- internals ----

  /**
   * Inline fast path, called under the project lock by add/update: a non-AI op whose required
   * analyses are all cached is pure and takes milliseconds, so it is computed right here instead of
   * waiting behind the single job worker (spec §5.6: every toggle, restore or manual cut is reflected
   * immediately). Uses the same cache lookup and run code as the job handler. Returns the op as
   * 'done' (or 'failed' with the error, as the job path records it), or undefined when the op must be
   * queued (AI-capable, or an analysis still has to be computed).
   */
  private async runInline(p: Project, op: Operation<any>, inst: OperationInstance): Promise<OperationInstance | undefined> {
    if (op.aiCapable) return undefined;
    const analyses = await this.readAnalyses(p.id, op);
    if (op.requires.some((k) => !analyses.has(k))) return undefined;
    const next: OperationInstance = structuredClone(inst);
    try {
      const params = this.validateParams(op, inst.params);
      const key = await this.resultKeyFor(p.id, op, params);
      // Not cancellable (no job): these runs are synchronous-fast. Warnings have no job record to go to.
      const delta = (await this.cachedResult(p.id, key))
        ?? await this.execute(p, op, params, key, analyses, new AbortController().signal, () => {});
      next.status = 'done';
      next.result = delta;
      next.resultKey = key;
      delete next.error;
    } catch (e) {
      next.status = 'failed';
      next.error = errMessage(e);
      delete next.result;
      delete next.resultKey;
    }
    return next;
  }

  private async resultKeyFor(projectId: string, op: Operation<any>, params: unknown): Promise<string> {
    return resultKey(op, params, await this.repo.analysisVersions(projectId));
  }

  private async cachedResult(projectId: string, key: string): Promise<EditDelta | undefined> {
    return (await this.repo.resultCache(projectId)).get(key);
  }

  /** The op's required analyses that are cached (a missing one is simply absent from the map). */
  private async readAnalyses(projectId: string, op: Operation<any>): Promise<Map<AnalysisKey, unknown>> {
    const analyses = new Map<AnalysisKey, unknown>();
    for (const k of op.requires) {
      const v = await this.repo.readAnalysis(projectId, k);
      if (v !== undefined) analyses.set(k, v);
    }
    return analyses;
  }

  /** Runs the op and stores its result in the cache under `key` (shared by the job and inline paths). */
  private async execute(
    project: Project, op: Operation<any>, params: unknown, key: string,
    analyses: Map<AnalysisKey, unknown>, signal: AbortSignal, warn: (msg: string) => void,
  ): Promise<EditDelta> {
    const octx: OperationContext = {
      project,
      analysis: (<K extends AnalysisKey>(k: K): AnalysisMap[K] => {
        if (!op.requires.includes(k)) throw new Error(`Operation '${op.type}' did not declare analysis '${k}' in requires`);
        return analyses.get(k) as AnalysisMap[K];
      }),
      ai: this.ai,
      log: { info: () => {}, warn },
      signal,
    };
    const delta = await op.run(octx, params);
    if (signal.aborted) throw abortError();
    await this.repo.putResult(project.id, key, delta);
    return delta;
  }

  private async load(projectId: string): Promise<Project> {
    const p = await this.repo.get(projectId);
    if (!p) throw new ProjectNotFoundError(projectId);
    return p;
  }

  private async commitUserEdit(p: Project): Promise<void> {
    const saved = await this.repo.save(p);
    await this.repo.pushHistory(saved);
    this.publishProject(p.id);
  }

  private enqueue(projectId: string, op: Operation<any>, operationId: string): JobRecord {
    return this.queue.enqueue(projectId, 'operation', op.label, { operationId } satisfies OperationJobPayload);
  }

  private isCovered(projectId: string, o: OperationInstance): boolean {
    const op = this.registry.get(o.type);
    return this.jobsFor(projectId, o.id).some((j) => {
      if (j.status === 'queued' || !this.runningParams.has(j.id)) return true; // will read the current params
      return sameParams(op, this.runningParams.get(j.id), o.params);
    });
  }

  private jobsFor(projectId: string, opId: string): JobRecord[] {
    return this.queue.activeJobs(projectId, (j) => j.type === 'operation'
      && (j.payload as Partial<OperationJobPayload> | null)?.operationId === opId);
  }

  private publishProject(projectId: string): void {
    this.bus.publish(projectId, { kind: 'project', projectId });
  }

  /** Job-side status write (no history). Skips if the op is gone or its params changed since the job started. */
  private finish(
    projectId: string, opId: string, usedParams: unknown,
    patch: { status: OperationInstance['status']; result?: EditDelta; resultKey?: string; error?: string },
  ): Promise<Outcome> {
    return ProjectLocks.run(projectId, async () => {
      const p = await this.repo.get(projectId);
      const cur = p?.operations.find((o) => o.id === opId);
      if (!p || !cur) return 'missing';
      const op = this.registry.get(cur.type);
      if (!sameParams(op, cur.params, usedParams)) return 'stale';
      const next: OperationInstance = { ...cur, status: patch.status };
      if (patch.status === 'done') {
        next.result = patch.result;
        next.resultKey = patch.resultKey;
        delete next.error;
      } else if (patch.status === 'failed') {
        next.error = patch.error;
        delete next.result;
        delete next.resultKey;
      }
      await this.repo.save({ ...p, operations: p.operations.map((o) => (o.id === opId ? next : o)) });
      this.publishProject(projectId);
      return 'ok';
    });
  }
}
