import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { compose, type FootageType } from '@ave/core';
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';
import { deleteProject, type IngestJobPayload } from '../services/ingestService';
import { ProjectLocks } from '../services/operationService';
import { RENDER_FILE_RE } from '../services/renderService';
import { HttpError, loadProject, type IdParams } from './http';

export const ENGLISH_ONLY = 'Only English is supported in this version';
const FOOTAGE_TYPES: readonly FootageType[] = ['camera', 'screen', 'screen-webcam'];
const MAX_NAME = 200;

/** Validates the fields seen so far; throws 400 at the first bad value (fields may arrive before or after the file). */
function checkFields(fields: Record<string, string>): void {
  if (fields.language !== undefined && fields.language !== 'en') throw new HttpError(400, ENGLISH_ONLY);
  if (fields.footageType !== undefined && !FOOTAGE_TYPES.includes(fields.footageType as FootageType)) {
    throw new HttpError(400, `footageType must be one of ${FOOTAGE_TYPES.join(', ')}`);
  }
  if (fields.name !== undefined && fields.name.trim().length > MAX_NAME) throw new HttpError(400, `name is longer than ${MAX_NAME} characters`);
}

/** Lower-case alphanumeric extension of the uploaded filename, or 'mp4'. The name itself is never used. */
function safeExt(filename: string | undefined): string {
  const ext = path.extname(filename ?? '').slice(1).toLowerCase();
  return /^[a-z0-9]{1,10}$/.test(ext) ? ext : 'mp4';
}

export function projectRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/projects', async () => {
    const all = await ctx.repo.list();
    return all.map(({ id, name, durationSec, language, footageType, updatedAt, createdAt }) =>
      ({ id, name, durationSec, language, footageType, updatedAt, createdAt }));
  });

  app.post('/api/projects', async (req, reply) => {
    const fields: Record<string, string> = {};
    let projectId: string | undefined;
    let uploadPath: string | undefined;
    try {
      for await (const part of req.parts()) {
        if (part.type === 'file') {
          if (part.fieldname !== 'file' || uploadPath) { part.file.resume(); continue; }
          checkFields(fields);
          const { project, dir } = await ctx.repo.create({ name: 'Untitled', footageType: 'camera', language: 'en' });
          projectId = project.id;
          uploadPath = path.join(dir, `upload.${safeExt(part.filename)}`);
          await pipeline(part.file, createWriteStream(uploadPath));
        } else {
          fields[part.fieldname] = String(part.value ?? '');
          checkFields(fields);
        }
      }
      if (!projectId || !uploadPath) throw new HttpError(400, 'Missing file');
      const id = projectId;
      const name = fields.name?.trim() || 'Untitled';
      const footageType = (fields.footageType ?? 'camera') as FootageType;
      await ProjectLocks.run(id, async () => {
        const p = await loadProject(ctx, id);
        await ctx.repo.save({ ...p, name, footageType, language: 'en' });
      });
      const job = ctx.queue.enqueue(id, 'ingest', 'Import video', { uploadPath } satisfies IngestJobPayload);
      return reply.code(202).send({ projectId: id, jobId: job.id });
    } catch (e) {
      if (projectId) await ctx.repo.delete(projectId).catch(() => {});
      throw e;
    }
  });

  app.get<{ Params: IdParams }>('/api/projects/:id', async (req) => {
    const project = await loadProject(ctx, req.params.id);
    const id = project.id;
    const [history, jobs, transcript, latestPreview] = await Promise.all([
      ctx.repo.historyState(id), ctx.queue.list(id), ctx.repo.readAnalysis(id, 'transcript'), ctx.render.latestPreview(id),
    ]);
    return { project, decision: compose(project), history, jobs, transcript, latestPreview };
  });

  app.delete<{ Params: IdParams }>('/api/projects/:id', async (req, reply) => {
    const { id } = await loadProject(ctx, req.params.id);
    const active = ctx.queue.activeJobs(id);
    for (const j of active) ctx.queue.cancel(j.id);
    // Let an aborted running job finish its cleanup before the folder goes away.
    for (let i = 0; i < 200 && active.some((j) => ['queued', 'running'].includes(ctx.queue.get(j.id)?.status ?? '')); i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    await deleteProject(ctx.repo, id);
    ctx.bus.publish(id, { kind: 'project', projectId: id });
    return reply.code(204).send();
  });

  for (const action of ['undo', 'redo'] as const) {
    app.post<{ Params: IdParams }>(`/api/projects/:id/${action}`, async (req) => {
      const { id } = await loadProject(ctx, req.params.id);
      const moved = await ProjectLocks.run(id, () => (action === 'undo' ? ctx.repo.undo(id) : ctx.repo.redo(id)));
      if (!moved) throw new HttpError(409, `Nothing to ${action}`);
      await ctx.ops.enqueuePending(id);
      ctx.bus.publish(id, { kind: 'project', projectId: id });
      return { project: moved, decision: compose(moved), history: await ctx.repo.historyState(id) };
    });
  }

  // Media: only proxy.mp4 and finished preview/export files directly inside renders/ (Range supported).
  app.get<{ Params: IdParams & { '*': string }; Querystring: { download?: string } }>(
    '/api/projects/:id/media/*',
    async (req, reply) => {
      const rel = req.params['*'];
      const m = /^renders\/([^/\\]+)$/.exec(rel);
      const allowed = rel === 'proxy.mp4'
        || (m !== null && RENDER_FILE_RE.test(m[1]!) && !m[1]!.includes('..') && !m[1]!.includes('.tmp'));
      if (!allowed) throw new HttpError(404, 'Not found');
      const project = await loadProject(ctx, req.params.id);
      const dir = ctx.repo.dirOf(project.id);
      const st = await fs.stat(path.join(dir, rel)).catch(() => undefined);
      if (!st?.isFile()) throw new HttpError(404, 'Not found');
      // The whitelist guarantees a header-safe file name.
      if (req.query.download !== undefined) reply.header('content-disposition', `attachment; filename="${path.basename(rel)}"`);
      return reply.sendFile(rel, dir);
    },
  );
}
