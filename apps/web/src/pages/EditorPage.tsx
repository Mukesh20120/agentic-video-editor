import { Link, useParams } from 'react-router-dom';

export function EditorPage() {
  const { id } = useParams();
  return (
    <div>
      <p><Link to="/">&larr; Projects</Link></p>
      <h1>Editor</h1>
      <p className="muted">Project {id}: the editor is not built yet.</p>
    </div>
  );
}
