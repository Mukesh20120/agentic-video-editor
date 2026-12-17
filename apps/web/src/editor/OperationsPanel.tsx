import { useEffect, useState } from 'react';
import type { OperationInstance } from '@ave/core';
import { api, ApiError } from '../api';
import type { JobRecord, OperationDescriptor } from '../api';
import { SchemaForm } from './SchemaForm';
import type { JSONSchema7 } from './SchemaForm';
import { FALLBACK_COLOR, OPERATION_COLORS } from './TimelineBar';
import { Icon } from '../ui/Icon';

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
    <section className="panel operations-panel">
      <div className="panel-head">
        <h2><Icon name="sliders" />Operations</h2>
        {operations.length > 0 && <span className="badge plain">{operations.length}</span>}
      </div>
      <div className="op-add">
        <select aria-label="Operation type" value={chosen} onChange={(e) => setSelected(e.target.value)}>
          {addable.map((d) => (
            <option key={d.type} value={d.type}>{d.label}{d.aiCapable ? ' (uses Claude)' : ''}</option>
          ))}
        </select>
        <button type="button" disabled={!chosen} onClick={() => run(() => api.addOperation(projectId, chosen))}>
          <Icon name="plus" />Add operation
        </button>
      </div>
      {error && <p className="alert" role="alert" style={{ marginBottom: 12 }}><Icon name="alert" />{error}</p>}
      {operations.length === 0 && (
        <p className="hint" style={{ textAlign: 'center', padding: '12px 0' }}>No operations yet. Add one to start cutting.</p>
      )}
      <div className="op-list">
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
      </div>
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

  const statusLabel: Record<string, string> = { pending: 'Pending', running: 'Running', done: 'Done', failed: 'Failed' };
  return (
    <div className={`op-card${op.enabled ? '' : ' disabled'}`} data-testid={`op-${op.type}`}
      style={{ '--op-color': OPERATION_COLORS[op.type] ?? FALLBACK_COLOR } as React.CSSProperties}>
      <div className="op-head">
        <span className="op-swatch" style={{ background: OPERATION_COLORS[op.type] ?? FALLBACK_COLOR }} />
        <strong title={descriptor?.description || label}>{label}</strong>
        {descriptor?.aiCapable && <span className="badge ai plain" title="Uses Claude"><Icon name="sparkle" size={11} />AI</span>}
        <span className="spacer" />
        {!job && <span className={`badge ${op.status}`}>{statusLabel[op.status] ?? op.status}</span>}
        <label className="switch" title={op.enabled ? 'Enabled' : 'Disabled'}>
          <input type="checkbox" checked={op.enabled} aria-label={`Enable ${label}`}
            onChange={(e) => run(() => api.updateOperation(projectId, op.id, { enabled: e.target.checked }))} />
          <span className="track" />
        </label>
        <button type="button" className="danger-ghost icon-only" title={`Delete ${label}`}
          onClick={() => { if (window.confirm(`Delete "${label}"?`)) void run(() => api.deleteOperation(projectId, op.id)); }}>
          <Icon name="trash" size={14} /><span className="sr-only">Delete</span>
        </button>
      </div>
      {job && (
        <div className="op-status">
          <div className="progress-label">
            <span>{job.status === 'queued' ? 'Queued' : job.label || 'Running'}</span>
            <span>{progress}%</span>
          </div>
          <progress value={job.progress} max={100} />
        </div>
      )}
      {op.status === 'failed' && (
        <div className="op-error">
          <span className="error">{op.error ?? 'Operation failed'}</span>
          <button type="button" className="secondary small" onClick={() => run(() => api.rerunOperation(projectId, op.id))}>
            <Icon name="refresh" size={13} />Retry
          </button>
        </div>
      )}
      {schema && hasParams && (
        <details className="op-params" open={dirty || undefined}>
          <summary>Parameters {dirty && <span className="unsaved">• unsaved</span>}</summary>
          <div className="op-params-body">
            <SchemaForm schema={schema} value={draft} onChange={setDraft} />
            <button type="button" className="small" disabled={!dirty} onClick={() => run(() => api.updateOperation(projectId, op.id, { params: draft }))}>
              Apply
            </button>
          </div>
        </details>
      )}
    </div>
  );
}
