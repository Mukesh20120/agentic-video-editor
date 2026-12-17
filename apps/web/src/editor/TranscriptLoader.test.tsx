import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OperationInstance } from '@ave/core';
import { TranscriptLoader } from './TranscriptLoader';
import { api } from '../api';
import type { OperationDescriptor } from '../api';

const desc = (type: string, requires: string[]): OperationDescriptor =>
  ({ type, label: type, description: '', aiCapable: false, requires, jsonSchema: {}, defaultParams: {} });

beforeEach(() => {
  vi.spyOn(api, 'listOperations').mockResolvedValue([
    desc('manual-cut', ['transcript']), desc('remove-fillers', ['transcript']), desc('remove-silence', ['silences']),
  ]);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const op = (over: Partial<OperationInstance>): OperationInstance => ({
  id: 'o1', type: 'manual-cut', params: { spans: [] }, enabled: true, order: 0,
  overrides: { restoredRemovalIds: [] }, status: 'done', ...over,
});
const flush = () => waitFor(() => expect(api.listOperations).toHaveBeenCalled());

describe('TranscriptLoader', () => {
  it('adds an empty manual-cut and shows loading until the refetch resolves', async () => {
    const add = vi.spyOn(api, 'addOperation').mockResolvedValue(op({}));
    let finish!: () => void;
    const onChanged = vi.fn(() => new Promise<void>((r) => { finish = r; }));
    const { getByText, findByText, rerender } = render(<TranscriptLoader projectId="p1" operations={[op({ id: 's', type: 'remove-silence' })]} onChanged={onChanged} />);
    fireEvent.click(getByText('Load transcript'));
    await waitFor(() => expect(add).toHaveBeenCalledWith('p1', 'manual-cut', { spans: [] }));
    expect(await findByText(/Loading transcript/)).toBeTruthy();
    finish();
    rerender(<TranscriptLoader projectId="p1" operations={[op({ status: 'pending' })]} onChanged={onChanged} />);
    expect(await findByText(/Loading transcript/)).toBeTruthy();
  });

  it('shows progress while an enabled transcript-requiring op is running', async () => {
    const { queryByText, getByText } = render(<TranscriptLoader projectId="p1" operations={[op({ status: 'running' })]} onChanged={() => {}} />);
    await flush();
    expect(queryByText('Load transcript')).toBeNull();
    expect(getByText(/Loading transcript/)).toBeTruthy();
  });

  it('does not treat a running remove-silence as loading the transcript', async () => {
    const { getByText, queryByText } = render(<TranscriptLoader projectId="p1" operations={[op({ id: 's', type: 'remove-silence', status: 'running' })]} onChanged={() => {}} />);
    await flush();
    await waitFor(() => expect(getByText('Load transcript')).toBeTruthy());
    expect(queryByText(/Loading transcript/)).toBeNull();
  });

  it('leaves the loading state when the added op then fails, showing its error and Retry', async () => {
    vi.spyOn(api, 'addOperation').mockResolvedValue(op({}));
    const rerun = vi.spyOn(api, 'rerunOperation').mockResolvedValue({ jobId: 'j' });
    const { getByText, findByText, rerender, queryByText } = render(<TranscriptLoader projectId="p1" operations={[]} onChanged={() => {}} />);
    fireEvent.click(getByText('Load transcript'));
    await findByText(/Loading transcript/);
    rerender(<TranscriptLoader projectId="p1" operations={[op({ status: 'pending' })]} onChanged={() => {}} />);
    expect(getByText(/Loading transcript/)).toBeTruthy();
    rerender(<TranscriptLoader projectId="p1" operations={[op({ status: 'failed', error: 'whisper missing' })]} onChanged={() => {}} />);
    expect(await findByText('whisper missing')).toBeTruthy();
    expect(queryByText(/Loading transcript/)).toBeNull();
    fireEvent.click(getByText('Retry'));
    await waitFor(() => expect(rerun).toHaveBeenCalledWith('p1', 'o1'));
  });

  it('shows the error and Retry again when a retried remove-fillers fails again', async () => {
    const rerun = vi.spyOn(api, 'rerunOperation').mockResolvedValue({ jobId: 'j' });
    const failed = [op({ id: 'f', type: 'remove-fillers', status: 'failed', error: 'boom' })];
    const onChanged = vi.fn().mockResolvedValue(undefined);
    const { findByText, getByText, queryByText } = render(<TranscriptLoader projectId="p1" operations={failed} onChanged={onChanged} />);
    fireEvent.click(await findByText('Retry'));
    await waitFor(() => expect(rerun).toHaveBeenCalledWith('p1', 'f'));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(await findByText('boom')).toBeTruthy();
    expect(getByText('Retry')).toBeTruthy();
    expect(queryByText(/Loading transcript/)).toBeNull();
  });

  it('shows the error and Retry again when a rerun of manual-cut fails again', async () => {
    const rerun = vi.spyOn(api, 'rerunOperation').mockResolvedValue({ jobId: 'j' });
    const failed = [op({ status: 'failed', error: 'whisper missing' })];
    const { findByText, getByText, queryByText } = render(<TranscriptLoader projectId="p1" operations={failed} onChanged={() => {}} />);
    fireEvent.click(await findByText('Retry'));
    await waitFor(() => expect(rerun).toHaveBeenCalledTimes(1));
    expect(await findByText('whisper missing')).toBeTruthy();
    expect(getByText('Retry')).toBeTruthy();
    expect(queryByText(/Loading transcript/)).toBeNull();
  });
});
