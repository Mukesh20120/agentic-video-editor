import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { readJson, writeJsonAtomic } from '../storage/atomic';
import type { ProjectRepository } from '../storage/projectRepo';
import type { EventBus } from './events';

export type JobType = 'ingest' | 'analysis' | 'operation' | 'preview' | 'export';
export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'interrupted' | 'cancelled';

export interface JobRecord {
  id: string;
  projectId: string;
  type: JobType;
  label: string;
  status: JobStatus;
  /** 0..100 */
  progress: number;
  error?: string;
  /** Non-fatal warnings recorded by the handler via `ctx.warn`. */
  warnings?: string[];
  payload: unknown;
  createdAt: string;
}

export interface JobContext {
  signal: AbortSignal;
  /** 0..100; publishes are throttled (see PROGRESS_INTERVAL_MS). */
  progress(pct: number): void;
  /** Records a non-fatal warning on the job record. */
  warn(msg: string): void;
}

export type JobHandler = (job: JobRecord, ctx: JobContext) => Promise<void>;

/** Records kept per project in jobs.json (oldest finished ones are dropped first). */
export const JOBS_CAP = 50;
/** At most 4 progress publishes per second. */
export const PROGRESS_INTERVAL_MS = 250;
const RESUMABLE: readonly JobStatus[] = ['interrupted', 'failed', 'cancelled'];
const ACTIVE: readonly JobStatus[] = ['queued', 'running'];

export class JobNotFoundError extends Error {
  constructor(id: string) { super(`Job not found: ${id}`); this.name = 'JobNotFoundError'; }
}
export class JobStateError extends Error {
  constructor(message: string) { super(message); this.name = 'JobStateError'; }
}

const errMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Single-worker FIFO job queue. Records persist to `<projectDir>/jobs.json` on every status change
 * (progress-only updates are published but not persisted). Queued jobs live in memory only, so
 * `recover()` marks both `running` and `queued` records from a previous process as `interrupted`.
 */
export class JobQueue {
  private readonly handlers = new Map<JobType, JobHandler>();
  private readonly records = new Map<string, JobRecord[]>();
  private readonly byId = new Map<string, JobRecord>();
  private readonly loads = new Map<string, Promise<void>>();
  private readonly writes = new Map<string, Promise<void>>();
  private readonly pending: string[] = [];
  private current: { job: JobRecord; controller: AbortController; lastPublish: number; lastPct: number } | undefined;
  private pumping = false;
  private idleWaiters: (() => void)[] = [];

  constructor(private readonly repo: ProjectRepository, private readonly bus: EventBus) {}

  register(type: JobType, handler: JobHandler): void {
    this.handlers.set(type, handler);
  }

  /** Synchronous; the record is persisted and the worker scheduled asynchronously. Returns a snapshot. */
  enqueue(projectId: string, type: JobType, label: string, payload: unknown): JobRecord {
    this.repo.dirOf(projectId); // throws InvalidProjectIdError
    const job: JobRecord = {
      id: randomUUID(), projectId, type, label, status: 'queued', progress: 0, payload,
      createdAt: new Date().toISOString(),
    };
    let list = this.records.get(projectId);
    if (!list) { list = []; this.records.set(projectId, list); }
    list.push(job);
    this.byId.set(job.id, job);
    this.pending.push(job.id);
    this.changed(job);
    this.schedule();
    return structuredClone(job);
  }

  /** queued → cancelled at once; running → abort signal (final status 'cancelled'). False if not active. */
  cancel(jobId: string): boolean {
    const job = this.byId.get(jobId);
    if (!job) return false;
    if (job.status === 'queued') {
      job.status = 'cancelled';
      this.changed(job);
      return true;
    }
    if (job.status === 'running' && this.current?.job === job) {
      this.current.controller.abort();
      return true;
    }
    return false;
  }

  async list(projectId: string): Promise<JobRecord[]> {
    await this.ensureLoaded(projectId);
    return structuredClone(this.records.get(projectId) ?? []);
  }

  /** Queued or running jobs of this process for a project (oldest first), optionally filtered. */
  activeJobs(projectId: string, filter: (job: JobRecord) => boolean = () => true): JobRecord[] {
    return (this.records.get(projectId) ?? [])
      .filter((j) => ACTIVE.includes(j.status) && this.isLive(j) && filter(j))
      .map((j) => structuredClone(j));
  }

  get(jobId: string): JobRecord | undefined {
    const j = this.byId.get(jobId);
    return j && structuredClone(j);
  }

  /** Call once at startup, before enqueueing: running/queued records left by a previous process → interrupted. */
  async recover(): Promise<void> {
    for (const p of await this.repo.list()) {
      await this.ensureLoaded(p.id);
      let dirty = false;
      for (const job of this.records.get(p.id) ?? []) {
        if (ACTIVE.includes(job.status) && !this.isLive(job)) {
          job.status = 'interrupted';
          dirty = true;
        }
      }
      if (dirty) await this.persist(p.id);
    }
  }

  /** Re-queues an interrupted, failed or cancelled job (same id and payload). */
  async resume(jobId: string): Promise<JobRecord> {
    const job = this.byId.get(jobId);
    if (!job) throw new JobNotFoundError(jobId);
    if (!RESUMABLE.includes(job.status)) throw new JobStateError(`Job ${jobId} is ${job.status} and cannot be resumed`);
    job.status = 'queued';
    job.progress = 0;
    delete job.error;
    delete job.warnings;
    this.pending.push(job.id);
    this.changed(job);
    this.schedule();
    return structuredClone(job);
  }

  /** Resolves once no job is queued or running and all jobs.json writes have settled. */
  async onIdle(): Promise<void> {
    for (;;) {
      if (this.busy()) { await new Promise<void>((r) => this.idleWaiters.push(r)); continue; }
      const chains = [...this.writes.values()];
      await Promise.all(chains);
      if (!this.busy() && [...this.writes.values()].every((w, i) => w === chains[i])) return;
    }
  }

  // ---- internals ----
  private busy(): boolean {
    return this.pumping || this.pending.length > 0;
  }

  private isLive(job: JobRecord): boolean {
    return this.current?.job === job || this.pending.includes(job.id);
  }

  private schedule(): void {
    queueMicrotask(() => void this.pump());
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.pending.length > 0) {
        const job = this.byId.get(this.pending.shift()!);
        if (job && job.status === 'queued') await this.runOne(job);
      }
    } finally {
      this.pumping = false;
      const waiters = this.idleWaiters;
      this.idleWaiters = [];
      for (const w of waiters) w();
    }
  }

  private async runOne(job: JobRecord): Promise<void> {
    const controller = new AbortController();
    job.status = 'running';
    job.progress = 0;
    delete job.error;
    const cur = { job, controller, lastPublish: Date.now(), lastPct: 0 };
    this.current = cur;
    this.changed(job);
    const ctx: JobContext = {
      signal: controller.signal,
      progress: (pct) => {
        if (this.current !== cur || job.status !== 'running' || !Number.isFinite(pct)) return;
        const p = Math.min(100, Math.max(0, pct));
        job.progress = p;
        const now = Date.now();
        if (p === cur.lastPct) return;
        if (p === 0 || p === 100 || now - cur.lastPublish >= PROGRESS_INTERVAL_MS) {
          cur.lastPublish = now;
          cur.lastPct = p;
          this.publish(job);
        }
      },
      warn: (msg) => { (job.warnings ??= []).push(msg); },
    };
    try {
      const handler = this.handlers.get(job.type);
      if (!handler) throw new Error(`No handler registered for job type '${job.type}'`);
      await handler(structuredClone(job), ctx);
      if (controller.signal.aborted) {
        job.status = 'cancelled';
      } else {
        job.status = 'done';
        job.progress = 100;
      }
    } catch (e) {
      if (controller.signal.aborted) {
        job.status = 'cancelled';
      } else {
        job.status = 'failed';
        job.error = errMessage(e);
      }
    } finally {
      this.current = undefined;
      this.changed(job);
    }
  }

  private changed(job: JobRecord): void {
    void this.persist(job.projectId);
    this.publish(job);
  }

  private publish(job: JobRecord): void {
    this.bus.publish(job.projectId, { kind: 'job', job: structuredClone(job) });
  }

  private ensureLoaded(projectId: string): Promise<void> {
    let p = this.loads.get(projectId);
    if (!p) {
      p = (async () => {
        const disk = await readJson<JobRecord[]>(this.fileOf(projectId));
        const fresh = (Array.isArray(disk) ? disk : []).filter((j) => j && typeof j.id === 'string' && !this.byId.has(j.id));
        for (const j of fresh) this.byId.set(j.id, j);
        this.records.set(projectId, [...fresh, ...(this.records.get(projectId) ?? [])]);
      })();
      this.loads.set(projectId, p);
    }
    return p;
  }

  private fileOf(projectId: string): string {
    return path.join(this.repo.dirOf(projectId), 'jobs.json');
  }

  private persist(projectId: string): Promise<void> {
    const prev = this.writes.get(projectId) ?? Promise.resolve();
    const next = prev.then(async () => {
      await this.ensureLoaded(projectId);
      const list = this.records.get(projectId) ?? [];
      while (list.length > JOBS_CAP) {
        const i = list.findIndex((j) => !ACTIVE.includes(j.status));
        if (i < 0) break;
        this.byId.delete(list[i]!.id);
        list.splice(i, 1);
      }
      await writeJsonAtomic(this.fileOf(projectId), list);
    }).catch((e: unknown) => {
      // The project folder may have been deleted meanwhile; nothing to persist then.
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.error(`jobs.json write failed for ${projectId}:`, e);
    });
    this.writes.set(projectId, next);
    return next;
  }
}
