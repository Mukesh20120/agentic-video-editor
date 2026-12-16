import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CredentialStore } from './credentials';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ave-cred-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const file = () => path.join(dir, 'settings', 'credentials.json');

describe('CredentialStore', () => {
  it('has no credentials by default', async () => {
    const s = new CredentialStore(dir, {});
    expect(await s.get()).toEqual({ active: null, model: 'claude-opus-5-5' });
  });

  it('falls back to env, preferring oauth', async () => {
    const s = new CredentialStore(dir, { CLAUDE_CODE_OAUTH_TOKEN: 'oat-env', ANTHROPIC_API_KEY: 'sk-env' });
    expect(await s.get()).toMatchObject({ active: 'oauth', oauthToken: 'oat-env', apiKey: 'sk-env' });
    const only = new CredentialStore(dir, { ANTHROPIC_API_KEY: 'sk-env' });
    expect(await only.get()).toMatchObject({ active: 'apiKey', apiKey: 'sk-env' });
  });

  it('file values win over env, merge on set, and empty string clears', async () => {
    const s = new CredentialStore(dir, { ANTHROPIC_API_KEY: 'sk-env' });
    await s.set({ oauthToken: 'oat-file-1234' });
    await s.set({ model: 'claude-x' });
    const got = await s.get();
    expect(got).toMatchObject({ active: 'oauth', oauthToken: 'oat-file-1234', apiKey: 'sk-env', model: 'claude-x' });
    await s.set({ active: 'apiKey' });
    expect((await s.get()).active).toBe('apiKey');
    await s.set({ oauthToken: '' });
    expect((await s.get()).oauthToken).toBeUndefined();
  });

  it('writes the file with mode 600', async () => {
    const s = new CredentialStore(dir, {});
    await s.set({ apiKey: 'sk-secret-abcd' });
    expect(fs.statSync(file()).mode & 0o777).toBe(0o600);
    await s.set({ apiKey: 'sk-secret-wxyz' });
    expect(fs.statSync(file()).mode & 0o777).toBe(0o600);
  });

  it('masked() never contains the full secret', async () => {
    const s = new CredentialStore(dir, {});
    await s.set({ oauthToken: 'oat-supersecret-1234', apiKey: 'sk-ant-hidden-9876' });
    const m = await s.masked();
    expect(m.oauthToken).toBe('••••1234');
    expect(m.apiKey).toBe('••••9876');
    const json = JSON.stringify(m);
    expect(json).not.toContain('supersecret');
    expect(json).not.toContain('hidden');
    expect(m.active).toBe('oauth');
  });
});
