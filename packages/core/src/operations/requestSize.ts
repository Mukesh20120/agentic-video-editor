import type { Word } from '../types';

/** Spec §5.4: the whole transcript goes to Claude in one request; fail clearly above ~2 hours. */
export const MAX_SINGLE_REQUEST_SEC = 7200;
export const MAX_SINGLE_REQUEST_WORDS = 25_000;

/** Throws a readable error, before any Claude call, when the transcript is too long for one request. */
export function assertTranscriptFitsOneRequest(words: Word[]): void {
  const lastEnd = words[words.length - 1]?.end ?? 0;
  if (lastEnd > MAX_SINGLE_REQUEST_SEC || words.length > MAX_SINGLE_REQUEST_WORDS) {
    throw new Error('This recording is too long for one Claude request (limit about 2 hours). Split it and try again.');
  }
}
