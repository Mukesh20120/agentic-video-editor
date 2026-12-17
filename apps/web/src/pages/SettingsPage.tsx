import { useEffect, useState } from 'react';
import { api, ApiError } from '../api';
import type { Settings, SettingsUpdate } from '../api';

type Active = 'oauth' | 'apiKey' | null;
const DEFAULT_MODEL = 'claude-opus-5-5';
const message = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong');

export function SettingsPage() {
  const [saved, setSaved] = useState<Settings | null>(null);
  const [active, setActive] = useState<Active>(null);
  const [model, setModel] = useState(DEFAULT_MODEL);
  const [oauthToken, setOauthToken] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // The server reports "none" as '' (or null); inputs are never seeded with credentials.
  const adopt = (s: Settings) => {
    setSaved(s);
    setActive(s.active || null);
    setModel(s.model || DEFAULT_MODEL);
    setOauthToken('');
    setApiKey('');
  };

  useEffect(() => {
    let live = true;
    api.getSettings().then((s) => { if (live) adopt(s); }, (e) => { if (live) setError(message(e)); });
    return () => { live = false; };
  }, []);

  const save = async () => {
    if (!saved) return;
    const update: SettingsUpdate = {};
    if (active !== (saved.active || null)) update.active = active;
    if (model !== saved.model) update.model = model;
    if (oauthToken) update.oauthToken = oauthToken;
    if (apiKey) update.apiKey = apiKey;
    setError(null); setStatus(null); setTestResult(null);
    if (Object.keys(update).length === 0) { setStatus('Nothing to save'); return; }
    setBusy(true);
    try {
      adopt(await api.putSettings(update));
      setStatus('Saved');
    } catch (e) { setError(message(e)); } finally { setBusy(false); }
  };

  const clear = async (field: 'oauthToken' | 'apiKey') => {
    setError(null); setStatus(null);
    try { adopt(await api.putSettings({ [field]: '' })); setStatus('Cleared'); } catch (e) { setError(message(e)); }
  };

  const test = async () => {
    setError(null); setStatus(null); setTestResult(null); setBusy(true);
    try { setTestResult(await api.testConnection()); } catch (e) { setError(message(e)); } finally { setBusy(false); }
  };

  if (!saved) return <div><h1>Settings</h1>{error ? <p className="error">{error}</p> : <p className="muted">Loading...</p>}</div>;

  return (
    <div className="settings-page">
      <h1>Settings</h1>
      <p className="muted">Subscription tokens are for your own personal use only. Use an API key when teammates use this tool.</p>
      <fieldset className="settings-group">
        <legend>Active credential</legend>
        <label><input type="radio" name="active" checked={active === 'oauth'} onChange={() => setActive('oauth')} /> Claude subscription token</label>
        <label><input type="radio" name="active" checked={active === 'apiKey'} onChange={() => setActive('apiKey')} /> API key</label>
        <label><input type="radio" name="active" checked={active === null} onChange={() => setActive(null)} /> None</label>
      </fieldset>
      <div className="settings-field">
        <label htmlFor="oauth-token">Claude subscription token</label>
        <span className="settings-row">
          <input id="oauth-token" type="password" autoComplete="off" value={oauthToken} placeholder={saved.oauthToken ?? 'Not set'} onChange={(e) => setOauthToken(e.target.value)} />
          {saved.oauthToken && <button type="button" onClick={() => void clear('oauthToken')}>Clear</button>}
        </span>
      </div>
      <div className="settings-field">
        <label htmlFor="api-key">API key</label>
        <span className="settings-row">
          <input id="api-key" type="password" autoComplete="off" value={apiKey} placeholder={saved.apiKey ?? 'Not set'} onChange={(e) => setApiKey(e.target.value)} />
          {saved.apiKey && <button type="button" onClick={() => void clear('apiKey')}>Clear</button>}
        </span>
      </div>
      <div className="settings-field">
        <label htmlFor="model">Model</label>
        <input id="model" type="text" value={model} onChange={(e) => setModel(e.target.value)} />
      </div>
      <div className="settings-actions">
        <button type="button" disabled={busy} onClick={() => void save()}>Save</button>
        <button type="button" disabled={busy} onClick={() => void test()}>Test connection</button>
      </div>
      {status && <p className="muted" role="status">{status}</p>}
      {testResult && <p className={testResult.ok ? 'muted' : 'error'} role="status">{testResult.message}</p>}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
