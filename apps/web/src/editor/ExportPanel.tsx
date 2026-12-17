import { useState } from 'react';
import type { ExportRecord, TimeRange } from '@ave/core';
import { api, ApiError } from '../api';
import type { JobRecord, JobType } from '../api';
import { formatDuration } from './format';

export interface ExportPanelProps {
  projectId: string;
  kept: TimeRange[];
  exports: ExportRecord[];
  jobs: JobRecord[];
  latestPreview?: string;
  /** Called after a change so the page can refetch. */
  onChanged: () => void;
}

const message = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong');
const isActive = (j: JobRecord) => j.status === 'queued' || j.status === 'running';

/** The most recent job of a type (jobs are in creation order). */
const latest = (jobs: JobRecord[], type: JobType) => [...jobs].reverse().find((j) => j.type === type);

export function ExportPanel({ projectId, kept, exports, jobs, latestPreview, onChanged }: ExportPanelProps) {
  const [error, setError] = useState<string | null>(null);
  const empty = kept.length === 0;

  const run = async (fn: () => Promise<unknown>) => {
    try { setError(null); await fn(); onChanged(); } catch (e) { setError(message(e)); }
  };

  const job = (type: 'preview' | 'export', label: string, start: () => Promise<unknown>) => {
    const j = latest(jobs, type);
    const active = j && isActive(j);
    // Server progress is a 0..100 percentage.
    const pct = j ? Math.max(0, Math.min(100, Math.round(j.progress))) : 0;
    return (
      <div className="export-job" data-testid={`job-${type}`}>
        <button type="button" disabled={empty || !!active} onClick={() => void run(start)}>{label}</button>
        {active && (
          <span className="export-progress">
            {j.status === 'queued' ? 'Queued' : `${pct}%`}
            <progress value={pct} max={100} />
            <button type="button" onClick={() => void run(() => api.cancelJob(j.id))}>Cancel</button>
          </span>
        )}
        {j && !active && (j.status === 'failed' || j.status === 'interrupted' || j.status === 'cancelled') && (
          <span className="export-failed">
            <span className="error">
              {j.status === 'failed' ? j.error ?? 'Failed' : j.status === 'interrupted' ? 'Interrupted' : 'Cancelled'}
            </span>
            <button type="button" onClick={() => void run(() => api.resumeJob(j.id))}>
              {j.status === 'failed' ? 'Retry' : 'Resume'}
            </button>
          </span>
        )}
        {j?.status === 'done' && j.warnings?.map((w) => <span key={w} className="muted export-warning">{w}</span>)}
      </div>
    );
  };

  return (
    <section className="export-panel">
      <h2>Render</h2>
      {empty && <p className="muted">Nothing left to export</p>}
      {job('preview', 'Render preview', () => api.preview(projectId))}
      <p className="muted hint">Preview is quick and low quality, and has no loudness normalization. Export applies it.</p>
      {latestPreview && (
        <video className="preview-video" controls preload="metadata" src={api.mediaUrl(projectId, latestPreview)} />
      )}
      {job('export', 'Export 16:9', () => api.exportVideo(projectId))}
      {error && <p className="error">{error}</p>}
      {exports.length > 0 && (
        <>
          <h3>Exports</h3>
          <ul className="export-list">
            {[...exports].reverse().map((x) => (
              <li key={x.id}>
                <span>{new Date(x.createdAt).toLocaleString()} ({formatDuration(x.durationSec)})</span>{' '}
                <a href={api.mediaUrl(projectId, x.videoFile, { download: true })} download>MP4</a>
                {x.srtFile && <> <a href={api.mediaUrl(projectId, x.srtFile, { download: true })} download>SRT</a></>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
