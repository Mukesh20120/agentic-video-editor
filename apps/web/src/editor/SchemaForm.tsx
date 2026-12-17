import { useState } from 'react';

/** The subset of draft-7 that zod 4's toJSONSchema produces for operation params. */
export interface JSONSchema7 {
  type?: string | string[];
  enum?: unknown[];
  properties?: Record<string, JSONSchema7>;
  items?: JSONSchema7 | JSONSchema7[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
  title?: string;
  description?: string;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export interface SchemaFormProps {
  schema: JSONSchema7;
  value: unknown;
  /** Receives the whole new value object. */
  onChange: (value: Obj) => void;
}

export function SchemaForm({ schema, value, onChange }: SchemaFormProps) {
  const current = isObj(value) ? value : {};
  return <ObjectFields schema={schema} value={current} onChange={onChange} />;
}

function ObjectFields({ schema, value, onChange }: { schema: JSONSchema7; value: Obj; onChange: (v: Obj) => void }) {
  const set = (key: string, next: unknown) => {
    const out = { ...value };
    if (next === undefined) delete out[key]; else out[key] = next;
    onChange(out);
  };
  return (
    <>
      {Object.entries(schema.properties ?? {}).map(([key, prop]) => (
        <Field key={key} name={key} schema={prop} value={value[key]} onChange={(v) => set(key, v)} />
      ))}
    </>
  );
}

interface FieldProps { name: string; schema: JSONSchema7; value: unknown; onChange: (v: unknown) => void }

function Field({ name, schema, value, onChange }: FieldProps) {
  const label = schema.title ?? name;
  const shown = value === undefined ? schema.default : value;
  const wrap = (control: React.ReactNode) => (
    <label className="schema-field" title={schema.description}>
      <span className="schema-label">{label}</span>
      {control}
    </label>
  );
  const type = Array.isArray(schema.type) ? undefined : schema.type;

  if (schema.enum && schema.enum.length > 0) {
    return wrap(
      <select value={String(shown ?? '')} onChange={(e) => {
        const picked = schema.enum!.find((o) => String(o) === e.target.value);
        onChange(picked);
      }}>
        {shown === undefined && <option value="" disabled>Select...</option>}
        {schema.enum.map((o) => <option key={String(o)} value={String(o)}>{String(o)}</option>)}
      </select>,
    );
  }
  if (type === 'boolean') {
    return wrap(<input type="checkbox" checked={Boolean(shown)} onChange={(e) => onChange(e.target.checked)} />);
  }
  if (type === 'number' || type === 'integer') {
    return wrap(
      <input type="number" min={schema.minimum} max={schema.maximum} step={type === 'integer' ? 1 : 'any'}
        value={typeof shown === 'number' ? shown : ''}
        onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))} />,
    );
  }
  if (type === 'string') {
    const multiline = /guidance/i.test(`${name} ${schema.title ?? ''}`);
    const text = typeof shown === 'string' ? shown : '';
    return wrap(multiline
      ? <textarea rows={3} value={text} onChange={(e) => onChange(e.target.value)} />
      : <input type="text" value={text} onChange={(e) => onChange(e.target.value)} />);
  }
  if (type === 'array' && isStringItems(schema.items)) {
    return (
      <div className="schema-field" title={schema.description}>
        <span className="schema-label">{label}</span>
        <ChipInput value={Array.isArray(shown) ? shown.map(String) : []} onChange={onChange} />
      </div>
    );
  }
  if (type === 'object' && schema.properties) {
    return (
      <fieldset className="schema-fieldset" title={schema.description}>
        <legend>{label}</legend>
        <ObjectFields schema={schema} value={isObj(shown) ? shown : {}} onChange={onChange} />
      </fieldset>
    );
  }
  return (
    <div className="schema-field" title={schema.description}>
      <span className="schema-label">{label}</span>
      <JsonField value={shown} onChange={onChange} />
    </div>
  );
}

const isStringItems = (items: JSONSchema7['items']) => !!items && !Array.isArray(items) && items.type === 'string';

function ChipInput({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [draft, setDraft] = useState('');
  const commit = (raw: string) => {
    const added = raw.split(',').map((s) => s.trim()).filter((s) => s && !value.includes(s));
    setDraft('');
    if (added.length > 0) onChange([...value, ...added]);
  };
  return (
    <div className="chips">
      {value.map((chip) => (
        <span className="chip" key={chip}>
          <span>{chip}</span>
          <button type="button" aria-label={`Remove ${chip}`} onClick={() => onChange(value.filter((c) => c !== chip))}>×</button>
        </span>
      ))}
      <input className="chip-input" type="text" value={draft} placeholder="add, comma separated"
        onChange={(e) => (e.target.value.includes(',') ? commit(e.target.value) : setDraft(e.target.value))}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); commit(draft); }
          else if (e.key === 'Backspace' && draft === '' && value.length > 0) onChange(value.slice(0, -1));
        }}
        onBlur={() => commit(draft)} />
    </div>
  );
}

/** Fallback editor: valid JSON is reported, invalid text is kept locally and flagged. */
function JsonField({ value, onChange }: { value: unknown; onChange: (v: unknown) => void }) {
  const [text, setText] = useState(() => JSON.stringify(value ?? null, null, 2));
  const [invalid, setInvalid] = useState(false);
  return (
    <textarea rows={4} className={invalid ? 'invalid' : undefined} value={text}
      onChange={(e) => {
        setText(e.target.value);
        try { onChange(JSON.parse(e.target.value)); setInvalid(false); } catch { setInvalid(true); }
      }} />
  );
}
