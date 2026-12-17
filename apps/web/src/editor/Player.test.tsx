import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as core from '@ave/core';
import type { CaptionTrack } from '@ave/core';
import { Player } from './Player';

vi.mock('@ave/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ave/core')>();
  return { ...actual, groupLines: vi.fn(actual.groupLines) };
});

afterEach(() => { cleanup(); vi.mocked(core.groupLines).mockClear(); });

const captions: CaptionTrack = {
  style: { preset: 'bold-highlight', position: 'bottom', maxWordsPerLine: 2 },
  words: Array.from({ length: 6 }, (_, i) => ({ wordId: `w${i}`, text: `t${i}`, start: i, end: i + 0.9 })),
};

describe('Player', () => {
  it('groups caption lines once, not on every frame', () => {
    const { container, getByText } = render(
      <Player src="/x.mp4" kept={[{ start: 0, end: 100 }]} captions={captions} onTime={() => {}} />,
    );
    const video = container.querySelector('video')!;
    let t = 0;
    Object.defineProperty(video, 'currentTime', { get: () => t, set: (v: number) => { t = v; }, configurable: true });
    for (const at of [0.5, 1.5, 2.5, 3.5, 4.5]) {
      t = at;
      act(() => { video.dispatchEvent(new Event('timeupdate')); });
    }
    expect(getByText('t4').className).toBe('active');
    expect(vi.mocked(core.groupLines)).toHaveBeenCalledTimes(1);
  });
});
