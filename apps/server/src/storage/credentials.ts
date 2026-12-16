import fs from 'node:fs/promises';
import path from 'node:path';
import { readJson, writeJsonAtomic } from './atomic';

export const DEFAULT_MODEL = 'claude-opus-5-5';
export type ActiveCredential = 'oauth' | 'apiKey' | null;

export interface Credentials {
  active: ActiveCredential;
  oauthToken?: string;
  apiKey?: string;
  model: string;
}

export interface CredentialPatch {
  active?: 'oauth' | 'apiKey' | '';
  oauthToken?: string;
  apiKey?: string;
  model?: string;
}

interface StoredFile { active?: 'oauth' | 'apiKey'; oauthToken?: string; apiKey?: string; model?: string }

const mask = (s: string | undefined) => (s ? `••••${s.slice(-4)}` : undefined);

export class CredentialStore {
  private readonly file: string;
  constructor(dataDir: string, private readonly env: NodeJS.ProcessEnv = process.env) {
    this.file = path.join(dataDir, 'settings', 'credentials.json');
  }

  async get(): Promise<Credentials> {
    const f = (await readJson<StoredFile>(this.file)) ?? {};
    const oauthToken = f.oauthToken || this.env.CLAUDE_CODE_OAUTH_TOKEN || undefined;
    const apiKey = f.apiKey || this.env.ANTHROPIC_API_KEY || undefined;
    let active: ActiveCredential = null;
    if (f.active === 'oauth' && oauthToken) active = 'oauth';
    else if (f.active === 'apiKey' && apiKey) active = 'apiKey';
    else if (oauthToken) active = 'oauth';
    else if (apiKey) active = 'apiKey';
    const out: Credentials = { active, model: f.model || DEFAULT_MODEL };
    if (oauthToken) out.oauthToken = oauthToken;
    if (apiKey) out.apiKey = apiKey;
    return out;
  }

  /** Merges `patch` into the stored file; an empty string clears a field. */
  async set(patch: CredentialPatch): Promise<void> {
    const cur = (await readJson<StoredFile>(this.file)) ?? {};
    const next: Record<string, string> = { ...cur };
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      if (v === '') delete next[k]; else next[k] = v;
    }
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await writeJsonAtomic(this.file, next);
    await fs.chmod(this.file, 0o600);
  }

  async masked(): Promise<{ active: ActiveCredential; oauthToken?: string; apiKey?: string; model: string }> {
    const c = await this.get();
    const out: { active: ActiveCredential; oauthToken?: string; apiKey?: string; model: string } = { active: c.active, model: c.model };
    const o = mask(c.oauthToken);
    const a = mask(c.apiKey);
    if (o) out.oauthToken = o;
    if (a) out.apiKey = a;
    return out;
  }
}
