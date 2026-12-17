import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from './config';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

describe('loadConfig', () => {
  // `npm run dev -w @ave/server` runs in apps/server: the data dir must not depend on the cwd.
  let cwd: string;
  beforeEach(() => { cwd = process.cwd(); process.chdir(os.tmpdir()); });
  afterEach(() => { process.chdir(cwd); });

  it('defaults DATA_DIR to <repoRoot>/data, whatever the working directory', () => {
    expect(loadConfig({}).dataDir).toBe(path.join(repoRoot, 'data'));
  });
  it('keeps the DATA_DIR override (absolute, or relative to the repo root)', () => {
    expect(loadConfig({ DATA_DIR: '/tmp/ave-data' }).dataDir).toBe('/tmp/ave-data');
    expect(loadConfig({ DATA_DIR: 'other/data' }).dataDir).toBe(path.join(repoRoot, 'other/data'));
  });
  it('binds to 127.0.0.1', () => {
    expect(loadConfig({}).host).toBe('127.0.0.1');
  });
});
