import { useState } from 'react';
import type { ExportRecord, TimeRange } from '@ave/core';
import { api, ApiError } from '../api';
import type { JobRecord, JobType } from '../api';
import { formatDuration } from './format';
import { Icon } from '../ui/Icon';
import type { IconName } from '../ui/Icon';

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

  const job = (type: 'preview' | 'export', label: string, icon: IconName, start: () => Promise<unknown>) => {
    const j = latest(jobs, type);
    const active = j && isActive(j);
    // Server progress is a 0..100 percentage.
    const pct = j ? Math.max(0, Math.min(100, Math.round(j.progress))) : 0;
    return (
      <div className="export-job" data-testid={`job-${type}`}>
        <button type="button" className={type === 'preview' ? 'secondary' : undefined}
          disabled={empty || !!active} onClick={() => void run(start)}>
          <Icon name={icon} />{label}
        </button>
        {active && (
          <span className="export-progress">
            <span>{j.status === 'queued' ? 'Queued' : `${pct}%`}</span>
            <progress value={pct} max={100} />
            <button type="button" className="ghost icon-only" title="Cancel" onClick={() => void run(() => api.cancelJob(j.id))}>
              <Icon name="x" /><span className="sr-only">Cancel</span>
            </button>
          </span>
        )}
        {j && !active && (j.status === 'failed' || j.status === 'interrupted' || j.status === 'cancelled') && (
          <span className="export-failed">
            <span className="error">
              {j.status === 'failed' ? j.error ?? 'Failed' : j.status === 'interrupted' ? 'Interrupted' : 'Cancelled'}
            </span>
            <button type="button" className="secondary small" onClick={() => void run(() => api.resumeJob(j.id))}>
              {j.status === 'failed' ? 'Retry' : 'Resume'}
            </button>
          </span>
        )}
        {j?.status === 'done' && j.warnings?.map((w) => <span key={w} className="muted export-warning">{w}</span>)}
      </div>
    );
  };
  return (
    <section className="panel export-panel">
      <div className="panel-head"><h2><Icon name="download" />Render</h2></div>
      {empty && <p className="export-empty">Nothing left to export</p>}
      <div className="export-jobs">
        {job('preview', 'Render preview', 'play', () => api.preview(projectId))}
        <p className="hint">Preview is quick and low quality, and has no loudness normalization. Export applies it.</p>
        {latestPreview && (
          <video className="preview-video" controls preload="metadata" src={api.mediaUrl(projectId, latestPreview)} />
        )}
        {job('export', 'Export 16:9', 'download', () => api.exportVideo(projectId))}
      </div>
      {error && <p className="alert" role="alert"><Icon name="alert" />{error}</p>}
      {exports.length > 0 && (
        <div className="export-history">
          <h3>Exports</h3>
          <ul className="export-list">
            {[...exports].reverse().map((x) => (
              <li key={x.id}>
                <span className="export-when">{new Date(x.createdAt).toLocaleString()} · <b>{formatDuration(x.durationSec)}</b></span>
                <a href={api.mediaUrl(projectId, x.videoFile, { download: true })} download><Icon name="download" size={12} />MP4</a>
                {x.srtFile && <a href={api.mediaUrl(projectId, x.srtFile, { download: true })} download><Icon name="download" size={12} />SRT</a>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
