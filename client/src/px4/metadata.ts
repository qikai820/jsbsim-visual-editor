import { uiText } from '../i18n';
import { XMLParser } from 'fast-xml-parser';
import { normalizeParameterValue } from './protocol';
export type ParameterMeta = {
  name: string; category: string; group: string; shortDesc: string; longDesc: string;
  type?: string; default?: number; min?: number; max?: number; units?: string; rebootRequired: boolean; readOnly: boolean;
  values: Array<{ value: number; description: string }>; bitmask: Array<{ index: number; description: string }>;
};
export type MetadataSource = { kind: 'bundled' | 'vehicle' | 'cache' | 'import'; label: string; uri?: string; crc?: number; matched: boolean };
const finite = (x: unknown) => x !== '' && x !== null && x !== undefined && Number.isFinite(Number(x)) ? Number(x) : undefined;
const text = (x: unknown) => typeof x === 'string' ? x.slice(0, 16000) : typeof x === 'number' ? String(x) : '';
const list = (x: any) => Array.isArray(x) ? x : x === undefined ? [] : [x];
export class MetadataCatalog {
  private exact = new Map<string, ParameterMeta>();
  private patterns: Array<[RegExp, ParameterMeta]> = [];
  readonly count: number;
  constructor(parameters: unknown[], readonly source: MetadataSource) {
    if (parameters.length > 30000) throw Error(uiText("元数据参数数量超过 30000", "Number of metadata parameters in excess of 30000"));
    for (const item of parameters) {
      if (!item || typeof item !== 'object') continue;
      const p = item as Record<string, any>, name = text(p.name);
      if (!name || name.length > 64 || !/^[\w{}]+$/.test(name)) continue;
      const meta: ParameterMeta = { name, category: text(p.category) || 'Standard', group: text(p.group) || 'Misc', shortDesc: text(p.shortDesc), longDesc: text(p.longDesc), type: text(p.type),
        default: finite(p.default), min: finite(p.min), max: finite(p.max), units: text(p.units), rebootRequired: p.rebootRequired === true || p.rebootRequired === 'true', readOnly: p.readOnly === true || p.readOnly === 'true',
        values: list(p.values).map((v: any) => ({ value: finite(v?.value), description: text(v?.description) })).filter((v): v is { value: number; description: string } => v.value !== undefined),
        bitmask: list(p.bitmask).map((v: any) => ({ index: finite(v?.index), description: text(v?.description) })).filter((v): v is { index: number; description: string } => v.index !== undefined && v.index >= 0 && v.index < 32),
      };
      if (name.includes('{n}')) this.patterns.push([new RegExp('^' + name.split('{n}').map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(\\d+)') + '$'), meta]);
      else this.exact.set(name, meta);
    }
    this.count = this.exact.size + this.patterns.length;
    if (!this.count) throw Error(uiText("文件中没有有效的参数元数据", "No valid parameter metadata in file"));
  }
  get(name: string): ParameterMeta | undefined {
    const exact = this.exact.get(name); if (exact) return exact;
    for (const [pattern, meta] of this.patterns) { const match = name.match(pattern); if (match) return { ...meta, name, shortDesc: meta.shortDesc.replace(/\{n\}/g, match[1]), longDesc: meta.longDesc.replace(/\{n\}/g, match[1]) }; }
  }
}
export function parseMetadata(content: string, source: MetadataSource): MetadataCatalog {
  if (content.length > 16 * 1024 * 1024) throw Error(uiText("元数据超过 16 MiB", "Metadata in excess of 16 MiB"));
  if (content.trimStart().startsWith('<')) {
    if (/<!DOCTYPE|<!ENTITY/i.test(content)) throw Error(uiText("参数 XML 不允许包含 DTD/实体声明", "XML does not allow the inclusion of DTD/Entity Declarations"));
    const doc = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', processEntities: true }).parse(content);
    const parameters = list(doc.parameters?.group).flatMap((g: any) => list(g.parameter).map((p: any) => ({
      ...p, name: p.name, category: 'Standard', group: g.name,
      shortDesc: typeof p.short_desc === 'object' ? p.short_desc['#text'] : p.short_desc,
      longDesc: typeof p.long_desc === 'object' ? p.long_desc['#text'] : p.long_desc,
      units: p.unit, rebootRequired: p.reboot_required,
      values: list(p.values?.value).map((v: any) => ({ value: v.code, description: v['#text'] })),
      bitmask: list(p.bitmask?.bit).map((v: any) => ({ index: v.index, description: v['#text'] })),
    })));
    return new MetadataCatalog(parameters, source);
  }
  const json = JSON.parse(content);
  if (!json || !Array.isArray(json.parameters) || (json.version !== undefined && json.version !== 1)) throw Error(uiText("不支持的 PX4 参数元数据格式", "Unsupported PX4 Parameter Metadata Format"));
  return new MetadataCatalog(json.parameters, source);
}
export const metadataLabel = (source: MetadataSource) => ({ bundled: uiText("内置参考库", "Bundled Reference"), vehicle: uiText("飞控元数据", "Vehicle Metadata"), cache: uiText("飞控匹配缓存", "Matched Vehicle Cache"), import: uiText("本地导入", "Local Import") })[source.kind];

export function validateParameterEdit(value: number, type: number, bytewise: boolean, meta?: ParameterMeta, options?: { skipMetadataRange?: boolean }) {
  if (meta?.readOnly) throw Error(uiText("固件标记为只读", "Solidware Mark as Read-only"));
  const normalized = normalizeParameterValue(value, type, bytewise);
  if (options?.skipMetadataRange) return normalized;
  const comparable = (number: number) => type === 9 ? Math.fround(number) : number;
  const defined = (meta?.default !== undefined && comparable(meta.default) === normalized)
    || meta?.values.some(option => comparable(option.value) === normalized);
  if (!defined && ((meta?.min !== undefined && normalized < comparable(meta.min))
    || (meta?.max !== undefined && normalized > comparable(meta.max))))
    throw Error(uiText("超出固件允许范围 {0} ～ {1}", "Overwhelmed by solidware {0} ~ {1}", meta?.min ?? '未指定', meta?.max ?? '未指定'));
  return normalized;
}
