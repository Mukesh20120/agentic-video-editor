import type { ZodType } from 'zod';
import type {
  AnalysisKey, AnalysisMap, EditDelta, Language, Project, Transcript,
} from './types';

export interface AiRequest<T> { system: string; prompt: string; schema: ZodType<T> }
export interface AiClient { structured<T>(req: AiRequest<T>): Promise<T> }
export interface Logger { info(msg: string, data?: object): void; warn(msg: string, data?: object): void }

export interface OperationContext {
  project: Readonly<Project>;
  /** Throws if `key` is not in the operation's `requires`. */
  analysis<K extends AnalysisKey>(key: K): AnalysisMap[K];
  ai: AiClient;
  log: Logger;
  signal: AbortSignal;
}

export interface Operation<P = unknown> {
  type: string;
  label: string;
  description: string;
  version: number;
  paramsSchema: ZodType<P>;
  defaultParams: P;
  requires: AnalysisKey[];
  /** UI shows "uses Claude" */
  aiCapable: boolean;
  run(ctx: OperationContext, params: P): Promise<EditDelta>;
}

export interface TranscribeOptions { language: Language; signal: AbortSignal; onProgress(pct: number): void }
export interface Transcriber { transcribe(wavPath: string, opts: TranscribeOptions): Promise<Transcript> }

export interface AnalyzerContext {
  projectDir: string;
  project: Project;
  get<K extends AnalysisKey>(k: K): AnalysisMap[K];
  signal: AbortSignal;
  onProgress(pct: number): void;
}
export interface Analyzer<K extends AnalysisKey> {
  key: K;
  dependsOn: AnalysisKey[];
  run(ctx: AnalyzerContext): Promise<AnalysisMap[K]>;
}
