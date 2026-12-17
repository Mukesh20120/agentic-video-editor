import { Link, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { ProjectsPage } from './pages/ProjectsPage';
import { EditorPage } from './pages/EditorPage';
import { SettingsPage } from './pages/SettingsPage';
import { Icon } from './ui/Icon';

export function App() {
  // The editor lives under Projects, so keep that tab lit there too.
  const inEditor = useLocation().pathname.startsWith('/p/');
  return (
    <>
      <header className="topbar">
        <Link to="/" className="brand">
          <span className="brand-mark"><Icon name="film" size={16} /></span>
          <span className="brand-text">Agentic Video Editor</span>
        </Link>
        <nav className="topnav">
          <NavLink to="/" end className={({ isActive }) => (isActive || inEditor ? 'active' : undefined)}><Icon name="grid" />Projects</NavLink>
          <NavLink to="/settings"><Icon name="settings" />Settings</NavLink>
        </nav>
      </header>
      <main>
        <Routes>
          <Route path="/" element={<ProjectsPage />} />
          <Route path="/p/:id" element={<EditorPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route
            path="*"
            element={
              <div className="not-found">
                <h1>Page not found</h1>
                <p className="muted" style={{ marginTop: 8 }}><Link to="/">Back to projects</Link></p>
              </div>
            }
          />
        </Routes>
      </main>
    </>
  );
}
