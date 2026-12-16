import type { EditDecision } from '../compose';
import type { AudioEffect, ProbeInfo } from '../types';

/**
 * Segment-based render plan (deviation 3): every kept segment is re-encoded on
 * its own (frame-snapped video, sample-exact PCM audio), the segments are
 * concat-copied into joined.mkv, then one final pass applies captions and
 * loudness and encodes the deliverable. Pure: builds argv lists and file
 * contents only; the caller runs ffmpeg and writes the files.
 */

export interface LoudnormMeasured {
  input_i: string;
  input_tp: string;
  input_lra: string;
  input_thresh: string;
  target_offset: string;
}

export interface RenderInput {
  mode: 'preview' | 'export';
  inputPath: string;
  workDir: string;
  outputPath: string;
  decision: EditDecision;
  probe: ProbeInfo;
  /** Already written by the caller when captions exist. */
  assPath?: string;
  /** Passed to ass=...:fontsdir= (optional; system fonts otherwise). */
  fontsDir?: string;
  /** Pass-2 values. */
  loudnorm?: { measured: LoudnormMeasured; effect: AudioEffect };
}

export interface RenderPlan {
  segments: { args: string[]; outFile: string; durationSec: number }[];
  /** ffconcat file content, for the caller to write at concatListPath. */
  concatListPath: string;
  concatList: string;
  /** concat demuxer, -c copy -> joined.mkv */
  joinArgs: string[];
  /** Loudnorm pass 1 on joined.mkv (export with loudnorm only). Parse stderr with parseLoudnormJson. */
  measureArgs?: string[];
  /**
   * Captions + loudnorm + final encode to `outputPath + '.tmp.mp4'` (caller renames).
   * Also (re)computes the final filter script in `filterScripts`: call this
   * BEFORE writing filterScripts.
   */
  finalArgs(measured?: LoudnormMeasured): string[];
  /** path -> content the caller writes before running finalArgs. */
  filterScripts: Record<string, string>;
}

export class NothingToRenderError extends Error {
  constructor(message = 'Nothing to render: the edit keeps no part of the video') {
    super(message);
    this.name = 'NothingToRenderError';
  }
}

const AUDIO_RATE = 48000;
const FADE_SEC = 0.012;
/** Below this, fade-in and fade-out would overlap: skip both. */
const MIN_FADE_SEGMENT_SEC = 0.03;

const SETTINGS = {
  export: { segCrf: '14', segPreset: 'veryfast', finalCrf: '18', finalPreset: 'medium' },
  preview: { segCrf: '26', segPreset: 'ultrafast', finalCrf: '28', finalPreset: 'veryfast' },
} as const;

const COMMON = ['-hide_banner', '-nostdin', '-y', '-nostats', '-progress', 'pipe:1'];

/**
 * Escape a file path for use as a filter option value inside a filtergraph
 * (ffmpeg's two escaping levels). Level 1 (option value): `\ ' :` are
 * backslash-escaped. Level 2 (filtergraph): `\ ' [ ] , ;` are backslash-escaped.
 */
export function escapeFilterPath(p: string): string {
  const level1 = p.replace(/[\\':]/g, (c) => `\\${c}`);
  return level1.replace(/[\\'[\],;]/g, (c) => `\\${c}`);
}

/** Extract loudnorm's print_format=json block (the last {...}) from ffmpeg stderr. */
export function parseLoudnormJson(stderr: string): LoudnormMeasured {
  const end = stderr.lastIndexOf('}');
  const start = end < 0 ? -1 : stderr.lastIndexOf('{', end);
  if (start < 0) throw new Error('loudnorm measurement: no JSON block found in ffmpeg output');
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(stderr.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    throw new Error('loudnorm measurement: JSON block could not be parsed');
  }
  const keys = ['input_i', 'input_tp', 'input_lra', 'input_thresh', 'target_offset'] as const;
  const out = {} as LoudnormMeasured;
  for (const k of keys) {
    const v = obj[k];
    if (typeof v !== 'string') throw new Error(`loudnorm measurement: missing "${k}" in JSON block`);
    out[k] = v;
  }
  return out;
}

/** 6 decimals, rounded down (a seek must never land past the frame's pts). */
function fmtFloor(t: number): string {
  return (Math.floor(t * 1e6 + 1e-6) / 1e6).toFixed(6);
}
/** 6 decimals, rounded up (a duration limit must never cut the last frame). */
function fmtCeil(t: number): string {
  return (Math.ceil(t * 1e6 - 1e-6) / 1e6).toFixed(6);
}
function num(n: number): string {
  return String(n);
}

function ffconcatQuote(p: string): string {
  return `'${p.replace(/'/g, "'\\''")}'`;
}

export function buildRenderPlan(input: RenderInput): RenderPlan {
  const { mode, probe, decision } = input;
  if (!probe.hasAudio) {
    throw new Error('Cannot render: the input has no audio stream (ingest must provide a stereo audio track)');
  }
  const fps = probe.fps;
  if (!(fps > 0)) throw new Error(`Cannot render: invalid fps ${fps}`);
  const set = SETTINGS[mode];
  const workDir = input.workDir.replace(/\/+$/, '');
  const fpsArg = num(fps);

  // 1. Snap to frames and build one encode per non-empty segment.
  const segments: RenderPlan['segments'] = [];
  for (const seg of decision.keptSegments) {
    const n = Math.round((seg.end - seg.start) * fps);
    if (n <= 0) continue;
    const startFrame = Math.round(seg.start * fps);
    const start = startFrame / fps;
    const dur = n / fps;
    const samples = Math.round(dur * AUDIO_RATE);
    const outFile = `${workDir}/seg_${String(segments.length + 1).padStart(5, '0')}.mkv`;

    const audio = [`aresample=${AUDIO_RATE}:first_pts=0`];
    if (dur >= MIN_FADE_SEGMENT_SEC) {
      audio.push(`afade=t=in:st=0:d=${FADE_SEC}`, `afade=t=out:st=${(dur - FADE_SEC).toFixed(6)}:d=${FADE_SEC}`);
    }
    audio.push('apad', `atrim=end_sample=${samples}`);

    const args = [
      ...COMMON,
      '-ss', fmtFloor(start),
      '-i', input.inputPath,
      '-t', fmtCeil(dur),
      '-map', '0:v:0',
      '-map', '0:a:0',
      '-vf', 'setpts=PTS-STARTPTS',
      '-af', audio.join(','),
      '-frames:v', String(n),
      '-r', fpsArg,
      '-c:v', 'libx264',
      '-crf', set.segCrf,
      '-preset', set.segPreset,
      '-pix_fmt', 'yuv420p',
      '-c:a', 'pcm_s16le',
      '-ar', String(AUDIO_RATE),
      '-ac', '2',
      '-f', 'matroska',
      outFile,
    ];
    segments.push({ args, outFile, durationSec: dur });
  }
  if (segments.length === 0) throw new NothingToRenderError();

  // 2. Join (concat demuxer, stream copy). Explicit durations keep offsets exact.
  const concatListPath = `${workDir}/list.ffconcat`;
  const joinedPath = `${workDir}/joined.mkv`;
  const concatList =
    'ffconcat version 1.0\n' +
    segments.map((s) => `file ${ffconcatQuote(s.outFile)}\nduration ${s.durationSec.toFixed(6)}\n`).join('');
  const joinArgs = [
    ...COMMON,
    '-f', 'concat',
    '-safe', '0',
    '-i', concatListPath,
    '-map', '0',
    '-c', 'copy',
    '-f', 'matroska',
    joinedPath,
  ];

  // 3. Loudness (export only; preview skips it for speed).
  const effect =
    input.loudnorm?.effect ?? decision.audio.find((e): e is AudioEffect => e.kind === 'loudnorm');
  const wantLoudnorm = mode === 'export' && effect !== undefined;
  const target = effect && `I=${num(effect.targetLufs)}:TP=${num(effect.truePeak)}:LRA=${num(effect.lra)}`;
  const measureArgs = wantLoudnorm
    ? [
        ...COMMON,
        '-i', joinedPath,
        '-map', '0:a:0',
        '-vn',
        '-af', `loudnorm=${target}:print_format=json`,
        '-f', 'null',
        '-',
      ]
    : undefined;

  // 4. Final pass.
  const scriptPath = `${workDir}/final.filter`;
  const filterScripts: Record<string, string> = {};

  const videoChain = input.assPath
    ? `ass=filename=${escapeFilterPath(input.assPath)}` +
      (input.fontsDir ? `:fontsdir=${escapeFilterPath(input.fontsDir)}` : '')
    : 'null';

  function buildScript(measured: LoudnormMeasured | undefined): string {
    let audioChain = 'anull';
    if (wantLoudnorm) {
      if (!measured) {
        throw new Error('loudnorm: measured values are required for the final export pass (run measureArgs first)');
      }
      const values = [measured.input_i, measured.input_tp, measured.input_lra, measured.input_thresh, measured.target_offset];
      // Silent audio measures -inf; loudnorm rejects that and there is nothing to normalize anyway.
      if (values.every((v) => Number.isFinite(Number(v)))) {
        audioChain =
          `loudnorm=${target}:measured_I=${measured.input_i}:measured_TP=${measured.input_tp}` +
          `:measured_LRA=${measured.input_lra}:measured_thresh=${measured.input_thresh}` +
          `:offset=${measured.target_offset}:linear=true,aresample=${AUDIO_RATE}`;
      }
    }
    return (
      `[0:v]${videoChain}[vout];\n` +
      `[0:a]${audioChain},aformat=sample_rates=${AUDIO_RATE}:channel_layouts=stereo[aout]\n`
    );
  }

  const finalArgs = (measured?: LoudnormMeasured): string[] => {
    filterScripts[scriptPath] = buildScript(measured ?? input.loudnorm?.measured);
    return [
      ...COMMON,
      '-i', joinedPath,
      '-filter_complex_script', scriptPath,
      '-map', '[vout]',
      '-map', '[aout]',
      '-r', fpsArg,
      '-c:v', 'libx264',
      '-crf', set.finalCrf,
      '-preset', set.finalPreset,
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-ar', String(AUDIO_RATE),
      '-ac', '2',
      '-movflags', '+faststart',
      '-f', 'mp4',
      `${input.outputPath}.tmp.mp4`,
    ];
  };

  // Pre-populate the script when it is already computable.
  if (!wantLoudnorm || input.loudnorm) filterScripts[scriptPath] = buildScript(input.loudnorm?.measured);

  return { segments, concatListPath, concatList, joinArgs, measureArgs, finalArgs, filterScripts };
}
