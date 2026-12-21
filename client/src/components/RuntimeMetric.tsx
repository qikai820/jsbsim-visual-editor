import type { CSSProperties, MouseEvent } from 'react';
import { FDM_TIME_UNIT, millisecondsToMicroseconds } from '../utils/fdmTime';

export type RuntimeMetricKind = 'cpu' | 'temperature' | 'ram' | 'fdm';

// These are display gradients, independent of the board's alarm settings.
function metricTone(level: number) {
  if (level <= .58) return 'var(--metric-normal)';
  if (level >= .93) return 'var(--metric-high)';
  if (level < .77) {
    return `color-mix(in srgb, var(--metric-warm) ${(level - .58) / .19 * 100}%, var(--metric-normal))`;
  }
  if (level <= .80) return 'var(--metric-warm)';
  return `color-mix(in srgb, var(--metric-high) ${(level - .80) / .13 * 100}%, var(--metric-warm))`;
}

function MetricGlyph({ kind, level }: { kind: RuntimeMetricKind | 'ssd-temperature'; level: number }) {
  switch (kind) {
    case 'cpu': return <>
      <rect x="4" y="4" width="16" height="16" rx="2.5" />
      <path d="M7 2v2m5-2v2m5-2v2M7 20v2m5-2v2m5-2v2M2 7h2m-2 5h2m-2 5h2M20 7h2m-2 5h2m-2 5h2" />
      <rect x="7" y="7" width="10" height="10" rx="1" fill="currentColor" stroke="none" opacity=".12" />
      <rect x="7" y={17 - 10 * level} width="10" height={10 * level} rx="1" fill="currentColor" stroke="none" />
    </>;
    case 'temperature': return <>
      <path d="M9.5 14.2V4.5a2.5 2.5 0 0 1 5 0v9.7a4.4 4.4 0 1 1-5 0Z" />
      <circle cx="12" cy="17.8" r="2.3" fill="currentColor" stroke="none" />
      <path d={`M12 17.8V${17.8 - 13 * level}`} strokeWidth="2.2" />
    </>;
    case 'ram': return <>
      <rect x="2" y="5.5" width="20" height="11.5" rx="2" />
      <path d="M4 17v2m4-2v2m4-2v2m4-2v2m4-2v2" />
      {[0, 1, 2, 3].map(i => <g key={i} fill="currentColor" stroke="none">
        <rect x={4.5 + 4 * i} y="8" width="3" height="6.5" rx=".5" opacity=".16" />
        <rect x={4.5 + 4 * i} y="8" width={3 * Math.min(1, Math.max(0, level * 4 - i))} height="6.5" rx=".5" />
      </g>)}
    </>;
    case 'fdm': return <>
      <circle cx="12" cy="14" r="8" />
      <path d="M9.5 2h5" />
      <circle cx="12" cy="14" r="3.4" pathLength="1" strokeWidth="6.8" strokeLinecap="butt"
        strokeDasharray={`${level} 1`} transform="rotate(-90 12 14)" opacity=".45" />
      <path d="M12 14V8" transform={`rotate(${level * 360} 12 14)`} />
    </>;
    case 'ssd-temperature': return <>
      <path d="M2 12 5.4 5.2Q6 4 7.4 4h9.2q1.4 0 2 1.2L22 12M6 16h.1M10 16h.1" />
      <rect x="2" y="12" width="20" height="8" rx="2" />
      <path d={`M5 10.5L${5 + 2.5 * level} ${10.5 - 5 * level}H${19 - 2.5 * level}L19 10.5Z`}
        stroke="none" fill="currentColor" />
    </>;
  }
}

export default function RuntimeMetric({ kind, label, value, expanded, onClick, scale = 100, empty = '--', temperatureSource }: {
  kind: RuntimeMetricKind;
  label: string;
  value: number | null;
  expanded: boolean;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  scale?: number;
  empty?: string;
  temperatureSource?: 'cpu' | 'ssd';
}) {
  const temperature = kind === 'temperature';
  const glyph = temperature && temperatureSource === 'ssd' ? 'ssd-temperature' : kind;
  const level = value == null ? 0 : Math.min(1, Math.max(0, value / scale));
  const digits = value == null ? empty : kind === 'fdm' ? millisecondsToMicroseconds(value).toFixed(0) : value.toFixed(1);
  const unit = value == null ? '' : temperature ? '°C' : kind === 'fdm' ? ` ${FDM_TIME_UNIT}` : '%';
  const style = {
    '--metric-tone': value == null ? 'var(--metric-muted)' : metricTone(level),
    '--metric-tint': `${Math.min(100, 32 + Math.max(0, level - .58) * 68 / .19)}%`,
  } as CSSProperties;
  return (
    <button type="button" className={`sim-metric-item sim-metric-${kind}`}
      style={style} data-testid={temperature ? kind : undefined} title={`${label} ${digits}${unit}`}
      aria-label={`${label} ${digits}${unit}`} aria-expanded={expanded} onClick={onClick}
      data-unavailable={value == null || undefined}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><MetricGlyph kind={glyph} level={level} /></svg>
      <b>{digits}{unit && <small>{unit}</small>}</b>
    </button>
  );
}
