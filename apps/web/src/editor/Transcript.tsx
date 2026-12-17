import { memo, useEffect, useMemo, useRef } from 'react';
import type { AttributedRemoval, Sentence, Word } from '@ave/core';
import { FALLBACK_COLOR, OPERATION_COLORS } from './TimelineBar';

export interface TranscriptProps {
  words: Word[];
  removals: AttributedRemoval[];
  /** Optional: used to split the transcript into sentence blocks. */
  sentences?: Sentence[];
  currentTime: number;
  onSeek: (t: number) => void;
  onRestore: (operationId: string, removalId: string) => void;
  onManualCut: (fromWordId: string, toWordId: string) => void;
}

/** Upper bound on a block so a run-on "sentence" cannot become one huge render unit. */
const MAX_BLOCK_WORDS = 60;

/** For each word, the removal covering its midpoint (or null). One sorted sweep, not words x removals. */
export function matchRemovals(words: Word[], removals: AttributedRemoval[]): (AttributedRemoval | null)[] {
  const sorted = [...removals].sort((a, b) => a.start - b.start);
  const active: AttributedRemoval[] = [];
  const out: (AttributedRemoval | null)[] = [];
  let next = 0;
  for (const w of words) {
    const mid = (w.start + w.end) / 2;
    while (next < sorted.length && sorted[next]!.start <= mid) active.push(sorted[next++]!);
    // words are time-ordered, so a removal that ended before this midpoint is done for good
    for (let i = active.length - 1; i >= 0; i--) if (active[i]!.end <= mid) active.splice(i, 1);
    out.push(active[0] ?? null);
  }
  return out;
}

/** Start indexes of each block. */
function blockStarts(words: Word[], sentences?: Sentence[]): number[] {
  const sentenceStart = new Set((sentences ?? []).map((s) => s.wordIds[0]));
  const starts: number[] = [];
  let last = -Infinity;
  words.forEach((w, i) => {
    if (i === 0 || sentenceStart.has(w.id) || i - last >= MAX_BLOCK_WORDS) { starts.push(i); last = i; }
  });
  return starts;
}

interface BlockProps { words: Word[]; matches: (AttributedRemoval | null)[] }

const Block = memo(function Block({ words, matches }: BlockProps) {
  return (
    <p className="transcript-block">
      {words.map((w, i) => {
        const r = matches[i];
        const color = r ? OPERATION_COLORS[r.operationType] ?? FALLBACK_COLOR : undefined;
        return (
          <span key={w.id}>
            <span
              data-word-id={w.id}
              className={r ? 'word removed' : 'word'}
              title={r?.reason}
              data-operation-id={r?.operationId}
              data-removal-id={r?.id}
              style={r ? { textDecoration: 'line-through', color } : undefined}
            >{w.text}</span>{' '}
          </span>
        );
      })}
    </p>
  );
});

/** Index of the word playing at t (start <= t < end), or -1. */
function wordAt(words: Word[], t: number): number {
  let lo = 0;
  let hi = words.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (words[mid]!.start <= t) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found >= 0 && t < words[found]!.end ? found : -1;
}

const isTypingTarget = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));

export const Transcript = memo(function Transcript(props: TranscriptProps) {
  const { words, removals, sentences, currentTime } = props;
  const rootRef = useRef<HTMLDivElement>(null);
  const cb = useRef(props);
  cb.current = props;

  const matches = useMemo(() => matchRemovals(words, removals), [words, removals]);
  const blocks = useMemo(() => {
    const starts = blockStarts(words, sentences);
    return starts.map((s, i) => {
      const end = starts[i + 1] ?? words.length;
      return { key: words[s]!.id, words: words.slice(s, end), matches: matches.slice(s, end) };
    });
  }, [words, sentences, matches]);

  // Current-word highlight: toggle a class on one element instead of re-rendering thousands of words.
  const highlighted = useRef<Element | null>(null);
  useEffect(() => {
    const i = wordAt(words, currentTime);
    const id = i >= 0 ? words[i]!.id : null;
    if (highlighted.current?.getAttribute('data-word-id') === id && highlighted.current.isConnected) return;
    highlighted.current?.classList.remove('current');
    highlighted.current = id ? rootRef.current?.querySelector(`[data-word-id="${id}"]`) ?? null : null;
    highlighted.current?.classList.add('current');
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== 'Delete' && e.key !== 'Backspace') || isTypingTarget(e.target)) return;
      const root = rootRef.current;
      const sel = window.getSelection();
      if (!root || !sel || sel.rangeCount === 0 || sel.isCollapsed) return;
      const range = sel.getRangeAt(0);
      if (!root.contains(range.commonAncestorContainer)) return;
      const hit = [...root.querySelectorAll<HTMLElement>('[data-word-id]')].filter((el) => {
        if (!range.intersectsNode(el)) return false;
        const text = el.firstChild;
        // a boundary sitting at the very edge of a word does not select it
        if (range.endContainer === text && range.endOffset === 0) return false;
        if (range.startContainer === text && range.startOffset >= (text?.textContent?.length ?? 0)) return false;
        return true;
      });
      if (hit.length === 0) return;
      e.preventDefault();
      cb.current.onManualCut(hit[0]!.dataset.wordId!, hit[hit.length - 1]!.dataset.wordId!);
      sel.removeAllRanges();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const onClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-word-id]');
    if (!el) return;
    // a click that finishes a drag-selection is not a seek/restore
    if (window.getSelection()?.isCollapsed === false) return;
    const { operationId, removalId } = el.dataset;
    if (operationId && removalId) { props.onRestore(operationId, removalId); return; }
    const word = words.find((w) => w.id === el.dataset.wordId);
    if (word) props.onSeek(word.start);
  };

  return (
    <div className="transcript" ref={rootRef} onClick={onClick}>
      {blocks.map((b) => <Block key={b.key} words={b.words} matches={b.matches} />)}
    </div>
  );
});
