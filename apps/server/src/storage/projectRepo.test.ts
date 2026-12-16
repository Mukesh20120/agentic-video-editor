import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { OperationInstance, Project } from '@ave/core';
import { InvalidProjectIdError, ProjectRepository } from './projectRepo';
import { writeFileAtomic } from './atomic';

let dir: string;
let repo: ProjectRepository;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ave-repo-'));
  repo = new ProjectRepository(dir);
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

const meta = { name: 'demo', footageType: 'camera', language: 'en' } as const;
const op = (id: string, extra: Partial<OperationInstance> = {}): OperationInstance => ({
  id, type: 'remove-fillers', params: {}, enabled: true, order: 0,
  overrides: { restoredRemovalIds: [] }, status: 'pending', ...extra,
});
const withOps = (p: Project, ids: string[]): Project => ({ ...p, operations: ids.map((i) => op(i)) });
const ids = (p: Project | undefined) => p?.operations.map((o) => o.id);

describe('ProjectRepository', () => {
  it('create makes layout and get round-trips', async () => {
    const { project, dir: pdir } = await repo.create(meta);
    for (const d of ['analysis', 'renders', 'history', 'results']) {
      expect((await fs.stat(path.join(pdir, d))).isDirectory()).toBe(true);
    }
    expect(project).toMatchObject({ durationSec: 0, operations: [], exports: [] });
    expect(await repo.get(project.id)).toEqual(project);
    expect(await repo.historyState(project.id)).toEqual({ canUndo: false, canRedo: false });
    expect(await repo.get('nope')).toBeUndefined();
  });

  it('list is ordered by updatedAt desc and save bumps it', async () => {
    const a = (await repo.create({ ...meta, name: 'a' })).project;
    const b = (await repo.create({ ...meta, name: 'b' })).project;
    await new Promise((r) => setTimeout(r, 5));
    const saved = await repo.save(a);
    expect(saved.updatedAt > a.updatedAt).toBe(true);
    expect((await repo.list()).map((p) => p.id)).toEqual([a.id, b.id]);
  });

  it('crash leftovers: stale project.json.tmp is ignored by get and list', async () => {
    const { project, dir: pdir } = await repo.create(meta);
    await fs.writeFile(path.join(pdir, 'project.json.tmp'), '{"half');
    await fs.writeFile(path.join(pdir, 'project.json.abc123.tmp'), '{"half');
    await fs.writeFile(path.join(dir, 'projects', 'stray.tmp'), 'x');
    await fs.mkdir(path.join(dir, 'projects', 'empty-folder'));
    expect(await repo.get(project.id)).toEqual(project);
    expect((await repo.list()).map((p) => p.id)).toEqual([project.id]);
  });

  it('delete removes the folder', async () => {
    const { project, dir: pdir } = await repo.create(meta);
    await repo.delete(project.id);
    await expect(fs.stat(pdir)).rejects.toThrow();
    expect(await repo.get(project.id)).toBeUndefined();
  });

  it('writeFileAtomic leaves no tmp file and cleans up on failure', async () => {
    const f = path.join(dir, 'x.json');
    await writeFileAtomic(f, 'hi');
    expect(await fs.readdir(dir)).not.toContainEqual(expect.stringMatching(/\.tmp$/));
    await expect(writeFileAtomic(path.join(dir, 'missing', 'x.json'), 'hi')).rejects.toThrow();
  });

  it('undo/redo walk history and a push after undo clears redo', async () => {
    const { project } = await repo.create(meta);
    const id = project.id;
    for (const s of [['a'], ['a', 'b'], ['a', 'b', 'c']]) {
      const next = await repo.save(withOps(project, s));
      await repo.pushHistory(next);
    }
    expect(await repo.historyState(id)).toEqual({ canUndo: true, canRedo: false });
    await repo.undo(id);
    const u2 = await repo.undo(id);
    expect(ids(u2)).toEqual(['a']);
    expect(ids(await repo.get(id))).toEqual(['a']);
    expect(await repo.undo(id)).toBeUndefined();
    expect(ids(await repo.redo(id))).toEqual(['a', 'b']);
    await repo.undo(id);
    await repo.pushHistory(await repo.save(withOps(project, ['a', 'z'])));
    expect(await repo.historyState(id)).toEqual({ canUndo: true, canRedo: false });
    expect(await repo.redo(id)).toBeUndefined();
    expect(ids(await repo.undo(id))).toEqual(['a']);
  });

  it('caps history at 200 files', async () => {
    const { project } = await repo.create(meta);
    for (let i = 0; i < 205; i++) await repo.pushHistory(withOps(project, [`op${i}`]));
    const files = (await fs.readdir(path.join(repo.dirOf(project.id), 'history'))).filter((f) => /^\d{6}\.json$/.test(f));
    expect(files).toHaveLength(200);
    expect(await repo.historyState(project.id)).toEqual({ canUndo: true, canRedo: false });
    for (let i = 0; i < 199; i++) await repo.undo(project.id);
    expect(ids(await repo.get(project.id))).toEqual(['op5']);
    expect(await repo.undo(project.id)).toBeUndefined();
  }, 30000);

  it('undo restores result from the result cache as done', async () => {
    const { project } = await repo.create(meta);
    const delta = { removals: [{ id: 'r', start: 1, end: 2, reason: 'filler' }] };
    await repo.putResult(project.id, 'k:1/x', delta);
    expect((await repo.resultCache(project.id)).get('k:1/x')).toEqual(delta);
    const withResult = { ...project, operations: [op('a', { resultKey: 'k:1/x', result: delta, status: 'done' })] };
    await repo.pushHistory(withResult);
    await repo.pushHistory({ ...withResult, operations: [...withResult.operations, op('b')] });
    const undone = await repo.undo(project.id);
    expect(undone?.operations).toHaveLength(1);
    expect(undone?.operations[0]).toMatchObject({ status: 'done', result: delta });
  });

  it('writeAnalysis stores the file and a content hash per key', async () => {
    const { project } = await repo.create(meta);
    await repo.writeAnalysis(project.id, 'silences', [{ start: 1, end: 2 }]);
    expect(await repo.readAnalysis(project.id, 'silences')).toEqual([{ start: 1, end: 2 }]);
    const v1 = await repo.analysisVersions(project.id);
    expect(v1.silences).toMatch(/^[0-9a-f]{12}$/);
    await repo.writeAnalysis(project.id, 'silences', [{ start: 3, end: 4 }]);
    expect((await repo.analysisVersions(project.id)).silences).not.toBe(v1.silences);
  });

  it('rejects unsafe ids: get undefined, delete/undo/redo throw, nothing removed', async () => {
    const { project } = await repo.create(meta);
    await fs.writeFile(path.join(dir, 'sentinel'), 'x');
    for (const bad of ['../x', '..', '', '.', 'a/b']) {
      expect(await repo.get(bad)).toBeUndefined();
      await expect(repo.delete(bad)).rejects.toBeInstanceOf(InvalidProjectIdError);
      await expect(repo.undo(bad)).rejects.toBeInstanceOf(InvalidProjectIdError);
      await expect(repo.redo(bad)).rejects.toBeInstanceOf(InvalidProjectIdError);
      await expect(repo.historyState(bad)).rejects.toBeInstanceOf(InvalidProjectIdError);
    }
    expect(await fs.readFile(path.join(dir, 'sentinel'), 'utf8')).toBe('x');
    expect(await repo.get(project.id)).toEqual(project);
  });

  it('resultCache skips files with undecodable names', async () => {
    const { project } = await repo.create(meta);
    await repo.putResult(project.id, 'good', {});
    await fs.writeFile(path.join(repo.dirOf(project.id), 'results', '%E0%A4%A.json'), '{}');
    expect([...(await repo.resultCache(project.id)).keys()]).toEqual(['good']);
  });

  it('concurrent writeAnalysis calls keep every version', async () => {
    const { project } = await repo.create(meta);
    await Promise.all([
      repo.writeAnalysis(project.id, 'silences', [{ start: 1, end: 2 }]),
      repo.writeAnalysis(project.id, 'audio', { wavPath: 'a.wav' }),
      repo.writeAnalysis(project.id, 'probe', { durationSec: 1, fps: 30, width: 1, height: 1, hasAudio: true }),
    ]);
    expect(Object.keys(await repo.analysisVersions(project.id)).sort()).toEqual(['audio', 'probe', 'silences']);
  });
});
