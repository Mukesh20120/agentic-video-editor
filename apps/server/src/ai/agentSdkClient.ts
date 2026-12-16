import { query } from '@anthropic-ai/claude-agent-sdk';
import type { AiClient, AiRequest } from '@ave/core';
import { z } from 'zod';
import type { CredentialStore } from '../storage/credentials';

export class AiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AiError';
  }
}

export class NoCredentialError extends AiError {
  constructor(message = 'Add a Claude token in Settings') {
    super(message);
    this.name = 'NoCredentialError';
  }
}

type QueryFn = typeof query;

export class AgentSdkAiClient implements AiClient {
  constructor(private readonly creds: CredentialStore, private readonly queryFn: QueryFn = query) {}

  async structured<T>({ system, prompt, schema }: AiRequest<T>): Promise<T> {
    const c = await this.creds.get();
    if (!c.active) throw new NoCredentialError();

    const env: Record<string, string | undefined> = { ...process.env };
    delete env.ANTHROPIC_AUTH_TOKEN;
    if (c.active === 'oauth') {
      env.CLAUDE_CODE_OAUTH_TOKEN = c.oauthToken;
      delete env.ANTHROPIC_API_KEY;
    } else {
      env.ANTHROPIC_API_KEY = c.apiKey;
      delete env.CLAUDE_CODE_OAUTH_TOKEN;
    }

    let result: unknown;
    try {
      const q = this.queryFn({
        prompt,
        options: {
          systemPrompt: system,
          model: c.model,
          outputFormat: { type: 'json_schema', schema: z.toJSONSchema(schema as z.ZodType, { target: 'draft-7' }) as Record<string, unknown> },
          maxTurns: 3,
          settingSources: [],
          tools: [],
          permissionMode: 'dontAsk',
          persistSession: false,
          env,
        },
      });
      for await (const m of q) {
        if ((m as { type?: string }).type === 'result') result = m;
      }
    } catch (e) {
      throw new AiError(`Claude request failed: ${e instanceof Error ? e.message : String(e)}`);
    }

    if (!result) throw new AiError('Claude returned no result');
    const r = result as { subtype?: string; is_error?: boolean; result?: string; errors?: string[]; structured_output?: unknown };
    if (r.subtype !== 'success' || r.is_error) {
      const detail = [r.result, ...(r.errors ?? [])].filter(Boolean).join('; ');
      throw new AiError(`Claude request failed (${r.subtype ?? 'unknown'})${detail ? `: ${detail}` : ''}`);
    }
    if (r.structured_output === undefined || r.structured_output === null) {
      throw new AiError(`Claude returned no structured output${r.result ? `: ${r.result}` : ''}`);
    }
    try {
      return schema.parse(r.structured_output);
    } catch (e) {
      throw new AiError(`Claude output did not match the expected schema: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    try {
      await this.structured({
        system: 'You are a connectivity check. Respond with the requested JSON only.',
        prompt: 'Return {"ok": true}.',
        schema: z.object({ ok: z.boolean() }),
      });
      return { ok: true, message: 'Connected to Claude' };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  }
}
