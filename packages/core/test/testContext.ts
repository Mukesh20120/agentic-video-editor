import type { AiClient, OperationContext } from '../src/ports';
import type { AnalysisMap, Project } from '../src/types';

export interface TestContext { ctx: OperationContext; warnings: string[]; infos: string[] }

export function makeProject(over: Partial<Project> = {}): Project {
  return {
    id: 'p1', name: 'test', footageType: 'camera', language: 'en', durationSec: 10,
    operations: [], exports: [], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...over,
  };
}

/** Reusable OperationContext: `analyses` are served by `analysis(key)`; log calls are captured. */
export function makeContext(analyses: Partial<AnalysisMap> = {}, over: Partial<OperationContext> = {}): TestContext {
  const warnings: string[] = [];
  const infos: string[] = [];
  const ai: AiClient = { structured: () => Promise.reject(new Error('AI not available in test')) };
  const ctx: OperationContext = {
    project: makeProject(),
    analysis: ((key: keyof AnalysisMap) => {
      const v = analyses[key];
      if (v === undefined) throw new Error(`analysis not provided: ${key}`);
      return v;
    }) as OperationContext['analysis'],
    ai,
    log: { info: (m) => void infos.push(m), warn: (m) => void warnings.push(m) },
    signal: new AbortController().signal,
    ...over,
  };
  return { ctx, warnings, infos };
}
