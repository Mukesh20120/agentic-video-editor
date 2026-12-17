import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExportPanel } from './ExportPanel';
import { api } from '../api';
import type { JobRecord } from '../api';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const job = (over: Partial<JobRecord>): JobRecord => ({
  id: 'j1', projectId: 'p1', type: 'export', label: 'Export', status: 'running', progress: 40, payload: {}, createdAt: 'x', ...over,
});
const base = { projectId: 'p1', kept: [{ start: 0, end: 5 }], exports: [], jobs: [], onChanged: () => {} };

describe('ExportPanel', () => {
  it('disables rendering with a hint when nothing is kept', () => {
    const { getByText } = render(<ExportPanel {...base} kept={[]} />);
    expect(getByText('Nothing left to export')).toBeTruthy();
    expect((getByText('Export 16:9') as HTMLButtonElement).disabled).toBe(true);
    expect((getByText('Render preview') as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows percent progress from a 0..100 job and starts an export', async () => {
    const exp = vi.spyOn(api, 'exportVideo').mockResolvedValue({ jobId: 'j2' });
    const { getByText, rerender } = render(<ExportPanel {...base} />);
    fireEvent.click(getByText('Export 16:9'));
    await waitFor(() => expect(exp).toHaveBeenCalledWith('p1'));
    rerender(<ExportPanel {...base} jobs={[job({})]} />);
    expect(getByText(/40%/)).toBeTruthy();
    expect((getByText('Export 16:9') as HTMLButtonElement).disabled).toBe(true);
  });

  it('offers Resume for interrupted and Retry for failed jobs', async () => {
    const resume = vi.spyOn(api, 'resumeJob').mockResolvedValue(job({}));
    const { getByText, rerender } = render(<ExportPanel {...base} jobs={[job({ status: 'interrupted' })]} />);
    fireEvent.click(getByText('Resume'));
    await waitFor(() => expect(resume).toHaveBeenCalledWith('j1'));
    rerender(<ExportPanel {...base} jobs={[job({ status: 'failed', error: 'ffmpeg exploded' })]} />);
    expect(getByText('ffmpeg exploded')).toBeTruthy();
    expect(getByText('Retry')).toBeTruthy();
  });

  it('lists exports with MP4 and SRT download links and the preview video', () => {
    const exports = [{ id: 'e1', createdAt: '2026-01-01T00:00:00Z', videoFile: 'renders/export-a.mp4', srtFile: 'renders/export-a.srt', durationSec: 65 }];
    const { getByText, container } = render(<ExportPanel {...base} exports={exports} latestPreview="renders/preview-1.mp4" />);
    expect(getByText('MP4').getAttribute('href')).toBe('/api/projects/p1/media/renders/export-a.mp4?download');
    expect(getByText('SRT').getAttribute('href')).toBe('/api/projects/p1/media/renders/export-a.srt?download');
    expect(container.querySelector('video')?.getAttribute('src')).toBe('/api/projects/p1/media/renders/preview-1.mp4');
    expect(container.textContent).toContain('no loudness normalization');
  });
});
