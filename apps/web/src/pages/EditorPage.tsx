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
import { Icon } from '../ui/Icon';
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

  const back = (
    <Link to="/" className="back-link" title="All projects"><Icon name="back" /><span className="sr-only">Projects</span></Link>
  );
  if (error && !detail) {
    return (
      <div className="editor-page">
        <div className="editor-header"><div className="editor-heading">{back}<h1>Project</h1></div></div>
        <p className="alert" role="alert"><Icon name="alert" />{error}</p>
      </div>
    );
  }
  if (!detail || !id) {
    return (
      <div className="editor-page">
        <div className="empty-state importing-state"><span className="spinner large" /><span>Loading project…</span></div>
      </div>
    );
  }
  const { project, decision, transcript } = detail;
  const importing = project.durationSec === 0;
  return (
    <div className="editor-page">
      <header className="editor-header">
        <div className="editor-heading">
          {back}
          <div style={{ minWidth: 0 }}>
            <div className="crumbs"><Link to="/">Projects</Link> /</div>
            <h1 title={project.name}>{project.name}</h1>
          </div>
        </div>
        <div className="history-buttons">
          <button type="button" className="secondary" disabled={!detail.history.canUndo} onClick={() => void history('undo')} title="Undo (Ctrl/Cmd-Z)">
            <Icon name="undo" /><span className="label">Undo</span>
          </button>
          <button type="button" className="secondary" disabled={!detail.history.canRedo} onClick={() => void history('redo')} title="Redo (Ctrl/Cmd-Shift-Z)">
            <Icon name="redo" /><span className="label">Redo</span>
          </button>
        </div>
      </header>
      {error && <p className="alert" role="alert"><Icon name="alert" />{error}</p>}
      {importing ? (
        <div className="panel empty-state importing-state">
          <span className="spinner large" />
          <span>Importing… the editor will appear when the video is ready.</span>
        </div>
      ) : (
        <div className="editor-layout">
          <div className="editor-main">
            <section className="panel stage">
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
            </section>
            <section className="panel transcript-pane">
              <div className="panel-head">
                <h2><Icon name="text" />Transcript</h2>
                {transcript && (
                  <div className="transcript-hints">
                    <span>Click a word to seek</span>
                    <span>Select + <kbd>Del</kbd> to cut</span>
                    <span>Click a struck word to restore</span>
                  </div>
                )}
              </div>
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
          </div>
          <aside className="editor-side">
            <OperationsPanel projectId={id} operations={project.operations} jobs={detail.jobs} onChanged={load} />
            <ExportPanel
              projectId={id}
              kept={decision.keptSegments}
              exports={project.exports}
              jobs={detail.jobs}
              latestPreview={detail.latestPreview}
              onChanged={load}
            />
          </aside>
        </div>
      )}
    </div>
  );
}
