import { compose } from '@ave/core';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';
import { NOTHING_LEFT } from '../services/renderService';
import { HttpError, loadProject, type IdParams } from './http';

type JobParams = { jobId: string };

export function renderRoutes(app: FastifyInstance, ctx: AppContext): void {
  for (const mode of ['preview', 'export'] as const) {
    app.post<{ Params: IdParams }>(`/api/projects/:id/${mode}`, async (req, reply) => {
      const project = await loadProject(ctx, req.params.id);
      if (!(project.durationSec > 0)) throw new HttpError(409, 'The video is still being imported');
      if (compose(project).keptSegments.length === 0) throw new HttpError(409, NOTHING_LEFT);
      const job = ctx.render.enqueue(project.id, mode);
      return reply.code(202).send({ jobId: job.id });
    });
  }

  // Jobs are addressed by id alone: the queue keeps every record of this process in memory
  // (including failed ingest jobs whose project folder was deleted).
  const getJob = (jobId: string) => {
    const job = ctx.queue.get(jobId);
    if (!job) throw new HttpError(404, 'Job not found');
    return job;
  };

  app.get<{ Params: JobParams }>('/api/jobs/:jobId', async (req) => getJob(req.params.jobId));

  app.post<{ Params: JobParams }>('/api/jobs/:jobId/cancel', async (req) => {
    const job = getJob(req.params.jobId);
    if (!ctx.queue.cancel(job.id)) throw new HttpError(409, `Job is ${job.status} and cannot be cancelled`);
    return getJob(job.id);
  });

  app.post<{ Params: JobParams }>('/api/jobs/:jobId/resume', async (req, reply) => {
    const job = getJob(req.params.jobId);
    if (job.type === 'ingest') throw new HttpError(409, 'An import cannot be resumed; upload the file again');
    await loadProject(ctx, job.projectId);
    const resumed = await ctx.queue.resume(job.id); // JobStateError -> 409
    return reply.code(202).send(resumed);
  });
}
