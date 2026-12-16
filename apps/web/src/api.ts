import type { EditDelta, FootageType, Language, OperationInstance, Project, Transcript } from '@ave/core';

export class ApiError extends Error {
  constructor(message: string, readonly status = 0) {
    super(message);
    this.name = 'ApiError';
  }
}

// Mirrors the server's job record / SSE shapes (the web never imports server code).
export type JobType = 'ingest' | 'analysis' | 'operation' | 'preview' | 'export';
export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'interrupted' | 'cancelled';
export interface JobRecord {
  id: string; projectId: string; type: JobType; label: string; status: JobStatus;
  progress: number; error?: string; warnings?: string[]; payload: unknown; createdAt: string;
}
export type ServerEvent = { kind: 'job'; job: JobRecord } | { kind: 'project'; projectId: string };

export interface ProjectSummary {
  id: string; name: string; durationSec: number; language: Language; footageType: FootageType;
  updatedAt: string; createdAt: string;
}
export interface DecisionHistory { canUndo: boolean; canRedo: boolean }
// The decision is an opaque EditDecision from core; the editor task will type it further.
export type EditDecisionView = Record<string, unknown>;
export interface ProjectDetail {
  project: Project; decision: EditDecisionView; history: DecisionHistory; jobs: JobRecord[];
  transcript?: Transcript; latestPreview?: string;
}
export interface OperationDescriptor {
  type: string; label: string; description: string; aiCapable: boolean;
  jsonSchema: unknown; defaultParams: unknown;
}
export interface Settings { active: 'oauth' | 'apiKey' | null; oauthToken?: string; apiKey?: string; model: string }
export type SettingsUpdate = Partial<{ active: 'oauth' | 'apiKey' | null; oauthToken: string; apiKey: string; model: string }>;
export interface UploadResult { projectId: string; jobId: string }
export type { EditDelta, OperationInstance };

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { 'content-type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError('Cannot reach the server');
  }
  if (!res.ok) throw new ApiError(await errorMessage(res), res.status);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

async function errorMessage(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: unknown };
    if (typeof data.error === 'string' && data.error) return data.error;
  } catch { /* not JSON */ }
  return `Request failed (${res.status})`;
}

const enc = encodeURIComponent;
const proj = (id: string) => `/api/projects/${enc(id)}`;

export const api = {
  listProjects: () => request<ProjectSummary[]>('GET', '/api/projects'),
  getProject: (id: string) => request<ProjectDetail>('GET', proj(id)),
  deleteProject: (id: string) => request<void>('DELETE', proj(id)),

  /** Multipart upload via XHR so upload progress (0..1) can be reported. */
  uploadProject(form: FormData, onProgress?: (fraction: number) => void): Promise<UploadResult> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/projects');
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total);
      };
      xhr.onerror = () => reject(new ApiError('Cannot reach the server'));
      xhr.onabort = () => reject(new ApiError('Upload cancelled'));
      xhr.onload = () => {
        let data: { error?: unknown } & Partial<UploadResult> = {};
        try { data = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
        if (xhr.status >= 200 && xhr.status < 300 && data.projectId && data.jobId) {
          resolve({ projectId: data.projectId, jobId: data.jobId });
        } else {
          reject(new ApiError(typeof data.error === 'string' && data.error ? data.error : `Request failed (${xhr.status})`, xhr.status));
        }
      };
      xhr.send(form);
    });
  },

  listOperations: () => request<OperationDescriptor[]>('GET', '/api/operations'),
  addOperation: (projectId: string, type: string, params?: unknown) =>
    request<OperationInstance>('POST', `${proj(projectId)}/operations`, { type, params }),
  updateOperation: (
    projectId: string, opId: string,
    patch: { params?: unknown; enabled?: boolean; order?: number; restoredRemovalIds?: string[] },
  ) => request<OperationInstance>('PATCH', `${proj(projectId)}/operations/${enc(opId)}`, patch),
  deleteOperation: (projectId: string, opId: string) =>
    request<void>('DELETE', `${proj(projectId)}/operations/${enc(opId)}`),
  rerunOperation: (projectId: string, opId: string) =>
    request<{ jobId: string }>('POST', `${proj(projectId)}/operations/${enc(opId)}/rerun`),
  undo: (projectId: string) => request<{ project: Project; decision: EditDecisionView; history: DecisionHistory }>('POST', `${proj(projectId)}/undo`),
  redo: (projectId: string) => request<{ project: Project; decision: EditDecisionView; history: DecisionHistory }>('POST', `${proj(projectId)}/redo`),
  preview: (projectId: string) => request<{ jobId: string }>('POST', `${proj(projectId)}/preview`),
  exportVideo: (projectId: string) => request<{ jobId: string }>('POST', `${proj(projectId)}/export`),

  getJob: (jobId: string) => request<JobRecord>('GET', `/api/jobs/${enc(jobId)}`),
  cancelJob: (jobId: string) => request<JobRecord>('POST', `/api/jobs/${enc(jobId)}/cancel`),
  resumeJob: (jobId: string) => request<JobRecord>('POST', `/api/jobs/${enc(jobId)}/resume`),

  getSettings: () => request<Settings>('GET', '/api/settings'),
  putSettings: (update: SettingsUpdate) => request<Settings>('PUT', '/api/settings', update),
  testConnection: () => request<{ ok: boolean; message: string }>('POST', '/api/settings/test-connection'),

  /** Subscribes to a project's SSE stream; returns an unsubscribe function. */
  subscribe(projectId: string, onEvent: (e: ServerEvent) => void): () => void {
    const es = new EventSource(`${proj(projectId)}/events`);
    es.onmessage = (m) => {
      try { onEvent(JSON.parse(m.data) as ServerEvent); } catch { /* ignore malformed */ }
    };
    return () => es.close();
  },

  /** `file` is a path like `proxy.mp4` or `renders/<name>`; segments are encoded, slashes kept. */
  mediaUrl: (projectId: string, file: string, opts?: { download?: boolean }) =>
    `${proj(projectId)}/media/${file.split('/').map(enc).join('/')}${opts?.download ? '?download' : ''}`,
};
