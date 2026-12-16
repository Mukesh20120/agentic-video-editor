import type { AnalysisKey, AnalysisMap, Analyzer, AnalyzerContext, Transcriber } from '@ave/core';
import type { ProjectRepository } from '../storage/projectRepo';

export interface ProgressContext {
  signal: AbortSignal;
  /** Overall 0..100 across the analyzers that actually run. */
  progress(pct: number): void;
}

export class AnalysisCycleError extends Error {
  constructor(path: AnalysisKey[]) { super(`Analyzer dependency cycle: ${path.join(' -> ')}`); this.name = 'AnalysisCycleError'; }
}
export class UnknownAnalyzerError extends Error {
  constructor(key: string) { super(`No analyzer registered for '${key}'`); this.name = 'UnknownAnalyzerError'; }
}
export class ProjectNotFoundError extends Error {
  constructor(id: string) { super(`Project not found: ${id}`); this.name = 'ProjectNotFoundError'; }
}

const abortError = () => Object.assign(new Error('Aborted'), { name: 'AbortError' });

/** The `transcript` analysis: runs the transcriber on the extracted 16 kHz WAV. */
export function transcriptAnalyzer(transcriber: Transcriber): Analyzer<'transcript'> {
  return {
    key: 'transcript',
    dependsOn: ['audio'],
    run: ({ get, project, signal, onProgress }) =>
      transcriber.transcribe(get('audio').wavPath, { language: project.language, signal, onProgress }),
  };
}

type AnyAnalyzer = { [K in AnalysisKey]: Analyzer<K> }[AnalysisKey];

export class AnalysisService {
  private readonly analyzers = new Map<AnalysisKey, AnyAnalyzer>();

  /** A `transcriber` adds `transcriptAnalyzer(transcriber)` unless `analyzers` already has a 'transcript' one. */
  constructor(private readonly repo: ProjectRepository, analyzers: AnyAnalyzer[], transcriber?: Transcriber) {
    for (const a of analyzers) this.analyzers.set(a.key, a);
    if (transcriber && !this.analyzers.has('transcript')) this.analyzers.set('transcript', transcriptAnalyzer(transcriber));
  }

  /**
   * Makes sure every key in `keys` is stored for the project. Missing keys run in dependency order;
   * keys already stored are skipped (and their dependencies are not visited).
   */
  async ensure(projectId: string, keys: AnalysisKey[], ctx: ProgressContext): Promise<void> {
    const values = new Map<AnalysisKey, unknown>();
    const order: AnyAnalyzer[] = [];
    const done = new Set<AnalysisKey>();
    const visiting: AnalysisKey[] = [];

    const visit = async (k: AnalysisKey): Promise<void> => {
      if (done.has(k)) return;
      if (visiting.includes(k)) throw new AnalysisCycleError([...visiting.slice(visiting.indexOf(k)), k]);
      const cached = await this.repo.readAnalysis(projectId, k);
      if (cached !== undefined) { values.set(k, cached); done.add(k); return; }
      const analyzer = this.analyzers.get(k);
      if (!analyzer) throw new UnknownAnalyzerError(k);
      visiting.push(k);
      for (const d of analyzer.dependsOn) await visit(d);
      visiting.pop();
      order.push(analyzer);
      done.add(k);
    };
    for (const k of keys) await visit(k);

    if (order.length === 0) { ctx.progress(100); return; }
    const project = await this.repo.get(projectId);
    if (!project) throw new ProjectNotFoundError(projectId);
    const projectDir = this.repo.dirOf(projectId);
    const n = order.length;
    ctx.progress(0);
    for (const [i, analyzer] of order.entries()) {
      if (ctx.signal.aborted) throw abortError();
      const actx: AnalyzerContext = {
        projectDir,
        project,
        get: (<K extends AnalysisKey>(key: K): AnalysisMap[K] => {
          if (!values.has(key)) throw new Error(`Analysis '${key}' is not available to analyzer '${analyzer.key}'`);
          return values.get(key) as AnalysisMap[K];
        }),
        signal: ctx.signal,
        onProgress: (pct) => ctx.progress(((i + Math.min(100, Math.max(0, pct)) / 100) / n) * 100),
      };
      const value = await (analyzer as Analyzer<AnalysisKey>).run(actx);
      await this.repo.writeAnalysis(projectId, analyzer.key, value as never);
      values.set(analyzer.key, value);
      ctx.progress(((i + 1) / n) * 100);
    }
  }
}
