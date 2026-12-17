import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OperationInstance } from '@ave/core';
import { TranscriptLoader } from './TranscriptLoader';
import { api } from '../api';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const op = (over: Partial<OperationInstance>): OperationInstance => ({
  id: 'o1', type: 'manual-cut', params: { spans: [] }, enabled: true, order: 0,
  overrides: { restoredRemovalIds: [] }, status: 'done', ...over,
});

describe('TranscriptLoader', () => {
  it('adds an empty manual-cut to trigger transcription', async () => {
    const add = vi.spyOn(api, 'addOperation').mockResolvedValue(op({}));
    const onChanged = vi.fn();
    const { getByText, findByText } = render(<TranscriptLoader projectId="p1" operations={[op({ type: 'remove-silence', status: 'done' })]} onChanged={onChanged} />);
    fireEvent.click(getByText('Load transcript'));
    await waitFor(() => expect(add).toHaveBeenCalledWith('p1', 'manual-cut', { spans: [] }));
    expect(await findByText(/Loading transcript/)).toBeTruthy();
    expect(onChanged).toHaveBeenCalled();
  });

  it('shows progress instead of the button while an enabled op is running', () => {
    const { queryByText, getByText } = render(<TranscriptLoader projectId="p1" operations={[op({ status: 'running' })]} onChanged={() => {}} />);
    expect(queryByText('Load transcript')).toBeNull();
    expect(getByText(/Loading transcript/)).toBeTruthy();
  });

  it('shows the failure and reruns the existing manual-cut', async () => {
    const rerun = vi.spyOn(api, 'rerunOperation').mockResolvedValue({ jobId: 'j' });
    const add = vi.spyOn(api, 'addOperation');
    const { getByText } = render(<TranscriptLoader projectId="p1" operations={[op({ status: 'failed', error: 'whisper missing' })]} onChanged={() => {}} />);
    expect(getByText('whisper missing')).toBeTruthy();
    fireEvent.click(getByText('Load transcript'));
    await waitFor(() => expect(rerun).toHaveBeenCalledWith('p1', 'o1'));
    expect(add).not.toHaveBeenCalled();
  });
});
