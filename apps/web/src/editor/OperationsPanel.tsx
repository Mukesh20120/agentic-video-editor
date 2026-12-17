import { useEffect, useState } from 'react';
import type { OperationInstance } from '@ave/core';
import { api, ApiError } from '../api';
import type { JobRecord, OperationDescriptor } from '../api';
import { SchemaForm } from './SchemaForm';
import type { JSONSchema7 } from './SchemaForm';
import { FALLBACK_COLOR, OPERATION_COLORS } from './TimelineBar';

export interface OperationsPanelProps {
  projectId: string;
  operations: OperationInstance[];
  jobs: JobRecord[];
  /** Called after any change so the page can refetch. */
  onChanged: () => void;
}

const message = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong');

/** The most recent queued/running job for an operation, from the job payload's operationId. */
function activeJob(jobs: JobRecord[], opId: string): JobRecord | undefined {
  return [...jobs].reverse().find((j) => j.type === 'operation'
    && (j.status === 'queued' || j.status === 'running')
    && (j.payload as { operationId?: string } | null)?.operationId === opId);
}

export function OperationsPanel({ projectId, operations, jobs, onChanged }: OperationsPanelProps) {
  const [catalog, setCatalog] = useState<OperationDescriptor[]>([]);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api.listOperations().then((c) => { if (live) setCatalog(c); }, (e) => { if (live) setError(message(e)); });
    return () => { live = false; };
  }, []);

  // manual-cut is a single instance managed from the transcript, so it is not offered here.
  const addable = catalog.filter((d) => d.type !== 'manual-cut');
  const chosen = selected || addable[0]?.type || '';

  const run = async (fn: () => Promise<unknown>) => {
    try { setError(null); await fn(); onChanged(); } catch (e) { setError(message(e)); }
  };

  return (
    <section className="operations-panel">
      <h2>Operations</h2>
      <div className="op-add">
        <select aria-label="Operation type" value={chosen} onChange={(e) => setSelected(e.target.value)}>
          {addable.map((d) => (
            <option key={d.type} value={d.type}>{d.label}{d.aiCapable ? ' (uses Claude)' : ''}</option>
          ))}
        </select>
        <button type="button" disabled={!chosen} onClick={() => run(() => api.addOperation(projectId, chosen))}>
          Add operation
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      {operations.length === 0 && <p className="muted">No operations yet.</p>}
      {[...operations].sort((a, b) => a.order - b.order).map((op) => (
        <OperationCard
          key={`${op.id}:${JSON.stringify(op.params)}`}
          op={op}
          descriptor={catalog.find((d) => d.type === op.type)}
          job={activeJob(jobs, op.id)}
          run={run}
          projectId={projectId}
        />
      ))}
    </section>
  );
}

interface CardProps {
  op: OperationInstance;
  descriptor?: OperationDescriptor;
  job?: JobRecord;
  projectId: string;
  run: (fn: () => Promise<unknown>) => Promise<void>;
}

function OperationCard({ op, descriptor, job, projectId, run }: CardProps) {
  const [draft, setDraft] = useState<unknown>(op.params);
  const schema = descriptor?.jsonSchema as JSONSchema7 | undefined;
  const hasParams = !!schema?.properties && Object.keys(schema.properties).length > 0;
  const dirty = JSON.stringify(draft) !== JSON.stringify(op.params);
  const label = descriptor?.label ?? op.type;
  // Server job progress is a 0..100 percentage.
  const progress = job ? Math.round(job.progress) : null;

  return (
    <div className={`op-card${op.enabled ? '' : ' disabled'}`} data-testid={`op-${op.type}`}>
      <div className="op-head">
        <span className="op-swatch" style={{ background: OPERATION_COLORS[op.type] ?? FALLBACK_COLOR }} />
        <strong>{label}</strong>
        <label className="op-toggle">
          <input type="checkbox" checked={op.enabled} aria-label={`Enable ${label}`}
            onChange={(e) => run(() => api.updateOperation(projectId, op.id, { enabled: e.target.checked }))} />
          Enabled
        </label>
      </div>
      <div className="op-status muted">
        {job ? (
          <>
            {job.status === 'queued' ? 'Queued' : 'Running'} {progress}%
            <progress value={job.progress} max={100} />
          </>
        ) : op.status === 'failed' ? 'Failed' : op.status}
      </div>
      {op.status === 'failed' && (
        <div className="op-error">
          <span className="error">{op.error ?? 'Operation failed'}</span>
          <button type="button" onClick={() => run(() => api.rerunOperation(projectId, op.id))}>Retry</button>
        </div>
      )}
      {schema && hasParams && (
        <div className="op-params">
          <SchemaForm schema={schema} value={draft} onChange={setDraft} />
          <button type="button" disabled={!dirty} onClick={() => run(() => api.updateOperation(projectId, op.id, { params: draft }))}>
            Apply
          </button>
        </div>
      )}
      <button type="button" className="link-danger"
        onClick={() => { if (window.confirm(`Delete "${label}"?`)) void run(() => api.deleteOperation(projectId, op.id)); }}>
        Delete
      </button>
    </div>
  );
}
