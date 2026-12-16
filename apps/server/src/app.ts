import fs from 'node:fs';
import fastifyMultipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { UnknownOperationError } from '@ave/core';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { config } from './config';
import type { AppContext } from './context';
import { JobNotFoundError, JobStateError } from './jobs/queue';
import { eventRoutes } from './routes/events';
import { HttpError } from './routes/http';
import { operationRoutes } from './routes/operations';
import { projectRoutes } from './routes/projects';
import { renderRoutes } from './routes/render';
import { settingsRoutes } from './routes/settings';
import { ProjectNotFoundError } from './services/analysisService';
import { OperationNotFoundError, ValidationError } from './services/operationService';
import { InvalidProjectIdError } from './storage/projectRepo';

export const UPLOAD_LIMIT_BYTES = 8 * 1024 ** 3;

export interface BuildAppOptions {
  logger?: boolean;
  /** Ports accepted in Host/Origin: the API server port and the Vite dev port (defaults from config). */
  port?: number;
  webPort?: number;
}

/**
 * Guards against cross-site requests and DNS rebinding: the Host header must be
 * localhost/127.0.0.1 on the server or web dev port (the Vite proxy forwards the browser's Host),
 * and a non-GET/HEAD request carrying an Origin must come from one of those origins.
 */
export function hostOriginGuard(ports: number[]): (req: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | undefined> {
  const hosts = new Set(ports.flatMap((p) => [`localhost:${p}`, `127.0.0.1:${p}`]));
  const origins = new Set([...hosts].map((h) => `http://${h}`));
  return async (req, reply) => {
    const host = (req.headers.host ?? '').toLowerCase();
    if (!hosts.has(host)) return reply.code(403).send({ error: 'Forbidden host' });
    const origin = req.headers.origin;
    if (req.method !== 'GET' && req.method !== 'HEAD' && origin !== undefined && !origins.has(origin.toLowerCase())) {
      return reply.code(403).send({ error: 'Forbidden origin' });
    }
    return undefined;
  };
}

/** Maps an error to `{status, message}`; unknown errors are 500 with a generic message (no stack traces). */
export function toHttpError(e: unknown): { status: number; message: string } {
  if (e instanceof HttpError) return { status: e.statusCode, message: e.message };
  if (e instanceof ValidationError || e instanceof UnknownOperationError) return { status: 400, message: e.message };
  if (e instanceof ProjectNotFoundError || e instanceof InvalidProjectIdError) return { status: 404, message: 'Project not found' };
  if (e instanceof OperationNotFoundError || e instanceof JobNotFoundError) return { status: 404, message: e.message };
  if (e instanceof JobStateError) return { status: 409, message: e.message };
  const status = (e as { statusCode?: unknown } | null)?.statusCode;
  if (typeof status === 'number' && status >= 400 && status < 500 && e instanceof Error) {
    return { status, message: e.message };
  }
  return { status: 500, message: 'Internal server error' };
}

export function buildApp(ctx: AppContext, opts: BuildAppOptions = {}): FastifyInstance {
  const app = Fastify({
    logger: opts.logger ? { level: 'info' } : false,
    forceCloseConnections: true, // SSE streams must not keep close() waiting
  });

  app.addHook('onRequest', hostOriginGuard([opts.port ?? config.port, opts.webPort ?? config.webPort]));

  fs.mkdirSync(ctx.dataDir, { recursive: true });
  app.register(fastifyMultipart, { limits: { fileSize: UPLOAD_LIMIT_BYTES, files: 1, fields: 20 } });
  // Files are only sent through reply.sendFile/download from the whitelisted media route.
  app.register(fastifyStatic, { root: ctx.dataDir, serve: false });

  app.setErrorHandler((err, req, reply) => {
    const { status, message } = toHttpError(err);
    if (status >= 500) req.log.error(err);
    if (!reply.sent) void reply.code(status).send({ error: message });
  });
  app.setNotFoundHandler((_req, reply) => { void reply.code(404).send({ error: 'Not found' }); });

  app.register(async (api) => {
    projectRoutes(api, ctx);
    operationRoutes(api, ctx);
    renderRoutes(api, ctx);
    settingsRoutes(api, ctx);
    eventRoutes(api, ctx);
  });
  return app;
}
