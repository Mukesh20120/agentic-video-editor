import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from './api';

function mockFetch(status: number, body: unknown) {
  const fn = vi.fn(async () => new Response(body === undefined ? null : JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe('api', () => {
  it('throws ApiError with the server message on non-2xx', async () => {
    mockFetch(400, { error: 'x' });
    const err = await api.listProjects().catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.message).toBe('x');
    expect(err.status).toBe(400);
  });

  it('falls back to a generic message when the body is not JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>', { status: 502 })));
    await expect(api.listProjects()).rejects.toThrow('Request failed (502)');
  });

  it('returns parsed JSON and handles 204', async () => {
    mockFetch(200, [{ id: 'a' }]);
    expect(await api.listProjects()).toEqual([{ id: 'a' }]);
    mockFetch(204, undefined);
    await expect(api.deleteProject('a')).resolves.toBeUndefined();
  });

  it('sends JSON bodies and encodes ids', async () => {
    const fn = mockFetch(201, { id: 'o' });
    await api.addOperation('p/1', 'remove-silence', { strength: 'light' });
    const [url, init] = fn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/projects/p%2F1/operations');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ type: 'remove-silence', params: { strength: 'light' } });
  });

  it('mediaUrl encodes each path segment but keeps slashes', () => {
    expect(api.mediaUrl('p1', 'renders/my file#1.mp4')).toBe('/api/projects/p1/media/renders/my%20file%231.mp4');
    expect(api.mediaUrl('p1', 'proxy.mp4')).toBe('/api/projects/p1/media/proxy.mp4');
  });
});
