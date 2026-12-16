import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectsPage } from './ProjectsPage';
import { api, ApiError } from '../api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const project = { id: 'p1', name: 'Demo', durationSec: 10, language: 'en', footageType: 'camera', updatedAt: '2026-01-01T00:00:00Z', createdAt: '2026-01-01T00:00:00Z' } as const;

afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = ''; });

describe('ProjectsPage delete', () => {
  it('keeps the error visible after a failed delete', async () => {
    vi.spyOn(api, 'listProjects').mockResolvedValue([project]);
    vi.spyOn(api, 'deleteProject').mockRejectedValue(new ApiError('Project is busy'));
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const el = document.createElement('div');
    document.body.append(el);
    const root = createRoot(el);
    await act(async () => { root.render(<MemoryRouter><ProjectsPage /></MemoryRouter>); });
    const btn = [...el.querySelectorAll('button')].find((b) => b.textContent === 'Delete')!;
    await act(async () => { btn.click(); });
    await act(async () => {});
    expect(el.textContent).toContain('Project is busy');
    await act(async () => { root.unmount(); });
  });
});
