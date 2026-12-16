import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

export interface Config {
  dataDir: string;
  port: number;
  host: string;
  whisper: { binPath: string; modelsDir: string };
}

/** PORT override (default 3001), e.g. when 3001 is taken on this machine. */
function parsePort(v: string | undefined): number | undefined {
  const n = Number(v);
  return v && Number.isInteger(n) && n > 0 && n < 65536 ? n : undefined;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    dataDir: path.resolve(process.cwd(), env.DATA_DIR ?? './data'),
    port: parsePort(env.PORT) ?? 3001,
    host: '127.0.0.1',
    whisper: {
      binPath: env.WHISPER_BIN ?? path.join(repoRoot, 'vendor/whisper.cpp/build/bin/whisper-cli'),
      modelsDir: env.WHISPER_MODELS_DIR ?? path.join(repoRoot, 'vendor/whisper.cpp/models'),
    },
  };
}

export const config: Config = loadConfig();
