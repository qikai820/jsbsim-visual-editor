export type Localized = string | readonly [zh: string, en: string];

export interface FormulaVariable {
  symbol: string;
  field: Localized;
  unit: Localized;
  range: Localized;
}

export interface CalculationDetails {
  variables: readonly FormulaVariable[];
  steps: string;
  expected: Localized;
  context?: Localized;
}

export function variable(symbol: string, field: Localized, unit: Localized, range: Localized): FormulaVariable {
  return { symbol, field, unit, range };
}

export function worked(variables: readonly FormulaVariable[], steps: string, expected: Localized, context?: Localized): CalculationDetails {
  return { variables, steps, expected, context };
}

export function localize(text: Localized, isZh: boolean) {
  return typeof text === 'string' ? text : text[isZh ? 0 : 1];
}

export const scalar = ['无量纲', 'Dimensionless'] as const;
export const finite = ['有限实数，模型可另设限值', 'Finite real. The model may set tighter limits.'] as const;
export const signalUnit = ['随信号或属性', 'From the signal or property'] as const;
export const sameUnit = ['与输入一致', 'Same as input'] as const;
export const positive = ['大于 0', 'Greater than 0'] as const;
export const nonnegative = ['大于或等于 0', 'At least 0'] as const;
export const textUnit = ['文本', 'Text'] as const;
