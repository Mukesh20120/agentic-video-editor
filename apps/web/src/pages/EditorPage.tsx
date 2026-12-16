import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError } from '../api';
import type { ProjectDetail } from '../api';
import { Player } from '../editor/Player';
import { TimelineBar } from '../editor/TimelineBar';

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
      if (e.kind === 'project' || (e.kind === 'job' && e.job.status === 'done')) void load();
    });
  }, [id, load]);

  const back = <p><Link to="/">&larr; Projects</Link></p>;
  if (error && !detail) return <div>{back}<p className="error">{error}</p></div>;
  if (!detail || !id) return <div>{back}<p className="muted">Loading...</p></div>;

  const { project, decision } = detail;
  const importing = project.durationSec === 0;

  return (
    <div>
      {back}
      <h1>{project.name}</h1>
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
            onSeek={(t) => setSeekRequest({ t, nonce: (seekRequest?.nonce ?? 0) + 1 })}
          />
        </>
      )}
    </div>
  );
}
