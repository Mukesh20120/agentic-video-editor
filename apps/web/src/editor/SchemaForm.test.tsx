import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SchemaForm } from './SchemaForm';

afterEach(cleanup);

// What zod 4's toJSONSchema emits for z.object({ strength: z.enum([...]) }).
const silenceSchema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  properties: { strength: { type: 'string', enum: ['light', 'medium', 'aggressive'] } },
  required: ['strength'],
  additionalProperties: false,
};

describe('SchemaForm', () => {
  it('renders an enum as a select and reports the whole new value', () => {
    const onChange = vi.fn();
    const { container } = render(<SchemaForm schema={silenceSchema} value={{ strength: 'medium' }} onChange={onChange} />);
    const select = container.querySelector('select')!;
    expect(select.querySelectorAll('option')).toHaveLength(3);
    expect(select.value).toBe('medium');
    fireEvent.change(select, { target: { value: 'aggressive' } });
    expect(onChange).toHaveBeenCalledWith({ strength: 'aggressive' });
  });

  it('renders boolean, number, string, guidance textarea and string-array chips', () => {
    const onChange = vi.fn();
    const schema = {
      type: 'object',
      properties: {
        on: { type: 'boolean' },
        gap: { type: 'number', minimum: 0, maximum: 5 },
        name: { type: 'string' },
        guidance: { type: 'string' },
        words: { type: 'array', items: { type: 'string' } },
      },
    };
    const { container, getByText } = render(
      <SchemaForm schema={schema} value={{ on: false, gap: 1, name: 'a', guidance: '', words: ['um', 'uh'] }} onChange={onChange} />,
    );
    fireEvent.click(container.querySelector('input[type=checkbox]')!);
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ on: true }));
    const num = container.querySelector('input[type=number]') as HTMLInputElement;
    expect(num.min).toBe('0');
    expect(num.max).toBe('5');
    fireEvent.change(num, { target: { value: '2.5' } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ gap: 2.5 }));
    expect(container.querySelector('textarea')).not.toBeNull();
    // chips: remove one, add one
    fireEvent.click(getByText('um').parentElement!.querySelector('button')!);
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ words: ['uh'] }));
    const chipInput = container.querySelector('input.chip-input') as HTMLInputElement;
    fireEvent.change(chipInput, { target: { value: 'like' } });
    fireEvent.keyDown(chipInput, { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ words: ['um', 'uh', 'like'] }));
  });

  it('falls back to a JSON textarea for unknown shapes and nests objects in fieldsets', () => {
    const onChange = vi.fn();
    const schema = {
      type: 'object',
      properties: {
        spans: { type: 'array', items: { type: 'object', properties: { fromWordId: { type: 'string' } } } },
        nested: { type: 'object', properties: { x: { type: 'number' } } },
      },
    };
    const { container } = render(<SchemaForm schema={schema} value={{ spans: [], nested: { x: 1 } }} onChange={onChange} />);
    expect(container.querySelector('fieldset input[type=number]')).not.toBeNull();
    const ta = container.querySelector('textarea')!;
    fireEvent.change(ta, { target: { value: '[{"fromWordId":"w1"}]' } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ spans: [{ fromWordId: 'w1' }] }));
    onChange.mockClear();
    fireEvent.change(ta, { target: { value: '[{' } });
    expect(onChange).not.toHaveBeenCalled();
  });
});
