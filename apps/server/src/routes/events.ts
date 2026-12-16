import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../context';
import { loadProject, type IdParams } from './http';

export const HEARTBEAT_MS = 15_000;

/** SSE: one `data: <ServerEvent JSON>\n\n` per event, a `: heartbeat` comment every 15 s. */
export function eventRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get<{ Params: IdParams }>('/api/projects/:id/events', async (req, reply) => {
    const { id } = await loadProject(ctx, req.params.id);
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write(': connected\n\n');
    const unsubscribe = ctx.bus.subscribe(id, (event) => { res.write(`data: ${JSON.stringify(event)}\n\n`); });
    const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), HEARTBEAT_MS);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
    };
    req.raw.on('close', close);
    res.on('close', close);
    res.on('error', close);
  });
}
