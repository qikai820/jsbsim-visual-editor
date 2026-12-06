export type HelpText = {
  overview: string;
  example: string;
  settings?: string;
};

export function entry(zh: string, en: string, exampleZh: string, exampleEn: string, settings?: string) {
  return {
    zh: { overview: zh, example: exampleZh, settings },
    en: { overview: en, example: exampleEn, settings },
  } satisfies Record<'zh' | 'en', HelpText>;
}
