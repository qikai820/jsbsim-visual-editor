import { uiText } from '../i18n';
import { xmlContentEqual, xmlElementsEqual } from './xmlContentEqual';
import { decodeDisabledComment } from './disabledXml';
import { expressionToXmlText } from './expressionXml';
import type { ExprNode } from '../types';

const MODELED_SYSTEM_CHILDREN = new Set([
  'property', 'function', 'fcs_function', 'channel',
  'summer', 'pure_gain', 'pid', 'integrator', 'scheduled_gain', 'bias',
  'constant', 'difference', 'product', 'quotient', 'pow', 'atan2', 'switch',
  'actuator', 'aerosurface_scale', 'angle', 'kinematic', 'deadband',
  'lag_filter', 'lead_lag_filter', 'second_order_filter', 'washout_filter',
  'sensor', 'gyro', 'accelerometer', 'magnetometer',
  'waypoint_distance', 'waypoint_heading',
]);
const FUNCTION_EXPRESSION_CHILDREN = new Set([
  'value', 'property', 'product', 'sum', 'difference', 'quotient', 'pow',
  'atan2', 'mod', 'abs', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan',
  'sqrt', 'exp', 'log', 'fraction', 'integer', 'toradians', 'todegrees',
  'not', 'min', 'max', 'avg', 'and', 'or', 'roundmultiple', 'gt', 'lt',
  'ge', 'le', 'eq', 'nq', 'ifthen', 'switch', 'table', 'pi', 'random', 'urandom',
]);

function parseDocument(xml: string, label: string): XMLDocument {
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  const error = document.querySelector('parsererror');
  if (error) throw new Error(uiText("{0} XML 无法解析：{1}", "{0} XML could not be parsed: {1}", label, error.textContent?.trim() || '格式错误'));
  return document;
}

function directElements(parent: Element): Element[] {
  return Array.from(parent.children);
}

function scalarValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (typeof value === 'object' && value && 'value' in value) {
    const nested = (value as { value?: unknown }).value;
    if (typeof nested === 'string' || typeof nested === 'number' || typeof nested === 'boolean') {
      return String(nested);
    }
  }
  return null;
}

function replaceElementText(element: Element, value: string): void {
  // Keep the source file's indentation around scalar text. Unknown children,
  // comments and lookup-table bodies are never routed through this function.
  const textNodes = Array.from(element.childNodes).filter(node => node.nodeType === Node.TEXT_NODE);
  if (textNodes.length === 1 && element.children.length === 0) {
    const previous = textNodes[0].nodeValue || '';
    const leading = previous.match(/^\s*/)?.[0] || '';
    const trailing = previous.match(/\s*$/)?.[0] || '';
    textNodes[0].nodeValue = `${leading}${value}${trailing}`;
  } else if (element.children.length === 0) {
    element.textContent = value;
  }
}

function patchPropulsionSource(sourceXml: string, params: Record<string, unknown>): string {
  const document = parseDocument(sourceXml, '原始子文件');
  const root = document.documentElement;

  for (const child of directElements(root)) {
    // Tables and any other structured/unknown element remain byte-for-byte
    // equivalent at the DOM level. Only direct scalar fields parsed into the
    // property panel are eligible for updates.
    if (child.children.length > 0 || child.tagName === 'table' || child.tagName === 'tableData') continue;
    const value = scalarValue(params[child.tagName]);
    if (value === null) continue;
    replaceElementText(child, value);

    const param = params[child.tagName];
    const objectUnit = typeof param === 'object' && param && 'unit' in param
      ? scalarValue((param as { unit?: unknown }).unit)
      : null;
    const unit = scalarValue(params[`${child.tagName}_unit`]) ?? objectUnit;
    if (unit !== null && unit.trim()) child.setAttribute('unit', unit);
  }

  const tableEdits=Array.isArray(params.tables) ? params.tables as any[] : [];
  for(const item of tableEdits) {
    if(item.expression?.kind!=='table') continue;
    const candidates=Array.from(root.querySelectorAll('table')).filter(table=>(table.getAttribute('name') || '')===String(item.name || ''));
    let tables:Element[]=item.function_owner ? candidates.filter(table=>table.closest('function')?.getAttribute('name')===item.function_owner) : candidates;
    if(item.function_owner && Array.isArray(item.function_path)) {
      let target:Element|undefined=Array.from(root.querySelectorAll('function')).find(fn=>fn.getAttribute('name')===item.function_owner);
      for(const index of item.function_path) target=target && directElements(target).filter(child=>!['description','documentation','clipto','output','input','gain'].includes(child.tagName))[index];
      tables=target?.tagName==='table'?[target]:[];
    }
    if(tables.length!==1) throw new Error(uiText("无法唯一确定查表 {0}，请重新加载完整模型", "Unable to determine only checklist {0}, reload complete model", item.name || item.function_owner || '(未命名)'));
    const source=tables[0];
    const rendered=parseDocument(expressionToXmlText(item.expression),'查表修改').querySelector('table')!;
    if(source.getAttribute('type')==='internal') for(const iv of Array.from(rendered.querySelectorAll(':scope > independentVar'))) iv.remove();
    for(const attr of Array.from(source.attributes)) rendered.setAttribute(attr.name,attr.value);
    // Preserve non-table-data annotations and vendor elements from the source.
    for(const child of directElements(source)) if(!['independentVar','tableData'].includes(child.tagName)) rendered.appendChild(rendered.ownerDocument.importNode(child,true));
    source.replaceWith(document.importNode(rendered,true));
  }
  const functionEdits=Array.isArray(params.functions) ? params.functions as any[] : [];
  for(const item of functionEdits) {
    if(!item.expression)continue;
    const candidates=Array.from(root.querySelectorAll('function')).filter(fn=>(fn.getAttribute('name') || '')===String(item._source_name ?? item.name));
    const functions=item._source_parent ? candidates.filter(fn=>fn.parentElement?.tagName===item._source_parent) : candidates;
    if(functions.length!==1)throw new Error(uiText("无法唯一确定函数 {0}，请重新加载完整模型", "Unable to determine only function {0}, reload the complete model", item.name));
    const source=functions[0], rendered=parseDocument(expressionToXmlText(item.expression as ExprNode),'函数修改').documentElement;
    const old=directElements(source).filter(child=>FUNCTION_EXPRESSION_CHILDREN.has(child.tagName));
    if(old.length!==1 || rendered.children.length!==1)throw new Error(uiText("函数 {0} 的表达式结构无法安全替换", "The expression structure of function {0} cannot be safely replaced", item.name));
    old[0].replaceWith(document.importNode(rendered.children[0],true));
  }

  return patchSystemText(sourceXml, parseDocument(sourceXml, '原始子文件').documentElement, root);
}

function identity(element: Element): string {
  return `${element.tagName}\u0000${element.getAttribute('name') || ''}`;
}

function matchingChild(sourceParent: Element, candidate: Element, used: Set<Element>): Element | null {
  const wanted = identity(candidate);
  return directElements(sourceParent).find(child => !used.has(child) && identity(child) === wanted) || null;
}

export type XmlSpan = {
  tag: string;
  start: number;
  openEnd: number;
  closeStart: number;
  end: number;
  children: XmlSpan[];
  disabledXml?: string;
};
type TextEdit = { start: number; end: number; text: string };

export function scanXmlSpans(xml: string, includeDisabled = false): XmlSpan {
  const roots: XmlSpan[] = [];
  const stack: XmlSpan[] = [];
  const tagEnd = (from: number): number => {
    let quote = '';
    for (let index = from; index < xml.length; index++) {
      const char = xml[index];
      if (quote) { if (char === quote) quote = ''; }
      else if (char === '"' || char === "'") quote = char;
      else if (char === '>') return index + 1;
    }
    throw new Error(uiText("XML 标签未闭合", "XML tag not closed"));
  };
  for (let index = 0; index < xml.length;) {
    const start = xml.indexOf('<', index);
    if (start < 0) break;
    if (xml.startsWith('<!--', start)) {
      const end = xml.indexOf('-->', start + 4);
      if (end < 0) throw new Error(uiText("XML 注释未闭合", "XML Comment is not closed"));
      const disabledXml = includeDisabled ? decodeDisabledComment(xml.slice(start + 4, end)) : null;
      if (disabledXml !== null) {
        const decoded = scanXmlSpans(disabledXml, true);
        const span: XmlSpan = { tag: decoded.tag, start, openEnd: end + 3, closeStart: end + 3, end: end + 3, children: [], disabledXml };
        if (stack.length) stack[stack.length - 1].children.push(span);
        else roots.push(span);
      }
      index = end + 3;
    } else if (xml.startsWith('<![CDATA[', start)) {
      const end = xml.indexOf(']]>', start + 9);
      if (end < 0) throw new Error(uiText("XML CDATA 未闭合", "XML CDATA is not closed"));
      index = end + 3;
    } else if (xml.startsWith('<?', start)) {
      const end = xml.indexOf('?>', start + 2);
      if (end < 0) throw new Error(uiText("XML 处理指令未闭合", "XML processing command is not closed"));
      index = end + 2;
    } else if (xml.startsWith('<!', start)) {
      // DTD internal subsets need a full XML tokenizer; the caller uses the
      // DOM fallback for these uncommon files.
      throw new Error(uiText("XML 文档类型需要 DOM 合并", "XML document type requires DOM merge"));
    } else if (xml.startsWith('</', start)) {
      const end = tagEnd(start + 2);
      const tag = xml.slice(start + 2, end - 1).trim();
      const span = stack.pop();
      if (!span || span.tag !== tag) throw new Error(uiText("XML 标签范围不匹配", "XML tag range does not match"));
      span.closeStart = start;
      span.end = end;
      index = end;
    } else {
      const end = tagEnd(start + 1);
      const tag = /^<([^\s/>]+)/.exec(xml.slice(start, end))?.[1];
      if (!tag) throw new Error(uiText("XML 标签名缺失", "XML Tag Name Missing"));
      const selfClosing = /\/\s*>$/.test(xml.slice(start, end));
      const span: XmlSpan = { tag, start, openEnd: end, closeStart: end, end, children: [] };
      if (stack.length) stack[stack.length - 1].children.push(span);
      else roots.push(span);
      if (!selfClosing) stack.push(span);
      index = end;
    }
  }
  if (stack.length || roots.length !== 1) throw new Error(uiText("XML 根节点范围不完整", "XML Root range incomplete"));
  return roots[0];
}

// Compatibility with the generator's explicit default lookup="row" on a 1D
// table. All value/shape comparisons still go through the shared comparator.
function equivalentLookupTable(source: Element, candidate: Element): boolean {
  if (source.tagName !== 'table' || candidate.tagName !== 'table') return false;
  const src = directElements(source), dst = directElements(candidate);
  if (src.length !== 2 || dst.length !== 2 ||
      src[0].tagName !== 'independentVar' || dst[0].tagName !== 'independentVar' ||
      src[1].tagName !== 'tableData' || dst[1].tagName !== 'tableData') return false;
  const a = source.cloneNode(true) as Element, b = candidate.cloneNode(true) as Element;
  for (const table of [a, b]) {
    const variable = table.children[0];
    if (!variable.hasAttribute('lookup')) variable.setAttribute('lookup', 'row');
  }
  const serializer = new XMLSerializer();
  return xmlContentEqual(serializer.serializeToString(a), serializer.serializeToString(b));
}

/** Preserve comments, spacing and unchanged precision in a numeric XML matrix. */
export function patchNumericTableText(current:string, wantedText:string, lineEnding='\n'):string {
  const rows=(text:string)=>text.replace(/<!--[\s\S]*?-->/g,'').trim().split(/\r?\n/)
    .map(row=>row.trim()).filter(Boolean).map(row=>row.split(/\s+/));
  const before=rows(current),after=rows(wantedText),values=after.flat();
  if(values.some(value=>!Number.isFinite(Number(value))))throw new Error(uiText("查表包含无效数值", "Checklist contains invalid values"));
  if(JSON.stringify(before.map(row=>row.length))!==JSON.stringify(after.map(row=>row.length))) {
    return (current.match(/<!--[\s\S]*?-->/g)||[]).join(lineEnding)+wantedText;
  }
  let index=0;
  const text=current.replace(/<!--[\s\S]*?-->|[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g,token=> {
    if(token.startsWith('<!--'))return token;
    const value=values[index++];return Number(token)===Number(value)?token:value;
  });
  if(index!==values.length)throw new Error(uiText("查表数值数量不匹配", "Check the number of values that do not match"));
  return text;
}

function patchSystemText(sourceXml: string, source: Element, candidate: Element): string {
  const root = scanXmlSpans(sourceXml);
  const edits: TextEdit[] = [];
  const serializer = new XMLSerializer();
  const lineEnding = sourceXml.includes('\r\n') ? '\r\n' : '\n';
  const escapeText = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const indentation = (parent: XmlSpan, children: XmlSpan[]): string => {
    if (children.length) {
      const before = sourceXml.slice(parent.openEnd, children[0].start);
      const existing = before.match(/\n([ \t]*)$/)?.[1];
      if (existing !== undefined) return existing;
    }
    const lineStart = sourceXml.lastIndexOf('\n', parent.start - 1) + 1;
    const parentIndent = sourceXml.slice(lineStart, parent.start).match(/^[ \t]*$/)?.[0] || '';
    return `${parentIndent}  `;
  };
  const newMarkup = (element: Element, targetIndent: string): string => {
    const originalIndent = element.previousSibling?.nodeType === Node.TEXT_NODE
      ? element.previousSibling.nodeValue?.match(/\n([ \t]*)$/)?.[1] || '' : '';
    const lines = serializer.serializeToString(element).replace(/\r\n?/g, '\n').split('\n');
    return lines.map((line, index) => index === 0 ? line
      : targetIndent + (line.startsWith(originalIndent) ? line.slice(originalIndent.length) : line.trimStart()))
      .join(lineEnding);
  };
  const visit = (original: Element, wanted: Element, span: XmlSpan): void => {
    if (original.tagName !== span.tag) throw new Error(uiText("XML 节点位置不匹配", "XML does not match position"));
    if (xmlElementsEqual(original, wanted)) return;

    const sourceChildren = directElements(original);
    const candidateChildren = directElements(wanted);
    // Keep the original table bytes when generation only changes formatting.
    // Do not silently discard a real table edit or replace an unsupported table.
    if (original.tagName === 'function' && sourceChildren.some(child => child.tagName === 'table')) {
      if (candidateChildren.length === 0) return;
      if (sourceChildren.length === 1 && candidateChildren.length === 1 &&
          equivalentLookupTable(sourceChildren[0], candidateChildren[0]) &&
          Array.from(wanted.attributes).every(attr => original.getAttribute(attr.name) === attr.value)) return;
    }
    if (sourceChildren.length !== span.children.length) throw new Error(uiText("XML 子节点位置不匹配", "XML subnode does not match"));
    for (let index = 0; index < sourceChildren.length; index++) {
      if (sourceChildren[index].tagName !== span.children[index].tag) throw new Error(uiText("XML 子节点顺序不匹配", "XML does not match the order of subnodes"));
    }

    const changedAttrs = Array.from(wanted.attributes).some(attr => original.getAttribute(attr.name) !== attr.value);
    if (changedAttrs) {
      const shallow = original.cloneNode(false) as Element;
      for (const attr of Array.from(wanted.attributes)) shallow.setAttribute(attr.name, attr.value);
      const opening = serializer.serializeToString(shallow).replace(/\/>$/, span.closeStart === span.openEnd ? '/>' : '>');
      edits.push({ start: span.start, end: span.openEnd, text: opening });
    }

    if (!sourceChildren.length && !candidateChildren.length) {
      if (original.textContent !== wanted.textContent) {
        if (span.closeStart === span.openEnd) throw new Error(uiText("自闭合元素的文本修改需要重新建模", "Text modification of the closed element requires remodeling"));
        const current = sourceXml.slice(span.openEnd, span.closeStart);
        if (original.tagName === 'tableData' || (current.includes('<!--') &&
            Number.isFinite(Number(original.textContent)) && Number.isFinite(Number(wanted.textContent)))) {
          edits.push({start:span.openEnd,end:span.closeStart,
            text:patchNumericTableText(current,wanted.textContent || '',lineEnding)});
          return;
        }
        if (original.childNodes.length > 1 || original.firstChild?.nodeType !== Node.TEXT_NODE) throw new Error(uiText("复杂文本节点需要 DOM 合并", "Complex text node requires DOM merge"));
        const leading = current.match(/^\s*/)?.[0] || '';
        const trailing = current.match(/\s*$/)?.[0] || '';
        edits.push({ start: span.openEnd, end: span.closeStart,
          text: leading + escapeText((wanted.textContent || '').trim()) + trailing });
      }
      return;
    }

    const used = new Set<Element>();
    const additions: Element[] = [];
    for (const child of candidateChildren) {
      const match = matchingChild(original, child, used);
      if (match) {
        used.add(match);
        visit(match, child, span.children[sourceChildren.indexOf(match)]);
      } else additions.push(child);
    }
    for (let index = 0; index < sourceChildren.length; index++) {
      const child = sourceChildren[index];
      if (used.has(child)) continue;
      const remove = (original.tagName === 'system' || original.tagName === 'channel')
        ? MODELED_SYSTEM_CHILDREN.has(child.tagName)
        : original.tagName === 'function' && FUNCTION_EXPRESSION_CHILDREN.has(child.tagName);
      if (remove) {
        const childSpan = span.children[index];
        const previousEnd = index ? span.children[index - 1].end : span.openEnd;
        const leading = sourceXml.slice(previousEnd, childSpan.start).match(/(?:\r?\n[ \t]*)$/)?.[0] || '';
        edits.push({ start: childSpan.start - leading.length, end: childSpan.end, text: '' });
      }
    }
    if (additions.length) {
      if (span.closeStart === span.openEnd) throw new Error(uiText("自闭合元素需要 DOM 合并", "Auto-conclusion elements require DOM merge"));
      const inner = sourceXml.slice(span.openEnd, span.closeStart);
      const trailing = inner.match(/(?:\r?\n[ \t]*)$/)?.[0] || '';
      const insertAt = span.closeStart - trailing.length;
      const childIndent = indentation(span, span.children);
      const inserted = additions.map(child => `${lineEnding}${childIndent}${newMarkup(child, childIndent)}`).join('');
      edits.push({ start: insertAt, end: insertAt, text: inserted + (trailing ? '' : `${lineEnding}${childIndent.slice(0, -2)}`) });
    }
  };
  visit(source, candidate, root);
  let result = sourceXml;
  let nextStart = sourceXml.length;
  for (const edit of edits.sort((left, right) => right.start - left.start)) {
    if (edit.end > nextStart) throw new Error(uiText("XML 修改范围重叠", "XML Modified Scope Overlapping"));
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
    nextStart = edit.start;
  }
  parseDocument(result, '修改后的 System XML');
  return result;
}

function patchSystemSource(sourceXml: string, generatedXml: string): string {
  const source = parseDocument(sourceXml, '原始 System 子文件');
  const candidate = parseDocument(generatedXml, '界面生成的 System 补丁');
  try {
    return patchSystemText(sourceXml, source.documentElement, candidate.documentElement);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const blocked = new Error(uiText("无法安全定位 System XML 的最小修改，已取消保存：{0}", "Cannot safely locate the smallest modifications of System XML, unsaved: {0}", reason));
    blocked.name = 'XmlPatchUnsafeError';
    throw blocked;
  }
}

/**
 * Update an existing child XML without rebuilding it from the reduced visual
 * model. Engine/propeller edits update scalars and explicitly edited tables or
 * functions. System edits
 * apply byte-range patches to the original source, preserving unrelated
 * whitespace, comments, lookup tables and vendor fields.
 */
export function patchExistingSubfileXml(
  sourceXml: string,
  fileType: 'engine' | 'thruster' | 'system',
  params: Record<string, unknown>,
  generatedSystemXml?: string,
): string {
  if (!sourceXml.trim()) throw new Error(uiText("子文件原始 XML 为空", "Subfile Original XML is empty"));
  if (fileType === 'system') {
    if (!generatedSystemXml?.trim()) throw new Error(uiText("System XML 补丁内容为空", "System XML Patch is empty"));
    return patchSystemSource(sourceXml, generatedSystemXml);
  }
  return patchPropulsionSource(sourceXml, params);
}
