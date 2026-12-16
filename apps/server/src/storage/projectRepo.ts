import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  applySnapshot, snapshotOf,
  type AnalysisKey, type AnalysisMap, type EditableState, type EditDelta, type FootageType, type Language, type Project,
} from '@ave/core';
import { readJson, writeJsonAtomic } from './atomic';

export const HISTORY_CAP = 200;
const SUBDIRS = ['analysis', 'renders', 'history', 'results'];

export interface ProjectMeta { name: string; footageType: FootageType; language: Language }
interface Cursor { cursor: number }

const seqName = (n: number) => `${String(n).padStart(6, '0')}.json`;

export class ProjectRepository {
  constructor(private readonly dataDir: string) {}

  private get projectsDir() { return path.join(this.dataDir, 'projects'); }
  dirOf(id: string): string { return path.join(this.projectsDir, id); }

  async create(meta: ProjectMeta): Promise<{ project: Project; dir: string }> {
    const id = randomUUID();
    const dir = this.dirOf(id);
    for (const d of SUBDIRS) await fs.mkdir(path.join(dir, d), { recursive: true });
    const now = new Date().toISOString();
    const project: Project = {
      id, name: meta.name, footageType: meta.footageType, language: meta.language,
      durationSec: 0, operations: [], exports: [], createdAt: now, updatedAt: now,
    };
    await writeJsonAtomic(path.join(dir, 'project.json'), project);
    return { project, dir };
  }

  async get(id: string): Promise<Project | undefined> {
    const p = await readJson<Project>(path.join(this.dirOf(id), 'project.json'));
    return p && typeof p === 'object' && p.id === id ? p : undefined;
  }

  async list(): Promise<Project[]> {
    let names: string[];
    try { names = await fs.readdir(this.projectsDir); } catch { return []; }
    const all = await Promise.all(names.filter((n) => !n.endsWith('.tmp')).map((n) => this.get(n)));
    return all.filter((p): p is Project => p !== undefined).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async save(p: Project): Promise<Project> {
    const saved = { ...p, updatedAt: new Date().toISOString() };
    await writeJsonAtomic(path.join(this.dirOf(p.id), 'project.json'), saved);
    return saved;
  }

  async delete(id: string): Promise<void> {
    await fs.rm(this.dirOf(id), { recursive: true, force: true });
  }

  // ---- history ----
  private async historySeqs(id: string): Promise<number[]> {
    try {
      const files = await fs.readdir(path.join(this.dirOf(id), 'history'));
      return files.filter((f) => /^\d{6}\.json$/.test(f)).map((f) => parseInt(f, 10)).sort((a, b) => a - b);
    } catch { return []; }
  }

  private async cursorIndex(id: string, seqs: number[]): Promise<number> {
    const c = await readJson<Cursor>(path.join(this.dirOf(id), 'history', 'cursor.json'));
    const i = c ? seqs.indexOf(c.cursor) : -1;
    return i >= 0 ? i : seqs.length - 1;
  }

  async pushHistory(p: Project): Promise<void> {
    const hdir = path.join(this.dirOf(p.id), 'history');
    await fs.mkdir(hdir, { recursive: true });
    const seqs = await this.historySeqs(p.id);
    const idx = await this.cursorIndex(p.id, seqs);
    const stale = seqs.slice(idx + 1);
    for (const s of stale) await fs.rm(path.join(hdir, seqName(s)), { force: true });
    const kept = seqs.slice(0, idx + 1);
    const next = (seqs.at(-1) ?? 0) + 1; // monotonic, never reused
    await writeJsonAtomic(path.join(hdir, seqName(next)), snapshotOf(p));
    await writeJsonAtomic(path.join(hdir, 'cursor.json'), { cursor: next } satisfies Cursor);
    kept.push(next);
    for (const s of kept.slice(0, Math.max(0, kept.length - HISTORY_CAP))) {
      await fs.rm(path.join(hdir, seqName(s)), { force: true });
    }
  }

  private async step(id: string, delta: -1 | 1): Promise<Project | undefined> {
    const project = await this.get(id);
    if (!project) return undefined;
    const seqs = await this.historySeqs(id);
    const idx = await this.cursorIndex(id, seqs);
    const target = seqs[idx + delta];
    if (idx < 0 || target === undefined) return undefined;
    const snap = await readJson<EditableState>(path.join(this.dirOf(id), 'history', seqName(target)));
    if (!snap) return undefined;
    const applied = applySnapshot(project, snap, await this.resultCache(id));
    const saved = await this.save(applied);
    await writeJsonAtomic(path.join(this.dirOf(id), 'history', 'cursor.json'), { cursor: target } satisfies Cursor);
    return saved;
  }

  undo(id: string) { return this.step(id, -1); }
  redo(id: string) { return this.step(id, 1); }

  async historyState(id: string): Promise<{ canUndo: boolean; canRedo: boolean }> {
    const seqs = await this.historySeqs(id);
    if (seqs.length === 0) return { canUndo: false, canRedo: false };
    const idx = await this.cursorIndex(id, seqs);
    return { canUndo: idx > 0, canRedo: idx < seqs.length - 1 };
  }

  // ---- analysis ----
  async readAnalysis<K extends AnalysisKey>(id: string, k: K): Promise<AnalysisMap[K] | undefined> {
    return readJson<AnalysisMap[K]>(path.join(this.dirOf(id), 'analysis', `${k}.json`));
  }

  async writeAnalysis<K extends AnalysisKey>(id: string, k: K, v: AnalysisMap[K]): Promise<void> {
    const dir = path.join(this.dirOf(id), 'analysis');
    await fs.mkdir(dir, { recursive: true });
    const text = JSON.stringify(v, null, 2);
    await writeJsonAtomic(path.join(dir, `${k}.json`), v);
    const versions = await this.analysisVersions(id);
    versions[k] = createHash('sha1').update(text).digest('hex').slice(0, 12);
    await writeJsonAtomic(path.join(dir, 'versions.json'), versions);
  }

  async analysisVersions(id: string): Promise<Record<string, string>> {
    return (await readJson<Record<string, string>>(path.join(this.dirOf(id), 'analysis', 'versions.json'))) ?? {};
  }

  // ---- result cache ----
  async resultCache(id: string): Promise<Map<string, EditDelta>> {
    const dir = path.join(this.dirOf(id), 'results');
    const map = new Map<string, EditDelta>();
    let files: string[];
    try { files = await fs.readdir(dir); } catch { return map; }
    for (const f of files) {
      if (!f.endsWith('.json')) continue;
      const delta = await readJson<EditDelta>(path.join(dir, f));
      if (delta) map.set(decodeURIComponent(f.slice(0, -5)), delta);
    }
    return map;
  }

  async putResult(id: string, key: string, delta: EditDelta): Promise<void> {
    const dir = path.join(this.dirOf(id), 'results');
    await fs.mkdir(dir, { recursive: true });
    await writeJsonAtomic(path.join(dir, `${encodeURIComponent(key)}.json`), delta);
  }
}
