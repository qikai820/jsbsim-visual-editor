import { useEffect, useRef, useState } from 'react';

export default function SceneNumberField({ label, value, min = -1e7, max = 1e7, digits = 4, step = .1, placeholder, onChange }: {
  label: string; value?: number; min?: number; max?: number; digits?: number; step?: number; placeholder?: string;
  onChange: (n: number) => void;
}) {
  const formatted = value === undefined ? '' : String(Number(value.toFixed(digits)));
  const [draft, setDraft] = useState(formatted);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (document.activeElement !== input.current) setDraft(formatted); }, [formatted]);
  return <input ref={input} aria-label={label} type="number" step={step} min={min} max={max} value={draft} placeholder={placeholder}
    onChange={event => {
      setDraft(event.target.value);
      const n = event.target.valueAsNumber;
      if (Number.isFinite(n) && n >= min && n <= max) onChange(n);
    }}
    onBlur={() => setDraft(formatted)} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />;
}
