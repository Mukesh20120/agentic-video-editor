import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Operation } from './ports';
import { OperationRegistry, UnknownOperationError, resultKey } from './registry';

const mk = (over: Partial<Operation<{ n: number }>> = {}): Operation<{ n: number }> => ({
  type: 'sample', label: 'Sample', description: 'd', version: 1,
  paramsSchema: z.object({ n: z.number() }), defaultParams: { n: 1 },
  requires: ['transcript'], aiCapable: false,
  run: async () => ({}),
  ...over,
});

describe('OperationRegistry', () => {
  it('throws on duplicate register', () => {
    const r = new OperationRegistry();
    r.register(mk());
    expect(() => r.register(mk())).toThrow();
  });
  it('get throws UnknownOperationError', () => {
    const r = new OperationRegistry();
    expect(() => r.get('nope')).toThrow(UnknownOperationError);
    r.register(mk());
    expect(r.get('sample').type).toBe('sample');
    expect(r.list()).toHaveLength(1);
  });
  it('describe returns draft-07 schema', () => {
    const r = new OperationRegistry();
    r.register(mk({ aiCapable: true }));
    const [d] = r.describe();
    expect(d?.type).toBe('sample');
    expect(d?.aiCapable).toBe(true);
    expect(d?.defaultParams).toEqual({ n: 1 });
    expect(d?.requires).toEqual(['transcript']);
    const s = d?.jsonSchema as { $schema: string; properties: Record<string, unknown> };
    expect(s.$schema).toContain('draft-07');
    expect(s.properties).toHaveProperty('n');
  });
});

describe('resultKey', () => {
  const op = mk();
  it('is independent of object key order', () => {
    expect(resultKey(op, { a: 1, b: 2 }, { transcript: 'x' })).toBe(resultKey(op, { b: 2, a: 1 }, { transcript: 'x' }));
  });
  it('keeps array order significant', () => {
    expect(resultKey(op, { a: [1, 2] }, {})).not.toBe(resultKey(op, { a: [2, 1] }, {}));
  });
  it('changes with version, params and required analysis versions', () => {
    const base = resultKey(op, { n: 1 }, { transcript: 'x' });
    expect(resultKey(mk({ version: 2 }), { n: 1 }, { transcript: 'x' })).not.toBe(base);
    expect(resultKey(op, { n: 2 }, { transcript: 'x' })).not.toBe(base);
    expect(resultKey(op, { n: 1 }, { transcript: 'y' })).not.toBe(base);
  });
  it('ignores analysis versions not in requires', () => {
    expect(resultKey(op, { n: 1 }, { transcript: 'x', silences: 'a' })).toBe(resultKey(op, { n: 1 }, { transcript: 'x', silences: 'b' }));
  });
  it('returns a 16-char hex string', () => {
    expect(resultKey(op, {}, {})).toMatch(/^[0-9a-f]{16}$/);
  });
});
