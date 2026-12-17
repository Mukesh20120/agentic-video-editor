import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsPage } from './SettingsPage';
import { api } from '../api';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const passwordField = async (find: (t: string) => Promise<HTMLElement[]>, name: string) =>
  (await find(name)).find((el) => (el as HTMLInputElement).type === 'password') as HTMLInputElement;

const masked = { active: 'apiKey' as const, oauthToken: '••••wxyz', apiKey: '••••abcd', model: 'claude-opus-5-5' };

describe('SettingsPage', () => {
  it('shows only masked credentials, as password placeholders', async () => {
    vi.spyOn(api, 'getSettings').mockResolvedValue(masked);
    const { container, findAllByLabelText } = render(<SettingsPage />);
    const key = await passwordField(findAllByLabelText, 'API key');
    expect(key.type).toBe('password');
    expect(key.placeholder).toBe('••••abcd');
    expect(key.value).toBe('');
    const token = await passwordField(findAllByLabelText, 'Claude subscription token');
    expect(token.type).toBe('password');
    expect(token.placeholder).toBe('••••wxyz');
    expect(container.textContent).toContain('Subscription tokens are for your own personal use only. Use an API key when teammates use this tool.');
  });

  it('sends only the model when only the model changed', async () => {
    vi.spyOn(api, 'getSettings').mockResolvedValue(masked);
    const put = vi.spyOn(api, 'putSettings').mockResolvedValue(masked);
    const { findByLabelText, getByText } = render(<SettingsPage />);
    const model = (await findByLabelText('Model')) as HTMLInputElement;
    await waitFor(() => expect(model.value).toBe('claude-opus-5-5'));
    fireEvent.change(model, { target: { value: 'claude-x' } });
    fireEvent.click(getByText('Save'));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(put).toHaveBeenCalledWith({ model: 'claude-x' });
  });

  it('clears an edited credential input after save and treats empty active as none', async () => {
    vi.spyOn(api, 'getSettings').mockResolvedValue({ ...masked, active: '' as never });
    vi.spyOn(api, 'putSettings').mockResolvedValue({ ...masked, apiKey: '••••9999' });
    const { findAllByLabelText, getByText } = render(<SettingsPage />);
    const key = await passwordField(findAllByLabelText, 'API key');
    fireEvent.change(key, { target: { value: 'sk-secret-9999' } });
    fireEvent.click(getByText('Save'));
    await waitFor(() => expect(key.value).toBe(''));
    expect(api.putSettings).toHaveBeenCalledWith({ apiKey: 'sk-secret-9999' });
    expect(key.placeholder).toBe('••••9999');
  });

  it('shows the test-connection message', async () => {
    vi.spyOn(api, 'getSettings').mockResolvedValue(masked);
    vi.spyOn(api, 'testConnection').mockResolvedValue({ ok: false, message: 'Invalid API key' });
    const { findByText, getByText } = render(<SettingsPage />);
    await findByText('Test connection');
    fireEvent.click(getByText('Test connection'));
    expect(await findByText('Invalid API key')).toBeTruthy();
  });
});
