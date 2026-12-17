import { useEffect, useState } from 'react';
import type { OperationInstance } from '@ave/core';
import { api, ApiError } from '../api';
import type { OperationDescriptor } from '../api';
import { Icon } from '../ui/Icon';

interface Props {
  projectId: string;
  operations: OperationInstance[];
  /** Called after a change so the page can refetch. */
  onChanged: () => void | Promise<void>;
}

/**
 * The transcript is produced on demand by the first operation that requires it. This offers a way to
 * start that without picking an AI/edit operation: it adds the (single) empty manual-cut, or
 * reruns/enables the existing one. Loading and failure state come from the real op status, and only
 * ops whose descriptor `requires` the transcript count.
 */
export function TranscriptLoader({ projectId, operations, onChanged }: Props) {
  const [catalog, setCatalog] = useState<OperationDescriptor[] | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api.listOperations().then((c) => { if (live) setCatalog(c); }, () => { /* fall back to manual-cut only */ });
    return () => { live = false; };
  }, []);

  const manualCut = operations.find((o) => o.type === 'manual-cut');
  // Until the catalog arrives, only manual-cut (known to require it) counts.
  const needsTranscript = (o: OperationInstance) =>
    catalog ? !!catalog.find((d) => d.type === o.type)?.requires.includes('transcript') : o.type === 'manual-cut';
  const loaders = operations.filter((o) => o.enabled && needsTranscript(o));
  const failed = loaders.find((o) => o.status === 'failed');
  const running = loaders.some((o) => o.status === 'pending' || o.status === 'running');

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    setStarting(true);
    try {
      await fn();
      await onChanged();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    } finally {
      // `starting` only bridges the request and refetch; after that the real op statuses decide.
      setStarting(false);
    }
  };

  const load = () => act(async () => {
    if (!manualCut) await api.addOperation(projectId, 'manual-cut', { spans: [] });
    else if (!manualCut.enabled) await api.updateOperation(projectId, manualCut.id, { enabled: true });
    else await api.rerunOperation(projectId, manualCut.id);
  });

  if (starting || running) {
    return (
      <div className="transcript-loader">
        <div className="loading-row"><span className="spinner" /><p role="status">Loading transcript... this can take a few minutes for long recordings.</p></div>
      </div>
    );
  }
  if (failed) {
    return (
      <div className="transcript-loader">
        <p className="alert"><Icon name="alert" />{failed.error ?? 'Loading the transcript failed'}</p>
        {error && <p className="alert"><Icon name="alert" />{error}</p>}
        <button type="button" className="secondary" onClick={() => void act(() => api.rerunOperation(projectId, failed.id))}>
          <Icon name="refresh" />Retry
        </button>
      </div>
    );
  }
  return (
    <div className="transcript-loader">
      <Icon name="text" size={32} className="muted" />
      <p className="muted">The transcript has not been generated yet. It is created locally with Whisper.</p>
      {error && <p className="alert"><Icon name="alert" />{error}</p>}
      <button type="button" onClick={() => void load()}>Load transcript</button>
    </div>
  );
}
