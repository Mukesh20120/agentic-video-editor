import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AttributedRemoval, Word } from '@ave/core';
import { Transcript } from './Transcript';

afterEach(() => { cleanup(); window.getSelection()?.removeAllRanges(); });

const words: Word[] = Array.from({ length: 8 }, (_, i) => ({
  id: `w${i}`, text: `word${i}`, start: i, end: i + 0.9, confidence: 1,
}));
const removal: AttributedRemoval = {
  id: 'remove-fillers:w0', start: 1, end: 2, reason: 'filler "um"', operationId: 'op1', operationType: 'remove-fillers',
};

function setup(over: Partial<React.ComponentProps<typeof Transcript>> = {}) {
  const mocks = { onSeek: vi.fn(), onRestore: vi.fn(), onManualCut: vi.fn() };
  const props = { words, removals: [removal], currentTime: 0, ...mocks, ...over } as React.ComponentProps<typeof Transcript> & typeof mocks;
  const utils = render(<Transcript {...props} />);
  const word = (id: string) => utils.container.querySelector(`[data-word-id="${id}"]`) as HTMLElement;
  return { ...utils, props, word };
}

describe('Transcript', () => {
  it('strikes removed words with the reason as title and restores on click', () => {
    const { word, props } = setup();
    const w1 = word('w1');
    expect(w1.style.textDecoration).toContain('line-through');
    expect(w1.title).toBe('filler "um"');
    expect(word('w0').style.textDecoration).not.toContain('line-through');
    fireEvent.click(w1);
    expect(props.onRestore).toHaveBeenCalledWith('op1', 'remove-fillers:w0');
    expect(props.onSeek).not.toHaveBeenCalled();
  });

  it('seeks to the word start when an un-struck word is clicked', () => {
    const { word, props } = setup();
    fireEvent.click(word('w5'));
    expect(props.onSeek).toHaveBeenCalledWith(5);
  });

  it('does not seek when the click ends a drag selection', () => {
    const { word, props } = setup();
    const range = document.createRange();
    range.setStart(word('w3').firstChild!, 0);
    range.setEnd(word('w4').firstChild!, 3);
    window.getSelection()!.addRange(range);
    fireEvent.click(word('w4'));
    expect(props.onSeek).not.toHaveBeenCalled();
  });

  it('cuts the selected words on Delete and Backspace, in document order', () => {
    const { word, props } = setup();
    const sel = window.getSelection()!;
    // backwards selection: anchor at w4, focus at w3
    sel.setBaseAndExtent(word('w4').firstChild!, 4, word('w3').firstChild!, 1);
    fireEvent.keyDown(document.body, { key: 'Delete' });
    expect(props.onManualCut).toHaveBeenCalledWith('w3', 'w4');
    expect(sel.isCollapsed).toBe(true); // cleared so a repeat press cannot add a duplicate cut
    props.onManualCut.mockClear();
    sel.setBaseAndExtent(word('w3').firstChild!, 0, word('w4').firstChild!, 3);
    fireEvent.keyDown(document.body, { key: 'Backspace' });
    expect(props.onManualCut).toHaveBeenCalledWith('w3', 'w4');
  });

  it('ignores Delete without a selection or while typing in an input', () => {
    const { word, props } = setup();
    fireEvent.keyDown(document.body, { key: 'Delete' });
    expect(props.onManualCut).not.toHaveBeenCalled();
    const input = document.body.appendChild(document.createElement('input'));
    window.getSelection()!.setBaseAndExtent(word('w3').firstChild!, 0, word('w4').firstChild!, 3);
    fireEvent.keyDown(input, { key: 'Delete' });
    expect(props.onManualCut).not.toHaveBeenCalled();
    input.remove();
  });

  it('highlights only the current word', () => {
    const { word, rerender, props } = setup({ currentTime: 3.2 });
    expect(word('w3').classList.contains('current')).toBe(true);
    rerender(<Transcript {...props} currentTime={6.5} />);
    expect(word('w3').classList.contains('current')).toBe(false);
    expect(word('w6').classList.contains('current')).toBe(true);
    rerender(<Transcript {...props} currentTime={6.95} />);
    expect(word('w6').classList.contains('current')).toBe(false);
  });
});
