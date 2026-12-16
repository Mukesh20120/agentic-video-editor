import { createDefaultRegistry, type AiClient, type OperationRegistry, type Transcriber } from '@ave/core';
import { EventBus } from './jobs/events';
import { JobQueue } from './jobs/queue';
import { audioAnalyzer, probeAnalyzer, silencesAnalyzer } from './media/analyzers';
import { AnalysisService } from './services/analysisService';
import { registerIngestJob } from './services/ingestService';
import { OperationService } from './services/operationService';
import { RenderService } from './services/renderService';
import { CredentialStore } from './storage/credentials';
import { ProjectRepository } from './storage/projectRepo';

export interface ContextOptions {
  dataDir: string;
  transcriber: Transcriber;
  ai: AiClient;
  testConnection(): Promise<{ ok: boolean; message: string }>;
  creds?: CredentialStore;
}

/** Every server service, wired together (used by main.ts and the API tests). */
export interface AppContext {
  dataDir: string;
  repo: ProjectRepository;
  bus: EventBus;
  queue: JobQueue;
  registry: OperationRegistry;
  analysis: AnalysisService;
  ops: OperationService;
  render: RenderService;
  creds: CredentialStore;
  testConnection(): Promise<{ ok: boolean; message: string }>;
}

export function createContext(o: ContextOptions): AppContext {
  const repo = new ProjectRepository(o.dataDir);
  const bus = new EventBus();
  const queue = new JobQueue(repo, bus);
  const registry = createDefaultRegistry();
  const analysis = new AnalysisService(repo, [probeAnalyzer, audioAnalyzer, silencesAnalyzer], o.transcriber);
  const ops = new OperationService(repo, registry, analysis, o.ai, queue, bus);
  const render = new RenderService(repo, queue, bus);
  registerIngestJob(queue, repo, bus);
  return {
    dataDir: o.dataDir, repo, bus, queue, registry, analysis, ops, render,
    creds: o.creds ?? new CredentialStore(o.dataDir),
    testConnection: o.testConnection,
  };
}
