export type Seconds = number;
export interface TimeRange { start: Seconds; end: Seconds }
export type Language = 'en' | 'hinglish';
export type FootageType = 'camera' | 'screen' | 'screen-webcam';
/** ids "w0".."wN" in order */
export interface Word { id: string; text: string; start: Seconds; end: Seconds; confidence: number }
/** ids "s0".. */
export interface Sentence { id: string; wordIds: string[]; start: Seconds; end: Seconds; text: string }
export interface Transcript { language: Language; words: Word[]; sentences: Sentence[] }
export interface ProbeInfo { durationSec: number; fps: number; width: number; height: number; hasAudio: boolean }
export interface AnalysisMap { probe: ProbeInfo; audio: { wavPath: string }; transcript: Transcript; silences: TimeRange[] }
export type AnalysisKey = keyof AnalysisMap;
export interface Removal extends TimeRange { id: string; reason: string; label?: string; prePadded?: boolean }
export interface CaptionStyle { preset: 'clean' | 'bold-highlight'; position: 'bottom' | 'center'; maxWordsPerLine: number }
export interface CaptionWord { wordId: string; text: string; start: Seconds; end: Seconds }
export interface CaptionTrack { style: CaptionStyle; words: CaptionWord[] }
export type AudioEffect = { kind: 'loudnorm'; targetLufs: number; truePeak: number; lra: number };
export interface EditDelta { removals?: Removal[]; captions?: CaptionTrack; audio?: AudioEffect[] }
export type OperationStatus = 'pending' | 'running' | 'done' | 'failed';
export interface OperationInstance {
  id: string; type: string; params: unknown; enabled: boolean; order: number;
  result?: EditDelta; resultKey?: string;
  overrides: { restoredRemovalIds: string[] };
  status: OperationStatus; error?: string;
}
export interface ExportRecord { id: string; createdAt: string; videoFile: string; srtFile?: string; durationSec: number }
export interface Project {
  id: string; name: string; footageType: FootageType; language: Language;
  durationSec: number; operations: OperationInstance[]; exports: ExportRecord[];
  createdAt: string; updatedAt: string;
}
export interface PacingConfig { edgePadding: number; minKeptSegment: number; minCutGap: number }
export const DEFAULT_PACING: PacingConfig = { edgePadding: 0.08, minKeptSegment: 0.3, minCutGap: 0.15 };
