import { execFile } from 'node:child_process';
import path from 'node:path';
import { AgentSdkAiClient } from './ai/agentSdkClient';
import { buildApp } from './app';
import { config } from './config';
import { createContext } from './context';
import { cleanupIncompleteProjects } from './services/ingestService';
import { CAPTION_FONT } from './services/renderService';
import { CredentialStore } from './storage/credentials';
import { WhisperCppTranscriber } from './transcribe/whisperCpp';

/** True when `fc-list` reports a font family named exactly `family`. */
function hasFontFamily(family: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile('fc-list', [':', 'family'], { maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve(false);
      resolve(stdout.split('\n').some((line) => line.split(',').some((f) => f.trim() === family)));
    });
  });
}

async function main(): Promise<void> {
  const creds = new CredentialStore(config.dataDir);
  const ai = new AgentSdkAiClient(creds, undefined, path.join(config.dataDir, 'settings', 'claude-home'));
  const ctx = createContext({
    dataDir: config.dataDir,
    creds,
    ai,
    transcriber: new WhisperCppTranscriber({ ...config.whisper, model: 'small.en' }),
    testConnection: () => ai.testConnection(),
  });

  await ctx.render.recover(); // sweep render work dirs / .tmp outputs left by a crash
  await ctx.queue.recover();
  await cleanupIncompleteProjects(ctx.repo, ctx.queue, (m) => console.warn(m));
  await ctx.ops.recover();

  if (!(await hasFontFamily(CAPTION_FONT))) {
    console.warn(`Warning: font '${CAPTION_FONT}' not found by fc-list; burned-in captions will use a fallback font.`);
  }

  const app = buildApp(ctx, { logger: true });
  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());

  await app.listen({ host: config.host, port: config.port });
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
