import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError } from '../api';
import type { ProjectDetail } from '../api';
import { Player } from '../editor/Player';
import { TimelineBar } from '../editor/TimelineBar';
import { Transcript } from '../editor/Transcript';
import { OperationsPanel } from '../editor/OperationsPanel';
import { ExportPanel } from '../editor/ExportPanel';
import { TranscriptLoader } from '../editor/TranscriptLoader';
import { manualCutAction, orderedSpan, restorePatch, withJob } from '../editor/editActions';

export function EditorPage() {
  const { id } = useParams();
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [time, setTime] = useState(0);
  const [seekRequest, setSeekRequest] = useState<{ t: number; nonce: number }>();

  const load = useCallback(async () => {
    if (!id) return;
    try {
      setDetail(await api.getProject(id));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Failed to load project');
    }
  }, [id]);

  useEffect(() => {
    if (!id) return;
    void load();
    return api.subscribe(id, (e) => {
      if (e.kind === 'job') {
        const job = e.job;
        setDetail((d) => (d ? withJob(d, job) : d));
        if (job.status === 'done' || job.status === 'failed') void load();
      } else {
        void load();
      }
    });
  }, [id, load]);

  const fail = (e: unknown) => setError(e instanceof ApiError ? e.message : 'Something went wrong');

  // Latest detail for handlers that must stay referentially stable (the transcript is memoised).
  const detailRef = useRef(detail);
  detailRef.current = detail;

  const onSeek = useCallback((t: number) => setSeekRequest((r) => ({ t, nonce: (r?.nonce ?? 0) + 1 })), []);

  const onRestore = useCallback(async (operationId: string, removalId: string) => {
    const d = detailRef.current;
    const op = d?.project.operations.find((o) => o.id === operationId);
    const patch = op && restorePatch(op, removalId);
    if (!d || !patch) return;
    try {
      await api.updateOperation(d.project.id, operationId, patch);
      await load();
    } catch (e) { fail(e); }
  }, [load]);

  const onManualCut = useCallback(async (fromWordId: string, toWordId: string) => {
    const d = detailRef.current;
    const span = d?.transcript && orderedSpan(d.transcript.words, fromWordId, toWordId);
    if (!d || !span) return;
    const action = manualCutAction(d.project.operations, span);
    try {
      if (action.kind === 'add') await api.addOperation(d.project.id, 'manual-cut', action.params);
      else await api.updateOperation(d.project.id, action.opId, { params: action.params });
      await load();
    } catch (e) { fail(e); }
  }, [load]);

  const history = useCallback(async (which: 'undo' | 'redo') => {
    if (!id) return;
    try {
      const r = await api[which](id);
      setDetail((d) => (d ? { ...d, project: r.project, decision: r.decision, history: r.history } : d));
      setError(null);
    } catch (e) { fail(e); }
  }, [id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z') return;
      const t = e.target;
      if (t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
      e.preventDefault();
      void history(e.shiftKey ? 'redo' : 'undo');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [history]);

  const back = <p><Link to="/">&larr; Projects</Link></p>;
  if (error && !detail) return <div>{back}<p className="error">{error}</p></div>;
  if (!detail || !id) return <div>{back}<p className="muted">Loading...</p></div>;

  const { project, decision, transcript } = detail;
  const importing = project.durationSec === 0;

  return (
    <div className="editor-page">
      {back}
      <div className="editor-title">
        <h1>{project.name}</h1>
        <div className="history-buttons">
          <button type="button" disabled={!detail.history.canUndo} onClick={() => void history('undo')} title="Ctrl/Cmd-Z">Undo</button>
          <button type="button" disabled={!detail.history.canRedo} onClick={() => void history('redo')} title="Ctrl/Cmd-Shift-Z">Redo</button>
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {importing ? (
        <p className="muted">Importing... the editor will appear when the video is ready.</p>
      ) : (
        <>
          <Player
            src={api.mediaUrl(id, 'proxy.mp4')}
            kept={decision.keptSegments}
            captions={decision.captions}
            onTime={setTime}
            seekRequest={seekRequest}
          />
          <TimelineBar
            duration={project.durationSec}
            kept={decision.keptSegments}
            removals={decision.removals}
            currentTime={time}
            onSeek={onSeek}
          />
          <div className="editor-columns">
            <section className="transcript-pane">
              <h2>Transcript</h2>
              {transcript ? (
                <Transcript
                  words={transcript.words}
                  sentences={transcript.sentences}
                  removals={decision.removals}
                  currentTime={time}
                  onSeek={onSeek}
                  onRestore={onRestore}
                  onManualCut={onManualCut}
                />
              ) : <TranscriptLoader projectId={id} operations={project.operations} onChanged={load} />}
            </section>
            <div className="side-column">
              <OperationsPanel projectId={id} operations={project.operations} jobs={detail.jobs} onChanged={load} />
              <ExportPanel
                projectId={id}
                kept={decision.keptSegments}
                exports={project.exports}
                jobs={detail.jobs}
                latestPreview={detail.latestPreview}
                onChanged={load}
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
