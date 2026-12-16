import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context';
import type { CredentialPatch } from '../storage/credentials';
import { parseBody } from './http';

/** Whitelist: CredentialStore.set accepts any key, so only these four may reach it. */
const SettingsBody = z.strictObject({
  active: z.enum(['oauth', 'apiKey']).nullable().optional(),
  oauthToken: z.string().max(4096).optional(),
  apiKey: z.string().max(4096).optional(),
  model: z.string().max(200).optional(),
});

export function settingsRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/settings', async () => ctx.creds.masked());

  app.put('/api/settings', async (req) => {
    const body = parseBody(SettingsBody, req.body);
    const patch: CredentialPatch = {};
    if (body.active !== undefined) patch.active = body.active ?? '';
    if (body.oauthToken !== undefined) patch.oauthToken = body.oauthToken.trim();
    if (body.apiKey !== undefined) patch.apiKey = body.apiKey.trim();
    if (body.model !== undefined) patch.model = body.model.trim();
    await ctx.creds.set(patch);
    return ctx.creds.masked();
  });

  app.post('/api/settings/test-connection', async () => ctx.testConnection());
}
