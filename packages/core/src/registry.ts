import { z } from 'zod';
import type { Operation } from './ports';
import type { AnalysisKey } from './types';

export class UnknownOperationError extends Error {
  constructor(public readonly opType: string) {
    super(`Unknown operation type: ${opType}`);
    this.name = 'UnknownOperationError';
  }
}

export interface OperationDescription {
  type: string;
  label: string;
  description: string;
  aiCapable: boolean;
  requires: AnalysisKey[];
  jsonSchema: unknown;
  defaultParams: unknown;
}

export class OperationRegistry {
  private readonly ops = new Map<string, Operation<any>>();

  register<P>(op: Operation<P>): void {
    if (this.ops.has(op.type)) throw new Error(`Operation already registered: ${op.type}`);
    this.ops.set(op.type, op);
  }

  get(type: string): Operation<any> {
    const op = this.ops.get(type);
    if (!op) throw new UnknownOperationError(type);
    return op;
  }

  list(): Operation<any>[] {
    return [...this.ops.values()];
  }

  describe(): OperationDescription[] {
    return this.list().map((op) => ({
      type: op.type,
      label: op.label,
      description: op.description,
      aiCapable: op.aiCapable,
      requires: op.requires,
      jsonSchema: z.toJSONSchema(op.paramsSchema, { target: 'draft-7' }),
      defaultParams: op.defaultParams,
    }));
  }
}

function canonicalJson(v: unknown): string {
  if (v === undefined) return 'null';
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  const parts = Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`);
  return `{${parts.join(',')}}`;
}

/** FNV-1a 64-bit over UTF-16 code units, hex-encoded (16 chars). */
function fnv1a64(s: string): string {
  const mask = (1n << 64n) - 1n;
  const prime = 0x100000001b3n;
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < s.length; i++) {
    h ^= BigInt(s.charCodeAt(i));
    h = (h * prime) & mask;
  }
  return h.toString(16).padStart(16, '0');
}

export function resultKey(op: Operation<any>, params: unknown, analysisVersions: Record<string, string>): string {
  const versions: Record<string, string> = {};
  for (const k of op.requires) {
    const v = analysisVersions[k];
    if (v !== undefined) versions[k] = v;
  }
  return fnv1a64(canonicalJson({ type: op.type, version: op.version, params, analysisVersions: versions }));
}
