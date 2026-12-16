import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { FootageType } from '@ave/core';
import { api } from '../api';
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

  return (
    <div>
      <h1>Projects</h1>

      <section className="card">
        <h2>New project</h2>
        <form onSubmit={onSubmit} className="upload-form">
          <label>Name
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Untitled" disabled={busy} maxLength={200} />
          </label>
          <label>Footage type
            <select value={footage} onChange={(e) => setFootage(e.target.value as FootageType)} disabled={busy}>
              {(Object.keys(FOOTAGE_LABELS) as FootageType[]).map((k) => <option key={k} value={k}>{FOOTAGE_LABELS[k]}</option>)}
            </select>
          </label>
          <label>Language
            <span className="static-value">English</span>
          </label>
          <label>Video file
            <input type="file" accept="video/*,audio/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} disabled={busy} />
          </label>
          <button type="submit" disabled={busy || !file}>Upload and import</button>
        </form>

        {phase.kind === 'uploading' && (
          <div className="progress-block">
            <div>Uploading… {Math.round(phase.fraction * 100)}%</div>
            <progress max={1} value={phase.fraction} />
          </div>
        )}
        {phase.kind === 'ingesting' && (
          <div className="progress-block">
            <div>{phase.label || 'Importing'}… {Math.round(phase.progress)}%</div>
            <progress max={100} value={phase.progress} />
          </div>
        )}
        {formError && <p className="error" role="alert">{formError}</p>}
      </section>

      <section>
        <h2>Your projects</h2>
        {listError && <p className="error" role="alert">{listError}</p>}
        {deleteError && <p className="error" role="alert">{deleteError}</p>}
        {projects === null && !listError && <p className="muted">Loading…</p>}
        {projects?.length === 0 && <p className="muted">No projects yet. Upload a recording above.</p>}
        {projects && projects.length > 0 && (
          <table className="projects">
            <thead>
              <tr><th>Name</th><th>Duration</th><th>Language</th><th>Last edited</th><th /></tr>
            </thead>
            <tbody>
              {projects.map((p) => {
                const importing = p.durationSec === 0;
                return (
                  <tr key={p.id}>
                    <td>{importing ? p.name : <Link to={`/p/${p.id}`}>{p.name}</Link>}</td>
                    <td>{importing ? <em>Importing…</em> : formatDuration(p.durationSec)}</td>
                    <td>{p.language === 'en' ? 'English' : p.language}</td>
                    <td>{new Date(p.updatedAt).toLocaleString()}</td>
                    <td><button className="link-danger" onClick={() => void onDelete(p)}>Delete</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
