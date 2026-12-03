import { isModelVoiceFieldName, normalizeVoiceChinese, parseVoiceParameterNumber } from './modelParameters';
import type { Px4VoiceParameterRequest } from '../px4/voiceParameters';

const target = '(?:p\\s*x\\s*(?:4|四)|飞控)';
const marker = `(?:${target}\\s*(?:工具箱\\s*)?(?:的\\s*)?(?:参数\\s*)?|参数\\s*)?`;
const identifier = '[a-z0-9_ ]+(?:(?:下划线|底线)[a-z0-9_ ]+)*';
const change = '(?:改成|改为|改到|设置为|设置成|设为|设成|调到|调成|调整为|修改为|=)\\s*:?\\s*';
const readVerb = '(?:查询|查看|查一下|查|读取|读一下|读|告诉我)\\s*';
const readSuffix = '(?:的?(?:当前值|数值)(?:是)?多少|是多少|多少)';
const namedEdit = new RegExp(`^(?:把|将)?\\s*${marker}(?<name>${identifier}?)\\s*${change}(?<value>.+)$`);
const prefixedEdit = new RegExp(`^(?:修改|更改|调整|设置|设定)\\s*${marker}(?<name>${identifier}?)\\s*(?:为|到|成|=)\\s*(?<value>.+)$`);
const query = new RegExp(`^(?:${readVerb}${marker}(?<read>${identifier}?)(?:\\s*(?:的?当前值|的?数值|是多少|多少))?|${marker}(?<ask>${identifier}?)\\s*${readSuffix})$`);
const selection = '(?:当前)?(?:选中|选定)的?';
const selectionScope = `(?:${target}\\s*(?:工具箱)?|工具箱)`;
const selected = `(?:${selectionScope}\\s*(?:里|中)?的?\\s*${selection}参数|${selection}\\s*${selectionScope}\\s*的?参数)`;
const selectedEdit = new RegExp(`^(?:把|将)?\\s*${selected}\\s*${change}(.+)$`);
const selectedQuery = new RegExp(`^(?:${readVerb}${selected}(?:的?当前值|的?数值|是多少)?|${selected}${readSuffix})$`);
const px4Intent = new RegExp(`${target}\\s*(?:工具箱\\s*)?(?:的\\s*)?参数|${selected}`);
const markedIdentifier = /[a-z][a-z0-9]*\s*(?:_|下划线|底线)/;

function nameOf(value: string) {
  let name = value.trim();
  if (/(?:_|下划线|底线)/.test(name)) {
    name = name.replace(/下划线|底线/g, '_').replace(/ /g, '');
  } else {
    name = name.replace(/ +/g, '_');
  }
  if (!/^[a-z][a-z0-9_]{0,15}$/.test(name)) throw Error('请说出完整的 PX4 参数名称，例如 MPC_XY_VEL_MAX');
  return name.toUpperCase();
}

export function parsePx4VoiceParameter(text: string, instance: string, fromSpeech = false): Px4VoiceParameterRequest | undefined {
  let input = normalizeVoiceChinese(text).trim().replace(/[。.!?；;]+$/, '')
    .replace(/^(?:请你帮我|麻烦你|请帮我|请你|帮我|请)\s*/, '').replace(/[ \t]+/g, ' ');
  if (fromSpeech) {
    input = input.replace(/(?:废空|费控|非控)(?=\s*(?:的\s*)?参数)/g, '飞控')
      .replace(/工具[项向](?=\s*(?:里|中)?的?\s*(?:当前)?选中)/g, '工具箱')
      .replace(/^8\s*(?=(?:当前)?选中得\s*飞控参数)/, '把')
      .replace(/选中得(?=\s*飞控参数)/g, '选中的');
  }
  const explicit = new RegExp(`(?:^|\\s|把|将|查询|查看|读取|设置|修改)${target}(?=\\s|参数|的)`).test(input);
  const edit = input.match(namedEdit)?.groups ?? input.match(prefixedEdit)?.groups;
  const read = input.match(query)?.groups;
  const name = edit?.name || read?.read || read?.ask;
  const looksLikeParameter = explicit || px4Intent.test(input) ||
    (name && markedIdentifier.test(name) && !isModelVoiceFieldName(name));
  if (!looksLikeParameter) return;
  if (/^(?:先)?(?:不要|别|不许|禁止|取消|放弃)/.test(input) ||
      /[,，;；\n。]/.test(input)) throw Error('请单独说明要查询或修改的 PX4 参数');
  const editSelection = input.match(selectedEdit);
  if (editSelection) return { kind: 'prepare', instance, value: parseVoiceParameterNumber(editSelection[1]) };
  if (selectedQuery.test(input)) return { kind: 'read', instance };
  if (edit) return { kind: 'prepare', instance, name: nameOf(edit.name), value: parseVoiceParameterNumber(edit.value) };
  if (read) return { kind: 'read', instance, name: nameOf(read.read || read.ask) };
  if (new RegExp(`${target}\\s*工具箱$`).test(input)) return;
  throw Error('请说出 PX4 参数全名，或先选中参数，再说“把工具箱选中的参数改成五”');
}
