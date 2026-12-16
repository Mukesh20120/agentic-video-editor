import { expect, it } from 'vitest';
import { formatDuration } from './format';

it('formats m:ss and h:mm:ss', () => {
  expect(formatDuration(0)).toBe('0:00');
  expect(formatDuration(545)).toBe('9:05');
  expect(formatDuration(760)).toBe('12:40');
  expect(formatDuration(3725)).toBe('1:02:05');
});
