import { describe, expect, it } from 'vitest';
import {
  NothingToRenderError,
  buildRenderPlan,
  escapeFilterPath,
  parseLoudnormJson,
  type LoudnormMeasured,
  type RenderInput,
} from './plan';
import type { EditDecision } from '../compose';
import type { AudioEffect, ProbeInfo, TimeRange } from '../types';

const probe: ProbeInfo = { durationSec: 10, fps: 30, width: 1280, height: 720, hasAudio: true };
const loud: AudioEffect = { kind: 'loudnorm', targetLufs: -14, truePeak: -1.5, lra: 11 };
const measured: LoudnormMeasured = {
  input_i: '-23.54',
  input_tp: '-7.86',
  input_lra: '5.30',
  input_thresh: '-34.02',
  target_offset: '0.44',
};

function decision(kept: TimeRange[], audio: AudioEffect[] = []): EditDecision {
  return {
    keptSegments: kept,
    outputDurationSec: kept.reduce((s, r) => s + r.end - r.start, 0),
    removals: [],
    audio,
  };
}

function input(over: Partial<RenderInput> = {}): RenderInput {
  return {
    mode: 'export',
    inputPath: '/data/p1/source.mp4',
    workDir: '/data/p1/work',
    outputPath: '/data/p1/exports/e1.mp4',
    decision: decision([
      { start: 0, end: 2.01 },
      { start: 3.5, end: 5 },
    ]),
    probe,
    ...over,
  };
}

/** Value following `flag` in args (first occurrence). */
function argAfter(args: string[], flag: string): string {
  const i = args.indexOf(flag);
  if (i < 0 || i + 1 >= args.length) throw new Error(`flag ${flag} not found in ${args.join(' ')}`);
  return args[i + 1]!;
}

function expectProgressFlags(args: string[]) {
  expect(argAfter(args, '-progress')).toBe('pipe:1');
  expect(args).toContain('-nostats');
  expect(args).toContain('-y');
}

describe('buildRenderPlan: segments', () => {
  it('2 kept segments at 30 fps -> 2 frame-snapped segment encodes', () => {
    const plan = buildRenderPlan(input());
    expect(plan.segments).toHaveLength(2);
    const [a, b] = plan.segments;
    expect(Number(argAfter(a!.args, '-ss'))).toBe(0);
    expect(Number(argAfter(b!.args, '-ss'))).toBeCloseTo(3.5, 6);
    // 2.01 s * 30 = 60.3 -> 60 frames -> 2 s; 1.5 s -> 45 frames
    expect(a!.durationSec).toBeCloseTo(2, 9);
    expect(b!.durationSec).toBeCloseTo(1.5, 9);
    for (const s of plan.segments) {
      const t = Number(argAfter(s.args, '-t'));
      expect(Math.abs(t * 30 - Math.round(t * 30))).toBeLessThan(1e-4);
      expect(argAfter(s.args, '-r')).toBe('30');
      expectProgressFlags(s.args);
    }
    expect(argAfter(a!.args, '-frames:v')).toBe('60');
    expect(argAfter(b!.args, '-frames:v')).toBe('45');
    expect(a!.outFile).toBe('/data/p1/work/seg_00001.mkv');
    expect(b!.outFile).toBe('/data/p1/work/seg_00002.mkv');
  });

  it('places -ss before -i and -t after it', () => {
    const { args } = buildRenderPlan(input()).segments[1]!;
    const iIdx = args.indexOf('-i');
    expect(args.indexOf('-ss')).toBeLessThan(iIdx);
    expect(args.indexOf('-t')).toBeGreaterThan(iIdx);
    expect(args[iIdx + 1]).toBe('/data/p1/source.mp4');
    expect(args[args.length - 1]).toBe('/data/p1/work/seg_00002.mkv');
  });

  it('full export segment arg list', () => {
    expect(buildRenderPlan(input()).segments[1]!.args).toMatchInlineSnapshot(`
      [
        "-hide_banner",
        "-nostdin",
        "-y",
        "-nostats",
        "-progress",
        "pipe:1",
        "-ss",
        "3.500000",
        "-i",
        "/data/p1/source.mp4",
        "-t",
        "1.500000",
        "-map",
        "0:v:0",
        "-map",
        "0:a:0",
        "-vf",
        "setpts=PTS-STARTPTS",
        "-af",
        "aresample=48000:first_pts=0,afade=t=in:st=0:d=0.012,afade=t=out:st=1.488000:d=0.012,apad,atrim=end_sample=72000",
        "-frames:v",
        "45",
        "-r",
        "30",
        "-c:v",
        "libx264",
        "-crf",
        "14",
        "-preset",
        "veryfast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "pcm_s16le",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-f",
        "matroska",
        "/data/p1/work/seg_00002.mkv",
      ]
    `);
  });

  it('preview segments use crf 26 ultrafast, export crf 14 veryfast', () => {
    const p = buildRenderPlan(input({ mode: 'preview' })).segments[0]!.args;
    expect(argAfter(p, '-crf')).toBe('26');
    expect(argAfter(p, '-preset')).toBe('ultrafast');
    const e = buildRenderPlan(input()).segments[0]!.args;
    expect(argAfter(e, '-crf')).toBe('14');
    expect(argAfter(e, '-preset')).toBe('veryfast');
  });

  it('audio is PCM stereo 48k trimmed to the exact frame-snapped duration', () => {
    const { args } = buildRenderPlan(input()).segments[0]!;
    expect(argAfter(args, '-c:a')).toBe('pcm_s16le');
    expect(argAfter(args, '-ac')).toBe('2');
    const af = argAfter(args, '-af');
    expect(af).toContain('afade=t=in');
    expect(af).toContain('afade=t=out:st=1.988000:d=0.012');
    expect(af).toMatch(/apad,atrim=end_sample=96000$/);
  });

  it('skips fades on segments shorter than 0.03 s', () => {
    // 1 frame at 60 fps = 0.0167 s
    const plan = buildRenderPlan(input({ probe: { ...probe, fps: 60 }, decision: decision([{ start: 1, end: 1.02 }]) }));
    const af = argAfter(plan.segments[0]!.args, '-af');
    expect(af).not.toContain('afade');
    expect(af).toContain('atrim=end_sample=800');
    // 2 frames at 60 fps = 0.0333 s: fades apply
    const two = buildRenderPlan(input({ probe: { ...probe, fps: 60 }, decision: decision([{ start: 1, end: 1.033 }]) }));
    expect(argAfter(two.segments[0]!.args, '-af')).toContain('afade=t=out');
  });

  it('drops segments that snap to zero frames', () => {
    const plan = buildRenderPlan(input({ decision: decision([{ start: 1, end: 1.01 }, { start: 2, end: 3 }]) }));
    expect(plan.segments).toHaveLength(1);
    expect(plan.segments[0]!.outFile).toBe('/data/p1/work/seg_00001.mkv');
  });

  it('snaps segment starts onto the frame grid and never seeks past the frame', () => {
    // 2/30 = 0.0666...; -ss must not round up past the frame's pts
    const plan = buildRenderPlan(input({ decision: decision([{ start: 0.067, end: 1 }]) }));
    const ss = Number(argAfter(plan.segments[0]!.args, '-ss'));
    expect(ss).toBeLessThanOrEqual(2 / 30);
    expect(2 / 30 - ss).toBeLessThan(1e-6);
  });

  it('snaps start and end to frames independently (each edge within half a frame)', () => {
    // start 0.49 frames -> frame 0, end 1.51 frames -> frame 2: 2 frames.
    // (rounding the length instead would give round(1.02) = 1 frame, end drifting 0.51 frame)
    const kept = { start: 0.49 / 30, end: 1.51 / 30 };
    const plan = buildRenderPlan(input({ decision: decision([kept]) }));
    const seg = plan.segments[0]!;
    expect(argAfter(seg.args, '-frames:v')).toBe('2');
    const start = Number(argAfter(seg.args, '-ss'));
    expect(Math.abs(start - kept.start)).toBeLessThanOrEqual(0.5 / 30);
    expect(Math.abs(start + seg.durationSec - kept.end)).toBeLessThanOrEqual(0.5 / 30);
  });

  it('clamps the last segment end to the input duration', () => {
    const past = buildRenderPlan(input({ decision: decision([{ start: 9, end: 10.3 }]) }));
    expect(argAfter(past.segments[0]!.args, '-frames:v')).toBe('30');
    expect(past.segments[0]!.durationSec).toBeCloseTo(1, 9);
    // duration 9.99 s at 30 fps: frames 0..299 start before the end, but rounding
    // 9.99 * 30 = 299.7 up would request a frame past the last whole one
    const p2 = buildRenderPlan(
      input({ probe: { ...probe, durationSec: 9.99 }, decision: decision([{ start: 9, end: 9.99 }]) }),
    );
    expect(argAfter(p2.segments[0]!.args, '-frames:v')).toBe('29');
  });

  it('throws NothingToRenderError when nothing is kept', () => {
    expect(() => buildRenderPlan(input({ decision: decision([]) }))).toThrow(NothingToRenderError);
    expect(() => buildRenderPlan(input({ decision: decision([{ start: 1, end: 1.001 }]) }))).toThrow(
      NothingToRenderError,
    );
  });

  it('throws a clear error when the input has no audio', () => {
    expect(() => buildRenderPlan(input({ probe: { ...probe, hasAudio: false } }))).toThrow(/audio/i);
  });
});

describe('buildRenderPlan: join', () => {
  it('writes an ffconcat list with one file line per segment and concat-copies it', () => {
    const plan = buildRenderPlan(input());
    expect(plan.concatListPath).toBe('/data/p1/work/list.ffconcat');
    expect(plan.concatList.split('\n').filter((l) => l.startsWith('file '))).toEqual([
      "file '/data/p1/work/seg_00001.mkv'",
      "file '/data/p1/work/seg_00002.mkv'",
    ]);
    expect(plan.concatList).toContain('duration 2.000000');
    expect(plan.concatList.startsWith('ffconcat version 1.0\n')).toBe(true);
    const j = plan.joinArgs;
    expect(argAfter(j, '-f')).toBe('concat');
    expect(argAfter(j, '-safe')).toBe('0');
    expect(argAfter(j, '-i')).toBe('/data/p1/work/list.ffconcat');
    expect(argAfter(j, '-c')).toBe('copy');
    expect(j[j.length - 1]).toBe('/data/p1/work/joined.mkv');
    expectProgressFlags(j);
  });

  it('handles a trailing slash on workDir', () => {
    const plan = buildRenderPlan(input({ workDir: '/data/p1/work/' }));
    expect(plan.segments[0]!.outFile).toBe('/data/p1/work/seg_00001.mkv');
  });
});

describe('buildRenderPlan: final pass', () => {
  it('without captions or loudnorm: script has no ass/loudnorm and maps vout/aout', () => {
    const plan = buildRenderPlan(input());
    expect(plan.measureArgs).toBeUndefined();
    const { args, script, loudnormApplied } = plan.final();
    expect(loudnormApplied).toBe(false);
    expect(script.path).toBe('/data/p1/work/final.filter');
    expect(script.content).not.toContain('ass=');
    expect(script.content).not.toContain('loudnorm');
    expect(script.content).toContain('[0:v]null[vout]');
    expect(script.content).toContain('[aout]');
    expect(argAfter(args, '-i')).toBe('/data/p1/work/joined.mkv');
    expect(argAfter(args, '-filter_complex_script')).toBe(script.path);
    expect(args.filter((a, i) => args[i - 1] === '-map')).toEqual(['[vout]', '[aout]']);
    expect(args).not.toContain('-vf');
    expect(args).not.toContain('-filter_complex');
    expectProgressFlags(args);
  });

  it('export: crf 18 medium, AAC 192k 48k, yuv420p, faststart, .tmp.mp4 output', () => {
    const { args } = buildRenderPlan(input()).final();
    expect(argAfter(args, '-crf')).toBe('18');
    expect(argAfter(args, '-preset')).toBe('medium');
    expect(argAfter(args, '-c:v')).toBe('libx264');
    expect(argAfter(args, '-pix_fmt')).toBe('yuv420p');
    expect(argAfter(args, '-c:a')).toBe('aac');
    expect(argAfter(args, '-b:a')).toBe('192k');
    expect(argAfter(args, '-ar')).toBe('48000');
    expect(argAfter(args, '-movflags')).toBe('+faststart');
    expect(args[args.length - 1]).toBe('/data/p1/exports/e1.mp4.tmp.mp4');
  });

  it('preview: crf 28 veryfast', () => {
    const { args } = buildRenderPlan(input({ mode: 'preview' })).final();
    expect(argAfter(args, '-crf')).toBe('28');
    expect(argAfter(args, '-preset')).toBe('veryfast');
  });

  it('with captions and loudnorm: script has ass= and loudnorm= with measured values', () => {
    const plan = buildRenderPlan(
      input({ decision: decision([{ start: 0, end: 2 }], [loud]), assPath: '/data/p1/work/captions.ass' }),
    );
    expect(plan.measureArgs).toBeDefined();
    const { script, loudnormApplied } = plan.final(measured);
    expect(loudnormApplied).toBe(true);
    expect(script.content).toContain('[0:v]ass=filename=/data/p1/work/captions.ass[vout]');
    expect(script.content).toContain(
      'loudnorm=I=-14:TP=-1.5:LRA=11:measured_I=-23.54:measured_TP=-7.86:measured_LRA=5.30:measured_thresh=-34.02:offset=0.44:linear=true',
    );
    // loudnorm resamples to 192 kHz internally; the chain must come back to 48 kHz
    expect(script.content).toMatch(/loudnorm=[^,]*,aresample=48000/);
  });

  it('final() is pure: each call carries its own measured values', () => {
    const plan = buildRenderPlan(input({ decision: decision([{ start: 0, end: 2 }], [loud]) }));
    const measuredB: LoudnormMeasured = { ...measured, input_i: '-30.10', target_offset: '-0.20' };
    const a1 = plan.final(measured);
    const b = plan.final(measuredB);
    const a2 = plan.final(measured);
    expect(a1.script.content).toContain('measured_I=-23.54:');
    expect(a1.script.content).toContain('offset=0.44:');
    expect(b.script.content).toContain('measured_I=-30.10:');
    expect(b.script.content).toContain('offset=-0.20:');
    expect(b.script.content).not.toContain('-23.54');
    expect(a2).toEqual(a1);
    expect(a1.script.content).not.toContain('-30.10');
    expect(plan).not.toHaveProperty('filterScripts');
  });

  it('appends fontsdir to the ass filter when set', () => {
    const plan = buildRenderPlan(input({ assPath: '/w/c.ass', fontsDir: '/opt/fonts dir' }));
    expect(plan.final().script.content).toContain('ass=filename=/w/c.ass:fontsdir=/opt/fonts dir[vout]');
  });

  it("escapes a fontsdir containing ':' and \"'\" (literal expectation)", () => {
    const plan = buildRenderPlan(input({ assPath: '/w/c.ass', fontsDir: "/opt/it's:fonts" }));
    // level 1: ' -> \'  : -> \:   then level 2: \ -> \\  ' -> \'
    expect(plan.final().script.content).toContain(
      "[0:v]ass=filename=/w/c.ass:fontsdir=/opt/it\\\\\\'s\\\\:fonts[vout]",
    );
  });

  it('escapes an assPath containing spaces and colons', () => {
    const plan = buildRenderPlan(input({ assPath: '/data/my proj/C:caps.ass' }));
    const { content } = plan.final().script;
    expect(content).toContain(`ass=filename=${escapeFilterPath('/data/my proj/C:caps.ass')}[vout]`);
    expect(content).toContain('C\\\\:caps.ass');
  });

  it('uses measured values from the input when final() gets none', () => {
    const plan = buildRenderPlan(input({ loudnorm: { measured, effect: loud } }));
    expect(plan.final().script.content).toContain('measured_I=-23.54');
  });

  it('export with loudnorm but no measured values: final() throws instead of skipping loudness', () => {
    const plan = buildRenderPlan(input({ decision: decision([{ start: 0, end: 2 }], [loud]) }));
    expect(() => plan.final()).toThrow(/measure/i);
  });

  it.each([
    ['non-finite input_i (silent audio)', { input_i: '-inf', input_tp: '-inf' }],
    ['input_i below -99', { input_i: '-120.00' }],
    ['input_i above 0', { input_i: '1.00' }],
    ['input_thresh below -99', { input_thresh: '-100.00' }],
    ['input_thresh above 0', { input_thresh: '0.50' }],
    ['target_offset outside [-99, 99]', { target_offset: '120.00' }],
    ['unparsable value', { input_lra: 'nan' }],
  ])('skips loudnorm and reports it when measured values are unusable: %s', (_label, over) => {
    const plan = buildRenderPlan(input({ decision: decision([{ start: 0, end: 2 }], [loud]) }));
    const r = plan.final({ ...measured, ...over });
    expect(r.loudnormApplied).toBe(false);
    expect(r.script.content).not.toContain('loudnorm');
    expect(r.script.content).toContain('[0:a]anull,aformat=');
  });

  it('accepts boundary values (input_i -99 and 0, offset 99)', () => {
    const plan = buildRenderPlan(input({ decision: decision([{ start: 0, end: 2 }], [loud]) }));
    expect(plan.final({ ...measured, input_i: '-99.00', target_offset: '99.00' }).loudnormApplied).toBe(true);
    expect(plan.final({ ...measured, input_i: '0.00', input_thresh: '0.00' }).loudnormApplied).toBe(true);
  });

  it('preview with a loudnorm effect has no measure pass and no loudnorm', () => {
    const plan = buildRenderPlan(input({ mode: 'preview', decision: decision([{ start: 0, end: 2 }], [loud]) }));
    expect(plan.measureArgs).toBeUndefined();
    const r = plan.final();
    expect(r.loudnormApplied).toBe(false);
    expect(r.script.content).not.toContain('loudnorm');
  });

  it('measure pass runs loudnorm pass 1 on joined.mkv with json output', () => {
    const plan = buildRenderPlan(input({ decision: decision([{ start: 0, end: 2 }], [loud]) }));
    const m = plan.measureArgs!;
    expect(argAfter(m, '-i')).toBe('/data/p1/work/joined.mkv');
    expect(argAfter(m, '-af')).toBe('loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json');
    expect(argAfter(m, '-f')).toBe('null');
    expect(m[m.length - 1]).toBe('-');
    expectProgressFlags(m);
  });
});

describe('escapeFilterPath', () => {
  it('escapes space-safe, colon and single quote for filtergraph + option levels', () => {
    // level 1 (option): ' -> \'  : -> \:   level 2 (graph): \ -> \\  ' -> \'
    expect(escapeFilterPath("/tmp/a b/it's:x.ass")).toBe("/tmp/a b/it\\\\\\'s\\\\:x.ass");
  });
  it('escapes backslashes and graph separators', () => {
    expect(escapeFilterPath('a\\b')).toBe('a\\\\\\\\b');
    expect(escapeFilterPath('a[1],b;c')).toBe('a\\[1\\]\\,b\\;c');
  });
});

describe('parseLoudnormJson', () => {
  const stderr = `[Parsed_loudnorm_0 @ 0x55d6c8e0a0c0]
{
	"input_i" : "-23.54",
	"input_tp" : "-7.86",
	"input_lra" : "5.30",
	"input_thresh" : "-34.02",
	"output_i" : "-14.30",
	"output_tp" : "-1.50",
	"output_lra" : "4.10",
	"output_thresh" : "-24.71",
	"normalization_type" : "dynamic",
	"target_offset" : "0.44"
}
`;
  it('extracts the last JSON block from ffmpeg stderr', () => {
    const noisy = `ffmpeg version 4.4.2 {not json}\nInput #0, matroska,webm, from 'joined.mkv':\n${stderr}`;
    expect(parseLoudnormJson(noisy)).toEqual(measured);
  });
  it('throws when no loudnorm JSON is present', () => {
    expect(() => parseLoudnormJson('no json here')).toThrow(/loudnorm/i);
    expect(() => parseLoudnormJson('{"input_i": "-1"}')).toThrow(/loudnorm/i);
  });
});
