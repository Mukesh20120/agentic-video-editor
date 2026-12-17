import fs from 'node:fs/promises';
import type { EventBus } from '../jobs/events';
import type { JobContext, JobQueue, JobRecord } from '../jobs/queue';
import { ingest } from '../media/ingest';
import type { ProjectRepository } from '../storage/projectRepo';
import { ProjectNotFoundError } from './analysisService';
import { ProjectLocks } from './operationService';

export interface IngestJobPayload {
  /** Absolute path of the uploaded temp file (inside the project dir, fixed name). */
  uploadPath: string;
}

/**
 * Registers the 'ingest' job handler. On success the project gets its duration from the source
 * probe, the probe is stored as analysis, and one baseline history entry is pushed (so the first
 * user edit is undoable). On failure (or cancel) the project folder is deleted and the error is
 * rethrown, so the job record keeps the readable message. The record itself stays queryable via
 * `queue.get(jobId)` (in memory) for the lifetime of the process — GET /api/jobs/:jobId.
 */
export function registerIngestJob(queue: JobQueue, repo: ProjectRepository, bus: EventBus): void {
  queue.register('ingest', async (job: JobRecord, ctx: JobContext) => {
    const projectId = job.projectId;
    const { uploadPath } = job.payload as IngestJobPayload;
    try {
      const info = await ingest(uploadPath, repo.dirOf(projectId), (p) => ctx.progress(p), ctx.signal);
      await repo.writeAnalysis(projectId, 'probe', info);
      await ProjectLocks.run(projectId, async () => {
        const p = await repo.get(projectId);
        if (!p) throw new ProjectNotFoundError(projectId);
        const saved = await repo.save({ ...p, durationSec: info.durationSec });
        await repo.pushHistory(saved);
      });
      bus.publish(projectId, { kind: 'project', projectId });
    } catch (e) {
      await deleteProject(repo, projectId).catch(() => {});
      bus.publish(projectId, { kind: 'project', projectId });
      throw e;
    }
  });
}

/**
 * repo.delete, retried: a concurrent jobs.json write (or a job that is just winding down) can
 * briefly re-populate the folder (ENOTEMPTY). Throws the last error if every attempt fails.
 */
export async function deleteProject(repo: ProjectRepository, projectId: string): Promise<void> {
  const dir = repo.dirOf(projectId);
  let last: unknown;
  for (let i = 0; i < 5; i++) {
    try {
      await ProjectLocks.run(projectId, () => repo.delete(projectId));
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
      return;
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  throw last;
}

/**
 * Startup cleanup (call after `queue.recover()`, before `ops.recover()`): deletes projects whose
 * import never finished: durationSec 0 and either an 'interrupted' ingest job, or a leftover
 * `upload.*` file with no live job. Returns the deleted ids.
 */
export async function cleanupIncompleteProjects(
  repo: ProjectRepository, queue: JobQueue, log: (msg: string) => void = () => {},
): Promise<string[]> {
  const deleted: string[] = [];
  for (const p of await repo.list()) {
    if (p.durationSec > 0) continue;
    // One bad project (e.g. an undeletable folder) must not stop the server from starting.
    try {
      const jobs = await queue.list(p.id);
      const interrupted = jobs.some((j) => j.type === 'ingest' && j.status === 'interrupted');
      let leftoverUpload = false;
      if (!interrupted && queue.activeJobs(p.id).length === 0) {
        const files = await fs.readdir(repo.dirOf(p.id)).catch(() => [] as string[]);
        leftoverUpload = files.some((f) => /^upload\.[a-z0-9]+$/.test(f));
      }
      if (!interrupted && !leftoverUpload) continue;
      await deleteProject(repo, p.id);
      deleted.push(p.id);
      log(`Deleted project ${p.id} ("${p.name}"): its import was interrupted`);
    } catch (e) {
      log(`Could not clean up incomplete project ${p.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return deleted;
}
