import { uiText } from '../i18n';
import type { MetadataCatalog } from './metadata';
import { validateParameterEdit } from './metadata';
import { normalizeParameterValue } from './protocol';
import type { Parameter } from './services';

export type ProfileParameter = Pick<Parameter, 'name' | 'type' | 'value'>;
export type ParameterProfile = {
  id: string;
  name: string;
  source: 'file' | 'controller';
  updatedAtMs?: number;
  parameters: ProfileParameter[];
};
export type ModelParameterDocument = {
  version: 1;
  model: string;
  defaultId: string | null;
  profiles: ParameterProfile[];
};

export const MAX_PARAMETER_FILE_BYTES = 2 * 1024 * 1024;
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

export function parseParameterFile(text: string): ProfileParameter[] {
  const parameters = new Map<string, ProfileParameter>();
  let target: string | undefined;
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [system, component, name, value, type, extra] = line.split(/\s+/);
    const validId = (id: string) => /^\d{1,3}$/.test(id) && Number(id) <= 255;
    try {
      if (extra !== undefined || !validId(system) || !validId(component) ||
          !/^[A-Za-z0-9_]{1,16}$/.test(name) || !decimal.test(value) || !/^\d{1,2}$/.test(type)) {
        throw Error(uiText('需要 QGC 的 SYS、COMP、参数名、值、类型五列', 'Expected QGC SYS, COMP, name, value and type columns'));
      }
      const rowTarget = `${Number(system)}/${Number(component)}`;
      if (target !== undefined && target !== rowTarget) {
        throw Error(uiText('一份参数文件只能包含一个 SYS/COMP', 'A parameter file must contain a single SYS/COMP'));
      }
      target = rowTarget;
      if (parameters.has(name)) throw Error(uiText('参数重复 {0}', 'Duplicate parameter {0}', name));
      parameters.set(name, { name, type: Number(type), value: normalizeParameterValue(Number(value), Number(type)) });
    } catch (error) {
      throw Error(uiText('参数文件第 {0} 行：{1}', 'Parameter file line {0}: {1}', index + 1, (error as Error).message));
    }
  }
  if (!parameters.size || parameters.size > 32767) throw Error(uiText('参数文件的条目数无效', 'Invalid number of entries in the parameter file'));
  return [...parameters.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export type ParameterDifference = {
  saved: ProfileParameter;
  live?: Parameter;
  status: 'same' | 'different' | 'missing' | 'incompatible';
  importError?: string;
  canForceImport?: boolean;
  rebootRequired?: boolean;
};

export function compareProfile(profile: ParameterProfile, live: Parameter[], bytewise: boolean, catalog?: MetadataCatalog): ParameterDifference[] {
  const byName = new Map(live.map(parameter => [parameter.name, parameter]));
  const rows = profile.parameters.map((saved): ParameterDifference => {
    const actual = byName.get(saved.name);
    if (!actual) return { saved, status: 'missing' };
    if (actual.type !== saved.type) return { saved, live: actual, status: 'incompatible' };
    const value = normalizeParameterValue(saved.value, saved.type);
    if (actual.value === value) return { saved, live: actual, status: 'same' };
    const meta = catalog?.source.matched ? catalog.get(saved.name) : undefined;
    const difference: ParameterDifference = { saved, live: actual, status: 'different', rebootRequired: meta?.rebootRequired };
    try {
      validateParameterEdit(value, actual.type, bytewise, meta);
    } catch (error) {
      const blocked = { ...difference, importError: (error as Error).message };
      try {
        validateParameterEdit(value, actual.type, bytewise, meta, { skipMetadataRange: true });
        return { ...blocked, canForceImport: true };
      } catch {
        return blocked;
      }
    }
    return difference;
  });
  const order = { different: 0, missing: 1, incompatible: 2, same: 3 };
  return rows.sort((a, b) => order[a.status] - order[b.status] || a.saved.name.localeCompare(b.saved.name));
}
