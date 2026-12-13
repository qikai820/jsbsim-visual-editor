type ChartRange = { min: number; max: number };

type RangeOptions = {
  minSpan?: number;
  limits?: readonly [number, number];
  empty?: ChartRange;
};

export function fitChartRange(values: Iterable<number | null>, options: RangeOptions = {}): ChartRange {
  let min = Infinity;
  let max = -Infinity;
  for (const value of values) {
    if (value === null || !Number.isFinite(value)) continue;
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  if (min === Infinity) return options.empty ?? { min: 0, max: 1 };

  const span = max - min;
  const magnitude = Math.max(Math.abs(min), Math.abs(max));
  const minSpan = options.minSpan ?? (span === 0 ? magnitude * 0.02 || 2 : 0);
  const padding = Math.max(span * 0.08, (minSpan - span) / 2, magnitude * Number.EPSILON);
  const [lowerLimit, upperLimit] = options.limits ?? [-Infinity, Infinity];
  return {
    min: Math.min(min, Math.max(lowerLimit, min - padding)),
    max: Math.max(max, Math.min(upperLimit, max + padding)),
  };
}

export function chartTickLabels({ min, max }: ChartRange, intervals = 4) {
  const step = (max - min) / intervals;
  const decimals = Math.max(0, Math.min(100, 1 - Math.floor(Math.log10(step))));
  return Array.from({ length: intervals + 1 }, (_, i) => String(Number((i === intervals ? max : min + step * i).toFixed(decimals))));
}
