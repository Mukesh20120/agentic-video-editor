import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

export interface Config {
  dataDir: string;
  /** API server port: default 3002 (3001 is occupied on the dev machine); env PORT. */
  port: number;
  /** Vite dev server port (its proxy forwards the browser's Host): default 5173; env WEB_PORT. */
  webPort: number;
  host: string;
  whisper: { binPath: string; modelsDir: string };
}

/** Parses a port env value; undefined when absent or invalid. */
function parsePort(v: string | undefined): number | undefined {
  const n = Number(v);
  return v && Number.isInteger(n) && n > 0 && n < 65536 ? n : undefined;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    /** Default `<repoRoot>/data` whatever the cwd (npm -w runs in apps/server); env DATA_DIR, relative to the repo root. */
    dataDir: path.resolve(repoRoot, env.DATA_DIR ?? 'data'),
    port: parsePort(env.PORT) ?? 3002,
    webPort: parsePort(env.WEB_PORT) ?? 5173,
    host: '127.0.0.1',
    whisper: {
      binPath: env.WHISPER_BIN ?? path.join(repoRoot, 'vendor/whisper.cpp/build/bin/whisper-cli'),
      modelsDir: env.WHISPER_MODELS_DIR ?? path.join(repoRoot, 'vendor/whisper.cpp/models'),
    },
  };
}

export const config: Config = loadConfig();
