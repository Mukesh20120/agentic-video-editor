import type { Project } from '@ave/core';
import type { ZodType } from 'zod';
import type { AppContext } from '../context';

/** An error with an HTTP status; the message is sent to the client as `{error}`. */
export class HttpError extends Error {
  constructor(public readonly statusCode: number, message: string) {
    super(message);
    this.name = 'HttpError';
  }
}

export async function loadProject(ctx: AppContext, id: string): Promise<Project> {
  const p = await ctx.repo.get(id); // undefined for invalid ids too
  if (!p) throw new HttpError(404, 'Project not found');
  return p;
}

/** Parses a request body with zod; failures become 400 with a readable message. */
export function parseBody<T>(schema: ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body ?? {});
  if (!r.success) {
    const msg = r.error.issues.map((i) => `${i.path.map(String).join('.') || '(body)'}: ${i.message}`).join('; ');
    throw new HttpError(400, `Invalid request: ${msg}`);
  }
  return r.data;
}

export interface IdParams { id: string }
