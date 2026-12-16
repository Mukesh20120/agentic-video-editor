import { sourceToOutput } from '../compose';
import type { CaptionStyle, CaptionTrack, CaptionWord, Seconds, TimeRange } from '../types';

export interface CaptionLine { start: Seconds; end: Seconds; words: CaptionWord[] }

const LINE_GAP_SEC = 0.6;

/** Map caption words onto the output timeline, dropping words cut out of the edit. */
export function toOutputCaptions(track: CaptionTrack, kept: TimeRange[]): CaptionWord[] {
  const out: CaptionWord[] = [];
  for (const word of track.words) {
    const start = sourceToOutput(word.start, kept);
    const end = sourceToOutput(word.end, kept);
    if (start === null || end === null) continue;
    out.push({ ...word, start, end: Math.max(start, end) });
  }
  return out;
}

export function groupLines(words: CaptionWord[], maxWordsPerLine: number): CaptionLine[] {
  const max = Math.max(1, Math.floor(maxWordsPerLine));
  const lines: CaptionLine[] = [];
  let cur: CaptionWord[] = [];
  const flush = () => {
    const first = cur[0];
    const last = cur[cur.length - 1];
    if (first && last) lines.push({ start: first.start, end: last.end, words: cur });
    cur = [];
  };
  for (const word of words) {
    const prev = cur[cur.length - 1];
    if (prev && (cur.length >= max || word.start - prev.end > LINE_GAP_SEC)) flush();
    cur.push(word);
  }
  flush();
  return lines;
}

const pad = (n: number, len = 2) => String(n).padStart(len, '0');

function srtTime(t: Seconds): string {
  const total = Math.round(Math.max(0, t) * 1000);
  const ms = total % 1000;
  const s = Math.floor(total / 1000) % 60;
  const m = Math.floor(total / 60000) % 60;
  const h = Math.floor(total / 3600000);
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
}

export function toSrt(lines: CaptionLine[]): string {
  return lines
    .map((l, i) => `${i + 1}\n${srtTime(l.start)} --> ${srtTime(l.end)}\n${l.words.map((w) => w.text).join(' ')}\n`)
    .join('\n');
}

function assTime(t: Seconds): string {
  const total = Math.round(Math.max(0, t) * 100);
  const cs = total % 100;
  const s = Math.floor(total / 100) % 60;
  const m = Math.floor(total / 6000) % 60;
  const h = Math.floor(total / 360000);
  return `${h}:${pad(m)}:${pad(s)}.${pad(cs)}`;
}

function assEscape(text: string): string {
  return text.replace(/\r?\n|\r/g, ' ').replace(/[\\{}]/g, (c) => `\\${c}`);
}

export function toAss(
  lines: CaptionLine[],
  style: CaptionStyle,
  video: { width: number; height: number },
  fontName: string,
): string {
  const fontSize = Math.round(0.055 * video.height);
  const marginV = Math.round(0.08 * video.height);
  const bold = style.preset === 'bold-highlight' ? -1 : 0;
  const alignment = style.position === 'center' ? 5 : 2;
  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${video.width}`,
    `PlayResY: ${video.height}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${fontName},${fontSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,${bold},0,0,0,100,100,0,0,1,3,0,${alignment},40,40,${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];
  const event = (start: Seconds, end: Seconds, text: string) =>
    `Dialogue: 0,${assTime(start)},${assTime(end)},Default,,0,0,0,,${text}`;
  const events: string[] = [];
  for (const line of lines) {
    const texts = line.words.map((w) => assEscape(w.text));
    if (style.preset === 'clean') {
      events.push(event(line.start, line.end, texts.join(' ')));
      continue;
    }
    line.words.forEach((word, i) => {
      const end = line.words[i + 1]?.start ?? line.end;
      const text = texts
        .map((t, j) => (j === i ? `{\\c&H00FFFF&}${t}{\\c&HFFFFFF&}` : t))
        .join(' ');
      events.push(event(word.start, end, text));
    });
  }
  return [...header, ...events, ''].join('\n');
}
