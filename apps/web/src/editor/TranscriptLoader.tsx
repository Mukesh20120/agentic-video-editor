import { useState } from 'react';
import type { OperationInstance } from '@ave/core';
import { api, ApiError } from '../api';

interface Props {
  projectId: string;
  operations: OperationInstance[];
  /** Called after a change so the page can refetch. */
  onChanged: () => void;
}

/**
 * The transcript is produced on demand by the first operation that needs it. This offers a way to
 * start that without picking an AI/edit operation: it adds the (single) empty manual-cut, which
 * requires the transcript, or reruns/enables the existing one if it failed or was switched off.
 */
export function TranscriptLoader({ projectId, operations, onChanged }: Props) {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const manualCut = operations.find((o) => o.type === 'manual-cut');
  const busy = starting || operations.some((o) => o.enabled && (o.status === 'pending' || o.status === 'running'));
  const failure = error ?? (manualCut?.status === 'failed' ? manualCut.error ?? 'Loading the transcript failed' : null);

  const load = async () => {
    setError(null);
    setStarting(true);
    try {
      if (!manualCut) await api.addOperation(projectId, 'manual-cut', { spans: [] });
      else if (!manualCut.enabled) await api.updateOperation(projectId, manualCut.id, { enabled: true });
      else await api.rerunOperation(projectId, manualCut.id);
      onChanged();
    } catch (e) {
      setStarting(false);
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    }
  };

  if (busy) {
    return <p className="muted" role="status">Loading transcript... this can take a few minutes for long recordings.</p>;
  }
  return (
    <div className="transcript-loader">
      <p className="muted">The transcript has not been generated yet.</p>
      {failure && <p className="error">{failure}</p>}
      <button type="button" onClick={() => void load()}>Load transcript</button>
    </div>
  );
}
