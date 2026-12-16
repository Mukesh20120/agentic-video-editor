import { describe, expect, it } from 'vitest';
import { applySnapshot, snapshotOf } from './history';
import type { EditDelta, OperationInstance, Project } from './types';

const op = (id: string, extra: Partial<OperationInstance> = {}): OperationInstance => ({
  id, type: 'remove-silence', params: { strength: 'medium' }, enabled: true, order: 0,
  overrides: { restoredRemovalIds: [] }, status: 'pending', ...extra,
});
const project = (operations: OperationInstance[]): Project => ({
  id: 'p', name: 'n', footageType: 'camera', language: 'en', durationSec: 10,
  operations, exports: [], createdAt: 'a', updatedAt: 'b',
});
const delta: EditDelta = { removals: [{ id: 'r1', start: 1, end: 2, reason: 'silence' }] };

describe('history snapshots', () => {
  it('strips result, status and error but keeps resultKey', () => {
    const p = project([op('a', { result: delta, resultKey: 'k1', status: 'done' }), op('b', { status: 'failed', error: 'x' })]);
    const s = snapshotOf(p);
    expect(s.operations[0]).not.toHaveProperty('result');
    expect(s.operations[0]).not.toHaveProperty('status');
    expect(s.operations[0]?.resultKey).toBe('k1');
    expect(s.operations[1]).not.toHaveProperty('error');
  });

  it('re-attaches cached results as done, else pending', () => {
    const s = snapshotOf(project([op('a', { resultKey: 'k1' }), op('b', { resultKey: 'missing' }), op('c')]));
    const out = applySnapshot(project([]), s, new Map([['k1', delta]]));
    expect(out.operations[0]).toMatchObject({ status: 'done', result: delta });
    expect(out.operations[1]?.status).toBe('pending');
    expect(out.operations[1]).not.toHaveProperty('result');
    expect(out.operations[2]?.status).toBe('pending');
  });

  it('does not mutate the input project', () => {
    const p = project([]);
    applySnapshot(p, snapshotOf(project([op('a')])), new Map());
    expect(p.operations).toEqual([]);
  });
});
