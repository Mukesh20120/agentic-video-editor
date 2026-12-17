import type { Sentence, Word } from '../types';

export const RETAKES_SYSTEM = [
  'You edit spoken-word video transcripts.',
  'The speaker sometimes repeats a sentence (a retake) until it comes out right.',
  'Find groups of sentences that say essentially the same thing, and choose the single best take to keep (usually the last complete, fluent one).',
  'Only group sentences that are genuine repeats; never group sentences that add new information.',
  'Refer to sentences only by their ids. Return JSON only.',
].join(' ');

export function retakesPrompt(sentences: Sentence[]): string {
  return `Sentences, one per line as "id: text":\n${sentences.map((s) => `${s.id}: ${s.text}`).join('\n')}\n\nReturn groups of repeated sentences. For each group give sentenceIds (all sentences in the group, including the kept one), keepId (the one to keep) and a short reason.\nUse only ids from the list above. Never cut content needed to understand the message; when unsure, keep it. Return an empty list if nothing qualifies.`;
}

export const UNNECESSARY_SYSTEM = [
  'You edit spoken-word video transcripts.',
  'Find words and phrases that add nothing for a viewer: false starts, tangents, rambling, repeated explanations and other filler content.',
  'Refer to words only by their ids and return inclusive ranges. Return JSON only.',
].join(' ');

const AGGRESSIVENESS: Record<string, string> = {
  light: 'Be conservative: cut only clearly unnecessary material.',
  medium: 'Be moderate: cut clearly unnecessary material and mild digressions.',
  strong: 'Be aggressive: tighten the content hard, keeping only what carries the message.',
};

export function unnecessaryPrompt(words: Word[], aggressiveness: string, guidance: string): string {
  const lines = words.map((w) => `${w.id} ${w.text.trim()}`).join('\n');
  const extra = guidance.trim() ? `\nAdditional guidance from the user: ${guidance.trim()}\n` : '';
  return `Aggressiveness: ${aggressiveness}. ${AGGRESSIVENESS[aggressiveness] ?? ''}${extra}\nWords, one per line as "id text":\n${lines}\n\nReturn cuts as inclusive ranges: fromWordId, toWordId and a short reason.\nUse only ids from the list above. Never cut content needed to understand the message; when unsure, keep it. Return an empty list if nothing qualifies.`;
}
