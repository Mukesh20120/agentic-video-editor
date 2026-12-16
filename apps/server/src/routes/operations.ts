import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import { loadProject, parseBody, type IdParams } from './http';

const AddBody = z.object({ type: z.string().min(1), params: z.unknown().optional() });
const PatchBody = z.object({
  params: z.unknown().optional(),
  enabled: z.boolean().optional(),
  order: z.number().finite().optional(),
  restoredRemovalIds: z.array(z.string()).optional(),
});

type OpParams = IdParams & { opId: string };

export function operationRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/operations', async () => ctx.registry.describe());

  app.post<{ Params: IdParams }>('/api/projects/:id/operations', async (req, reply) => {
    const { id } = await loadProject(ctx, req.params.id);
    const body = parseBody(AddBody, req.body);
    const inst = await ctx.ops.add(id, body.type, body.params);
    return reply.code(201).send(inst);
  });

  app.patch<{ Params: OpParams }>('/api/projects/:id/operations/:opId', async (req) => {
    const { id } = await loadProject(ctx, req.params.id);
    const body = parseBody(PatchBody, req.body);
    return ctx.ops.update(id, req.params.opId, body);
  });

  app.delete<{ Params: OpParams }>('/api/projects/:id/operations/:opId', async (req, reply) => {
    const { id } = await loadProject(ctx, req.params.id);
    await ctx.ops.remove(id, req.params.opId);
    return reply.code(204).send();
  });

  app.post<{ Params: OpParams }>('/api/projects/:id/operations/:opId/rerun', async (req, reply) => {
    const { id } = await loadProject(ctx, req.params.id);
    const job = await ctx.ops.rerun(id, req.params.opId);
    return reply.code(202).send({ jobId: job.id });
  });
}
