import { useCallback, useEffect, useRef, useState } from 'react';
import type { DragEvent, FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { FootageType } from '@ave/core';
import { api } from '../api';
import { Icon } from '../ui/Icon';
import type { ProjectSummary } from '../api';

const FOOTAGE_LABELS: Record<FootageType, string> = {
  camera: 'Camera',
  screen: 'Screen recording',
  'screen-webcam': 'Screen + webcam',
};

function formatDuration(sec: number): string {
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = String(m).padStart(h ? 2 : 1, '0');
  return `${h ? `${h}:` : ''}${mm}:${String(r).padStart(2, '0')}`;
}

function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

/** "5 min ago" style for recent edits, a date otherwise. */
function formatEdited(iso: string): string {
  const then = new Date(iso);
  const mins = Math.round((Date.now() - then.getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days} d ago`;
  return then.toLocaleDateString();
}

type Phase =
  | { kind: 'idle' }
  | { kind: 'uploading'; fraction: number }
  | { kind: 'ingesting'; progress: number; label: string };

export function ProjectsPage() {
  const navigate = useNavigate();
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [footage, setFootage] = useState<FootageType>('camera');
  const [file, setFile] = useState<File | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [formError, setFormError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const stopWatching = useRef<(() => void) | null>(null);

  const refresh = useCallback(async () => {
    try {
      setProjects(await api.listProjects());
      setListError(null);
    } catch (e) {
      setListError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
    return () => stopWatching.current?.();
  }, [refresh]);

  // While any project is still importing (e.g. started before a reload), keep the list fresh.
  const anyImporting = projects?.some((p) => p.durationSec === 0) ?? false;
  useEffect(() => {
    if (!anyImporting) return;
    const t = setInterval(() => void refresh(), 3000);
    return () => clearInterval(t);
  }, [anyImporting, refresh]);

  /** Follows an ingest job via SSE, with polling as a fallback (the project is deleted if ingest fails). */
  function watchIngest(projectId: string, jobId: string) {
    let finished = false;
    const finish = (fn: () => void) => {
      if (finished) return;
      finished = true;
      stop();
      fn();
    };
    const onJob = (job: { status: string; progress: number; label: string; error?: string }) => {
      if (job.status === 'done') {
        finish(() => navigate(`/p/${projectId}`));
      } else if (job.status === 'failed' || job.status === 'cancelled' || job.status === 'interrupted') {
        finish(() => {
          setPhase({ kind: 'idle' });
          setFormError(job.error ?? `Import ${job.status}`);
          void refresh();
        });
      } else {
        setPhase({ kind: 'ingesting', progress: job.progress, label: job.label });
      }
    };
    const unsubscribe = api.subscribe(projectId, (ev) => {
      if (ev.kind === 'job' && ev.job.id === jobId) onJob(ev.job);
    });
    const poll = setInterval(() => {
      api.getJob(jobId).then(onJob).catch(() => { /* transient; SSE or the next poll will catch up */ });
    }, 1500);
    function stop() {
      unsubscribe();
      clearInterval(poll);
      stopWatching.current = null;
    }
    stopWatching.current = stop;
    setPhase({ kind: 'ingesting', progress: 0, label: 'Importing' });
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!file) return;
    setFormError(null);
    const form = new FormData();
    form.append('name', name.trim() || file.name.replace(/\.[^.]+$/, ''));
    form.append('footageType', footage);
    form.append('language', 'en');
    form.append('file', file);
    setPhase({ kind: 'uploading', fraction: 0 });
    try {
      const { projectId, jobId } = await api.uploadProject(form, (fraction) => setPhase({ kind: 'uploading', fraction }));
      watchIngest(projectId, jobId);
    } catch (err) {
      setPhase({ kind: 'idle' });
      setFormError(err instanceof Error ? err.message : String(err));
    }
  }

  async function onDelete(p: ProjectSummary) {
    if (!window.confirm(`Delete "${p.name}"? This cannot be undone.`)) return;
    setDeleteError(null);
    try {
      await api.deleteProject(p.id);
    } catch (e) {
      // Separate state: refresh() clears listError and must not hide this.
      setDeleteError(e instanceof Error ? e.message : String(e));
      return;
    }
    void refresh();
  }

  const busy = phase.kind !== 'idle';

  const onDrop = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setDragging(false);
    if (busy) return;
    const dropped = e.dataTransfer.files?.[0];
    if (dropped) setFile(dropped);
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h1>Projects</h1>
          <p>Upload a recording, then cut silences, fillers and retakes from its transcript.</p>
        </div>
      </div>

      <section className="card">
        <div className="panel-head"><h2><Icon name="plus" />New project</h2></div>
        <form onSubmit={onSubmit} className="upload-grid">
          <label
            className={`dropzone${dragging ? ' dragging' : ''}${busy ? ' disabled' : ''}`}
            onDragOver={(e) => { e.preventDefault(); if (!busy) setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <input type="file" accept="video/*,audio/*" aria-label="Video file"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)} disabled={busy} />
            <span className="dropzone-icon"><Icon name={file ? 'film' : 'upload'} size={22} /></span>
            {file ? (
              <>
                <span className="file-name">{file.name}</span>
                <span className="hint">{formatBytes(file.size)} · click or drop to replace</span>
              </>
            ) : (
              <>
                <span><strong>Drop a video here</strong> or click to browse</span>
                <span className="hint">Video or audio files</span>
              </>
            )}
          </label>
          <div className="upload-fields">
            <label className="field">Name
              <input value={name} onChange={(e) => setName(e.target.value)}
                placeholder={file ? file.name.replace(/\.[^.]+$/, '') : 'Untitled'} disabled={busy} maxLength={200} />
            </label>
            <label className="field">Footage type
              <select value={footage} onChange={(e) => setFootage(e.target.value as FootageType)} disabled={busy}>
                {(Object.keys(FOOTAGE_LABELS) as FootageType[]).map((k) => <option key={k} value={k}>{FOOTAGE_LABELS[k]}</option>)}
              </select>
            </label>
            <div className="field">Language
              <span className="static-value">English</span>
            </div>
            <button type="submit" disabled={busy || !file}>
              {busy ? <span className="spinner" /> : <Icon name="upload" />}
              Upload and import
            </button>
          </div>
        </form>
        {phase.kind === 'uploading' && (
          <div className="progress-block">
            <div className="progress-label"><span>Uploading…</span><span>{Math.round(phase.fraction * 100)}%</span></div>
            <progress max={1} value={phase.fraction} />
          </div>
        )}
        {phase.kind === 'ingesting' && (
          <div className="progress-block">
            <div className="progress-label"><span>{phase.label || 'Importing'}…</span><span>{Math.round(phase.progress)}%</span></div>
            <progress max={100} value={phase.progress} />
          </div>
        )}
        {formError && <p className="alert" role="alert"><Icon name="alert" />{formError}</p>}
      </section>

      <section>
        <div className="section-head">
          <h2>Your projects</h2>
          {projects && projects.length > 0 && <span className="count">{projects.length} {projects.length === 1 ? 'project' : 'projects'}</span>}
        </div>
        {listError && <p className="alert" role="alert"><Icon name="alert" />{listError}</p>}
        {deleteError && <p className="alert" role="alert"><Icon name="alert" />{deleteError}</p>}
        {projects === null && !listError && (
          <div className="empty-state"><span className="spinner large" /><span>Loading…</span></div>
        )}
        {projects?.length === 0 && (
          <div className="empty-state panel">
            <Icon name="film" size={36} />
            <span>No projects yet. Upload a recording above.</span>
          </div>
        )}
        {projects && projects.length > 0 && (
          <div className="project-grid">
            {projects.map((p) => {
              const importing = p.durationSec === 0;
              return (
                <article className="project-card" key={p.id}>
                  <div className="project-thumb">
                    {importing ? (
                      <span className="importing"><span className="spinner" />Importing…</span>
                    ) : (
                      <>
                        <Icon name="film" size={32} />
                        <video src={`${api.mediaUrl(p.id, 'proxy.mp4')}#t=0.5`} preload="metadata" muted playsInline tabIndex={-1} />
                        <span className="duration">{formatDuration(p.durationSec)}</span>
                      </>
                    )}
                  </div>
                  <div className="project-body">
                    <div>
                      {importing ? <span className="name">{p.name}</span> : <Link className="name" to={`/p/${p.id}`}>{p.name}</Link>}
                      <div className="project-meta" title={new Date(p.updatedAt).toLocaleString()}>
                        {p.language === 'en' ? 'English' : p.language} · Edited {formatEdited(p.updatedAt)}
                      </div>
                    </div>
                    <button className="danger-ghost icon-only" title={`Delete ${p.name}`} onClick={() => void onDelete(p)}>
                      <Icon name="trash" /><span className="sr-only">Delete</span>
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
