import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  buildRenderPlan, compose, groupLines, NothingToRenderError, parseLoudnormJson, toAss, toOutputCaptions, toSrt,
  type CaptionLine, type ExportRecord, type LoudnormMeasured,
} from '@ave/core';
import type { EventBus } from '../jobs/events';
import type { JobContext, JobQueue, JobRecord } from '../jobs/queue';
import { runFfmpeg } from '../media/ffmpeg';
import { probe } from '../media/probe';
import { writeFileAtomic } from '../storage/atomic';
import type { ProjectRepository } from '../storage/projectRepo';
import { ProjectLocks } from './operationService';
import { ProjectNotFoundError } from './analysisService';

export type RenderMode = 'preview' | 'export';
export interface RenderJobPayload {
  mode: RenderMode;
  /** Output file relative to the project dir, e.g. `renders/export-2026-12-16T10-00-00-000Z.mp4`. */
  output: string;
}

export const CAPTION_FONT = 'Noto Sans';
export const NOTHING_LEFT = 'Nothing left to export';
export const LOUDNORM_SKIPPED_WARNING =
  'The audio is silent or nearly silent, so loudness normalization was skipped';

/** Progress weights: segments 60 %, join 5 %, final 35 % (the loudnorm measure pass takes 10 of the 35). */
const W_SEGMENTS = 60;
const W_JOIN = 5;
const W_MEASURE = 10;

/** Media route whitelist for files inside `renders/`. */
export const RENDER_FILE_RE = /^(preview|export)-[\w.-]+\.(mp4|srt)$/;

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

export class RenderService {
  constructor(
    private readonly repo: ProjectRepository,
    private readonly queue: JobQueue,
    private readonly bus: EventBus,
  ) {
    queue.register('preview', (job, ctx) => this.runJob(job, ctx));
    queue.register('export', (job, ctx) => this.runJob(job, ctx));
  }

  /** Enqueues a preview/export job; the output name is fixed at enqueue time (a resume overwrites it). */
  enqueue(projectId: string, mode: RenderMode): JobRecord {
    const payload: RenderJobPayload = { mode, output: `renders/${mode}-${stamp()}.mp4` };
    return this.queue.enqueue(projectId, mode, mode === 'export' ? 'Export' : 'Preview', payload);
  }

  /** Newest `renders/preview-*.mp4`, relative to the project dir. */
  async latestPreview(projectId: string): Promise<string | undefined> {
    const files = await this.renderFiles(projectId);
    const previews = files.filter((f) => f.startsWith('preview-') && f.endsWith('.mp4') && RENDER_FILE_RE.test(f) && !f.includes('.tmp'));
    previews.sort();
    const last = previews.at(-1);
    return last && `renders/${last}`;
  }

  /** Startup sweep: removes work dirs and `.tmp` outputs left by a crashed render. */
  async recover(): Promise<void> {
    for (const { id } of await this.repo.list()) {
      const dir = path.join(this.repo.dirOf(id), 'renders');
      for (const f of await this.renderFiles(id)) {
        if (f.startsWith('work-') || f.includes('.tmp')) await fs.rm(path.join(dir, f), { recursive: true, force: true });
      }
    }
  }

  async runJob(job: JobRecord, ctx: JobContext): Promise<void> {
    const { mode, output } = job.payload as RenderJobPayload;
    const projectId = job.projectId;
    const project = await this.repo.get(projectId);
    if (!project) throw new ProjectNotFoundError(projectId);
    const decision = compose(project);
    if (decision.keptSegments.length === 0) throw new Error(NOTHING_LEFT);

    const dir = this.repo.dirOf(projectId);
    const rendersDir = path.join(dir, 'renders');
    const workDir = path.join(rendersDir, `work-${job.id}`);
    const outputPath = path.join(dir, output);
    const tmpOutput = `${outputPath}.tmp.mp4`;
    const inputPath = path.join(dir, mode === 'export' ? 'source.mp4' : 'proxy.mp4');
    const { signal } = ctx;

    await fs.rm(workDir, { recursive: true, force: true });
    await fs.mkdir(workDir, { recursive: true });
    try {
      const info = await probe(inputPath);
      ctx.progress(0);

      // Captions (output timeline), ASS for burning in, SRT for export.
      let lines: CaptionLine[] = [];
      let assPath: string | undefined;
      if (decision.captions) {
        lines = groupLines(toOutputCaptions(decision.captions, decision.keptSegments), decision.captions.style.maxWordsPerLine);
        if (lines.length > 0) {
          assPath = path.join(workDir, 'captions.ass');
          await fs.writeFile(assPath, toAss(lines, decision.captions.style, info, CAPTION_FONT));
        }
      }

      let plan;
      try {
        plan = buildRenderPlan({ mode, inputPath, workDir, outputPath, decision, probe: info, assPath });
      } catch (e) {
        if (e instanceof NothingToRenderError) throw new Error(NOTHING_LEFT);
        throw e;
      }

      // 1. Segments (60 %, weighted by duration).
      const total = plan.segments.reduce((s, x) => s + x.durationSec, 0) || 1;
      let doneSec = 0;
      for (const seg of plan.segments) {
        await runFfmpeg(seg.args, {
          signal, durationSec: seg.durationSec,
          onProgress: (p) => ctx.progress(((doneSec + (p / 100) * seg.durationSec) / total) * W_SEGMENTS),
        });
        doneSec += seg.durationSec;
        ctx.progress((doneSec / total) * W_SEGMENTS);
      }

      // 2. Join (5 %).
      await fs.writeFile(plan.concatListPath, plan.concatList);
      await runFfmpeg(plan.joinArgs, { signal });
      ctx.progress(W_SEGMENTS + W_JOIN);

      // 3. Loudnorm measure (export with a loudnorm effect only).
      let measured: LoudnormMeasured | undefined;
      let finalStart = W_SEGMENTS + W_JOIN;
      if (plan.measureArgs) {
        const { stderr } = await runFfmpeg(plan.measureArgs, {
          signal, durationSec: total, onProgress: (p) => ctx.progress(finalStart + (p / 100) * W_MEASURE),
        });
        measured = parseLoudnormJson(stderr);
        finalStart += W_MEASURE;
        ctx.progress(finalStart);
      }

      // 4. Final pass.
      const fin = plan.final(measured);
      await fs.writeFile(fin.script.path, fin.script.content);
      await runFfmpeg(fin.args, {
        signal, durationSec: total, onProgress: (p) => ctx.progress(finalStart + (p / 100) * (100 - finalStart)),
      });
      signal.throwIfAborted();
      if (mode === 'export' && decision.audio.some((a) => a.kind === 'loudnorm') && !fin.loudnormApplied) {
        ctx.warn(LOUDNORM_SKIPPED_WARNING);
      }
      await fs.rename(tmpOutput, outputPath);

      if (mode === 'export') {
        let srtFile: string | undefined;
        try {
          if (lines.length > 0) {
            srtFile = output.replace(/\.mp4$/, '.srt');
            await writeFileAtomic(path.join(dir, srtFile), toSrt(lines));
          }
          const record: ExportRecord = {
            id: randomUUID(), createdAt: new Date().toISOString(), videoFile: output, durationSec: decision.outputDurationSec,
          };
          if (srtFile) record.srtFile = srtFile;
          await ProjectLocks.run(projectId, async () => {
            const p = await this.repo.get(projectId);
            if (!p) throw new ProjectNotFoundError(projectId);
            await this.repo.save({ ...p, exports: [...p.exports, record] });
          });
        } catch (e) {
          // Don't leave an export on disk that no ExportRecord points to.
          await fs.rm(outputPath, { force: true });
          if (srtFile) await fs.rm(path.join(dir, srtFile), { force: true });
          throw e;
        }
      } else {
        // Keep only the newest preview.
        const name = path.basename(output);
        for (const f of await this.renderFiles(projectId)) {
          if (f !== name && f.startsWith('preview-') && !f.includes('.tmp') && RENDER_FILE_RE.test(f)) await fs.rm(path.join(rendersDir, f), { force: true });
        }
      }
      this.bus.publish(projectId, { kind: 'project', projectId });
      ctx.progress(100);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
      await fs.rm(tmpOutput, { force: true });
    }
  }

  private async renderFiles(projectId: string): Promise<string[]> {
    try { return await fs.readdir(path.join(this.repo.dirOf(projectId), 'renders')); } catch { return []; }
  }
}
