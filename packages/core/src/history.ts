import type { EditDelta, OperationInstance, Project } from './types';

export type EditableOperation = Omit<OperationInstance, 'result' | 'status' | 'error'>;
export interface EditableState { operations: EditableOperation[] }

export function snapshotOf(p: Project): EditableState {
  return {
    operations: p.operations.map((o) => {
      const { result: _r, status: _s, error: _e, ...rest } = o;
      return structuredClone(rest);
    }),
  };
}

export function applySnapshot(p: Project, s: EditableState, cache: Map<string, EditDelta>): Project {
  const operations = s.operations.map((o): OperationInstance => {
    const base = structuredClone(o);
    const hit = base.resultKey === undefined ? undefined : cache.get(base.resultKey);
    return hit ? { ...base, result: structuredClone(hit), status: 'done' } : { ...base, status: 'pending' };
  });
  return { ...p, operations };
}
