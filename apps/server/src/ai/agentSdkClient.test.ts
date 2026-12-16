import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CredentialStore } from '../storage/credentials';
import { AgentSdkAiClient, AiError, NoCredentialError } from './agentSdkClient';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ave-ai-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

type Msg = Record<string, unknown>;
function stub(messages: Msg[]) {
  const calls: { prompt: string; options: Record<string, any> }[] = [];
  const fn = ((params: { prompt: string; options: Record<string, any> }) => {
    calls.push(params);
    return (async function* () { for (const m of messages) yield m; })();
  }) as never;
  return { fn, calls };
}
const schema = z.object({ n: z.number() });
const req = { system: 'sys', prompt: 'p', schema };
const success = { type: 'result', subtype: 'success', is_error: false, result: '', structured_output: { n: 7 } };

describe('AgentSdkAiClient', () => {
  it('returns the parsed structured output and passes locked-down options', async () => {
    const creds = new CredentialStore(dir, {});
    await creds.set({ oauthToken: 'oat-1', apiKey: 'sk-2' });
    const { fn, calls } = stub([{ type: 'system' }, success]);
    const out = await new AgentSdkAiClient(creds, fn).structured(req);
    expect(out).toEqual({ n: 7 });
    const o = calls[0]!.options;
    expect(calls[0]!.prompt).toBe('p');
    expect(o.systemPrompt).toBe('sys');
    expect(o.model).toBe('claude-opus-5-5');
    expect(o.settingSources).toEqual([]);
    expect(o.tools).toEqual([]);
    expect(o.maxTurns).toBe(3);
    expect(o.permissionMode).toBe('dontAsk');
    expect(o.outputFormat.type).toBe('json_schema');
    expect(o.outputFormat.schema.properties.n).toBeDefined();
    expect(o.env.CLAUDE_CODE_OAUTH_TOKEN).toBe('oat-1');
    expect('ANTHROPIC_API_KEY' in o.env && o.env.ANTHROPIC_API_KEY !== undefined).toBe(false);
    expect(o.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
  });

  it('uses the api key when it is active', async () => {
    const creds = new CredentialStore(dir, {});
    await creds.set({ oauthToken: 'oat-1', apiKey: 'sk-2', active: 'apiKey' });
    const { fn, calls } = stub([success]);
    await new AgentSdkAiClient(creds, fn).structured(req);
    expect(calls[0]!.options.env.ANTHROPIC_API_KEY).toBe('sk-2');
    expect(calls[0]!.options.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
  });

  it('throws NoCredentialError without calling the SDK', async () => {
    const { fn, calls } = stub([success]);
    const err = await new AgentSdkAiClient(new CredentialStore(dir, {}), fn).structured(req).catch((e) => e);
    expect(err).toBeInstanceOf(NoCredentialError);
    expect(err.message).toBe('Add a Claude token in Settings');
    expect(calls).toHaveLength(0);
  });

  async function client(messages: Msg[]) {
    const creds = new CredentialStore(dir, {});
    await creds.set({ apiKey: 'sk-2' });
    return new AgentSdkAiClient(creds, stub(messages).fn);
  }

  it('throws AiError on is_error results', async () => {
    const c = await client([{ type: 'result', subtype: 'success', is_error: true, result: 'Invalid API key' }]);
    const err = await c.structured(req).catch((e) => e);
    expect(err).toBeInstanceOf(AiError);
    expect(err.message).toContain('Invalid API key');
  });

  it('throws AiError on structured output retry exhaustion', async () => {
    const c = await client([{ type: 'result', subtype: 'error_max_structured_output_retries', is_error: true, errors: [] }]);
    await expect(c.structured(req)).rejects.toThrow(/error_max_structured_output_retries/);
  });

  it('throws AiError when structured output is missing or no result arrives', async () => {
    const a = await client([{ type: 'result', subtype: 'success', is_error: false, result: 'text' }]);
    await expect(a.structured(req)).rejects.toBeInstanceOf(AiError);
    const b = await client([{ type: 'system' }]);
    await expect(b.structured(req)).rejects.toBeInstanceOf(AiError);
  });

  it('wraps schema violations and SDK errors in AiError', async () => {
    const bad = await client([{ ...success, structured_output: { n: 'x' } }]);
    await expect(bad.structured(req)).rejects.toBeInstanceOf(AiError);
    const creds = new CredentialStore(dir, {});
    await creds.set({ apiKey: 'sk-2' });
    const boom = new AgentSdkAiClient(creds, (() => { throw new Error('spawn failed'); }) as never);
    const err = await boom.structured(req).catch((e) => e);
    expect(err).toBeInstanceOf(AiError);
    expect(err.message).toContain('spawn failed');
  });

  it('testConnection never throws', async () => {
    const ok = await (await client([{ ...success, structured_output: { ok: true } }])).testConnection();
    expect(ok.ok).toBe(true);
    const none = await new AgentSdkAiClient(new CredentialStore(path.join(dir, 'empty'), {}), stub([]).fn).testConnection();
    expect(none).toEqual({ ok: false, message: 'Add a Claude token in Settings' });
    const bad = await (await client([{ type: 'result', subtype: 'success', is_error: true, result: 'nope' }])).testConnection();
    expect(bad.ok).toBe(false);
  });
});
