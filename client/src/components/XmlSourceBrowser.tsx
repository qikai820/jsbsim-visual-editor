import { uiText } from '../i18n';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { compareXmlContent, xmlContentEqual } from '../utils/xmlContentEqual';
import { changedParts, diffText, type DiffKind, type DiffRow } from '../utils/textDiff';
import type { PullChange } from '../utils/modelPull';
import { isEditorLayoutPath } from '../utils/editorLayout';

export interface XmlSourceDocument {
  path: string;
  content: string;
  category?: string;
  dirty?: boolean;
  pullChange?: PullChange;
}

interface XmlSourceBrowserProps {
  documents: XmlSourceDocument[];
  initialPath?: string;
  loadRemoteContent?: (path: string) => Promise<string | null>;
  remoteContents?: Record<string, string | null>;
  title?: string;
  subtitle?: string;
  footer?: ReactNode;
  comparisonDirection?: 'push' | 'pull' | 'restore';
  onClose: () => void;
}

function fileName(path: string): string {
  return path.split('/').pop() || path;
}

function formatJson(text: string): string {
  try { return JSON.stringify(JSON.parse(text), null, 2) + '\n'; }
  catch { return text; }
}

type DisplayRow = { row: DiffRow; index: number } | { skipped: number; index: number };

function visibleDiffRows(rows: DiffRow[], changeStarts: number[], expanded: boolean): DisplayRow[] {
  if (expanded || !changeStarts.length) return rows.map((row, index) => ({ row, index }));
  const visible = new Set<number>();
  rows.forEach((row, index) => {
    if (!row.changed) return;
    for (let context = Math.max(0, index - 3); context <= Math.min(rows.length - 1, index + 3); context += 1) {
      visible.add(context);
    }
  });
  const result: DisplayRow[] = [];
  for (let index = 0; index < rows.length;) {
    if (visible.has(index)) {
      result.push({ row: rows[index], index });
      index += 1;
    } else {
      const start = index;
      while (index < rows.length && !visible.has(index)) index += 1;
      result.push({ skipped: index - start, index: start });
    }
  }
  return result;
}

export default function XmlSourceBrowser({ documents, initialPath, loadRemoteContent, remoteContents, title, subtitle, footer, comparisonDirection = 'push', onClose }: XmlSourceBrowserProps) {
  const restoring = comparisonDirection === 'restore';
  const pulling = comparisonDirection === 'pull';
  const pullLabels: Record<PullChange, string> = { added: uiText("上位机将新增", "Will Add Locally"), modified: uiText("上位机将覆盖", "Will Replace Locally"), removed: uiText("上位机将移除", "Will Remove Locally"), text: uiText("仅文本变化", "Text-Only Changes"), same: uiText("内容完全一致", "Identical") };
  const normalized = useMemo(() => {
    const unique = new Map<string, XmlSourceDocument>();
    documents.forEach(document => {
      const path = String(document.path || '').replace(/^\/+/, '');
      if (path && !unique.has(path)) unique.set(path, { ...document, path });
    });
    return [...unique.values()].sort((a, b) => {
      if (a.category === 'main') return -1;
      if (b.category === 'main') return 1;
      return a.path.localeCompare(b.path);
    });
  }, [documents]);

  const [selectedPath, setSelectedPath] = useState(initialPath || normalized[0]?.path || '');
  const [filter, setFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [copied, setCopied] = useState(false);
  const [remoteContent, setRemoteContent] = useState<Record<string, string | null>>(remoteContents || {});
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [remoteError, setRemoteError] = useState('');
  const [viewMode, setViewMode] = useState<'source' | 'split' | 'unified'>('split');
  const [comparisonMode, setComparisonMode] = useState<'semantic' | 'text'>(restoring ? 'text' : 'semantic');
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const [showWhitespace, setShowWhitespace] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [activeChange, setActiveChange] = useState(0);
  const diffScrollRef = useRef<HTMLDivElement>(null);
  const autoReadPaths = useRef(new Set<string>());
  const selected = normalized.find(document => document.path === selectedPath) || normalized[0];
  const visible = normalized.filter(document =>
    `${document.path} ${document.category || ''}`.toLowerCase().includes(filter.trim().toLowerCase())
  );

  const copySource = async () => {
    if (!selected) return;
    try {
      await navigator.clipboard.writeText(selected.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  const isLayout = selected ? isEditorLayoutPath(selected.path) : false;
  const rawContent = selected?.content || '';
  const rawRemote = selected ? remoteContent[selected.path] : undefined;
  const content = useMemo(() => isLayout ? formatJson(rawContent) : rawContent, [isLayout, rawContent]);
  const remote = useMemo(() => isLayout && typeof rawRemote === 'string' ? formatJson(rawRemote) : rawRemote, [isLayout, rawRemote]);
  const sourceMatch = sourceFilter.trim() && content.toLowerCase().includes(sourceFilter.trim().toLowerCase());

  useEffect(() => {
    setRemoteError('');
    setExpanded(false);
    setActiveChange(0);
    if (pulling) setComparisonMode(selected?.pullChange === 'text' ? 'text' : 'semantic');
  }, [selected?.path]);

  const openRemote = async () => {
    if (!selected || !loadRemoteContent) return;
    setRemoteLoading(true);
    setRemoteError('');
    try {
      const next = await loadRemoteContent(selected.path);
      setRemoteContent(current => ({ ...current, [selected.path]: next }));
      setViewMode(current => current === 'source' ? 'split' : current);
    } catch (error: any) {
      setRemoteError(error?.message || uiText("无法读取仿真机文件", "Could not read machine file"));
    } finally {
      setRemoteLoading(false);
    }
  };
  useEffect(() => {
    if (loadRemoteContent && selected && remoteContent[selected.path] === undefined && !autoReadPaths.current.has(selected.path)) {
      autoReadPaths.current.add(selected.path);
      void openRemote();
    }
  }, [selected?.path, loadRemoteContent]);
  const isXml = !selected?.path.toLowerCase().endsWith('.json');
  const missingSide = selected?.pullChange === 'removed' || selected?.pullChange === 'added' || (restoring && !content);
  const comparison = useMemo(() => isXml && !missingSide && typeof remote === 'string' ? compareXmlContent(remote, content) : null, [isXml, content, remote, missingSide]);
  const sameXml = comparison?.equal || false;
  const semantic = comparisonMode === 'semantic' && !!comparison && !comparison.error;
  const diff = useMemo(() => remote === undefined ? null : semantic
    ? diffText(comparison!.left!.xml, comparison!.right!.xml)
    : diffText(remote || '', content, ignoreWhitespace), [content, remote, ignoreWhitespace, semantic, comparison]);
  const displayRows = useMemo(() => diff ? visibleDiffRows(diff.rows, diff.changeStarts, expanded) : [], [diff, expanded]);
  const jumpToChange = (direction: number) => {
    if (!diff?.changeStarts.length) return;
    const next = (activeChange + direction + diff.changeStarts.length) % diff.changeStarts.length;
    setActiveChange(next);
    const target = diff.changeStarts[next];
    requestAnimationFrame(() => diffScrollRef.current?.querySelector(`[data-diff-row="${target}"]`)?.scrollIntoView({ block: 'center' }));
  };
  const showText = (text: string) => showWhitespace ? text.replace(/ /g, '·').replace(/\t/g, '→\u00a0\u00a0') : text;
  const renderCode = (text: string, counterpart: string | undefined, kind: DiffKind) => {
    if (counterpart === undefined || kind === 'same' || kind === 'empty' || !semantic && ignoreWhitespace) return showText(text) || ' ';
    const [prefix, changed, counterpartChanged, suffix] = changedParts(text, counterpart);
    return <>{showText(prefix)}<mark>{showText(changed || (counterpartChanged ? ' ' : ''))}</mark>{showText(suffix)}</>;
  };
  const renderSide = (text: string, number: number | null, kind: DiffKind, counterpart?: string, marker?: string, rightNumber?: number | null) => (
    <div className={`xml-git-side ${kind}`}>
      <span className="xml-git-number">{number ?? ''}</span>
      {rightNumber !== undefined && <span className="xml-git-number">{rightNumber ?? ''}</span>}
      <span className="xml-git-marker">{marker || ''}</span>
      <code>{kind === 'empty' ? ' ' : renderCode(text, counterpart, kind)}</code>
    </div>
  );

  return (
    <div className="xml-source-overlay" role="dialog" aria-label={pulling ? uiText("拉取模型差异对比", "Draw model differences") : uiText("XML 源码浏览器", "XML Source Browser")}
      onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') onClose(); }}
      onPointerDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="xml-source-browser" onClick={event => event.stopPropagation()}>
        <header className="xml-source-header">
          <div>
            <strong>{title || uiText("🧾 XML 源码浏览器", "XML Source Browser")}</strong>
            <small>{subtitle || uiText("{0} 个文件 · 显示当前编辑结果", "{0} files Show current edit results", normalized.length)}</small>
          </div>
          <div className="xml-source-actions">
            {loadRemoteContent && <button className="xml-source-review-button" onClick={() => void openRemote()} disabled={!selected || remoteLoading}>{remoteLoading ? uiText("⏳ 读取仿真机…", "Read the simulator...") : remote === null ? uiText("＋ 仿真机待创建", "+ Simulator to be created") : remote !== undefined ? uiText("✓ 已读取仿真机", "Loaded from Simulator") : uiText("⇄ 对比仿真机", "♪ A comparison machine ♪")}</button>}
            <button onClick={() => void copySource()} disabled={!selected || selected.pullChange === 'removed'}>{copied ? uiText("✓ 已复制", "Copied") : uiText("📋 复制源码", "Copy Source")}</button>
            <button onClick={onClose} aria-label={uiText("关闭 XML 源码浏览器", "Close XML Source Browser")}>×</button>
          </div>
        </header>
        <div className="xml-source-body">
          <aside className="xml-source-files">
            <label className="xml-source-search">🔎 <input value={filter} onChange={event => setFilter(event.target.value)} placeholder={uiText("搜索文件路径", "Search File Path")} /></label>
            <div className="xml-source-file-count">{uiText("显示 ", "Show ")}{visible.length} / {normalized.length}</div>
            <div className="xml-source-file-list">
              {visible.map(document => (
                <button key={document.path} className={document.path === selected?.path ? 'selected' : ''} onClick={() => setSelectedPath(document.path)}>
                  <span>{document.category === 'main' ? '📄' : '🔗'}</span>
                  <span><strong>{fileName(document.path)}</strong><small>{document.path}{restoring ? ` · ${document.category}` : pulling && document.pullChange ? ` · ${pullLabels[document.pullChange]}` : remoteContent[document.path] === null ? uiText(" · 仿真机待创建", " :: simulator to be created") : typeof remoteContent[document.path] === 'string' && xmlContentEqual(document.content, remoteContent[document.path]!) ? uiText(" · XML 内容一致", " XML Consistency") : document.dirty ? uiText(" · 待同步", " :: To be synchronized") : ''}</small></span>
                </button>
              ))}
              {!visible.length && <div className="xml-source-empty">{uiText("没有匹配的 XML 文件", "No XML file matching")}</div>}
            </div>
          </aside>
          <main className="xml-source-content">
            <div className="xml-source-content-head">
              <strong>{selected?.path || uiText("暂无 XML 文件", "XML file not available")}</strong>
              {restoring ? <span>{selected?.category}</span> : pulling && selected?.pullChange ? <span className={selected.pullChange === 'same' ? 'found' : 'not-found'}>{pullLabels[selected.pullChange]}</span> : typeof remote === 'string' && <span className={sameXml || !isXml && content === remote ? 'found' : 'not-found'}>{comparison?.error ? uiText("XML 无法解析", "XML Unable to parse") : sameXml ? content === remote ? uiText("内容完全一致", "It's exactly the same.") : uiText("模型语义一致，无需同步", "Model semantics are consistent, no synchronization is required") : isXml ? uiText("模型语义不同", "Model semantics differ") : content === remote ? uiText("内容完全一致", "It's exactly the same.") : uiText("内容不同", "It's different.")}</span>}
              <label>{uiText("查找 ", "Find")}<input value={sourceFilter} onChange={event => setSourceFilter(event.target.value)} placeholder={uiText("源码内搜索", "Search in source code")} /></label>
              {sourceFilter && <span className={sourceMatch ? 'found' : 'not-found'}>{sourceMatch ? uiText("已找到", "Found") : uiText("未找到", "Not found")}</span>}
              {(loadRemoteContent || remoteContents) && <div className="xml-git-view-switch" role="group" aria-label={uiText("对比显示方式", "Contrast Display")}>
                <button className={viewMode === 'source' ? 'active' : ''} onClick={() => setViewMode('source')}>{uiText("源码", "Source")}</button>
                <button className={viewMode === 'split' ? 'active' : ''} onClick={() => setViewMode('split')} disabled={remote === undefined}>{uiText("双栏", "Double Bar")}</button>
                <button className={viewMode === 'unified' ? 'active' : ''} onClick={() => setViewMode('unified')} disabled={remote === undefined}>{uiText("单栏", "Columns")}</button>
              </div>}
            </div>
            {selected ? (
              <>
                {remoteError && <div className="xml-source-remote-error">{uiText("仿真机读取失败：", "Could not read from the simulator: ")}{remoteError}</div>}
                {comparison?.error && <div className="xml-source-remote-error" role="alert">{comparison.error}。{restoring ? uiText("左侧为仿真机，右侧为历史版本", "On the left is a simulator, on the right is an historical version.") : pulling ? uiText("左侧为上位机，右侧为本次拉取版本", "The left is the desktop app, and the right is the draw for this one.") : uiText("左侧为仿真机，右侧为本机", "On the left is the simulator, on the right is the machine.")}{uiText("；当前显示原始文本差异。", " ; current displays original text differences.")}</div>}
                {remote === null && <div className="xml-source-remote-pending">{restoring ? uiText("仿真机当前缺少此文件，确认恢复后将创建。", "The simulator is currently missing and will be created once it is restored.") : pulling ? uiText("上位机当前模型中没有此文件；确认覆盖后将加入。", "This document is not available in the current machine model; it will be added after confirmation of coverage.") : uiText("仿真机上尚无此 XML；确认上传后将创建。", "This XML is not available on the simulator; it will be created after uploading confirmed.")}</div>}
                {selected.pullChange === 'removed' && <div className="xml-source-remote-pending">{uiText("此文件仅存在于上位机当前模型中；确认覆盖后将从当前工程移除。", "This document exists only in the current model of the top machine; it will be removed from the current project after confirmation of coverage.")}</div>}
                {viewMode !== 'source' && diff ? <>
                  <div className="xml-git-toolbar">
                    <span className="xml-git-counts"><b className="removed">−{diff.deletions}</b><b className="added">+{diff.additions}</b><span>{diff.changeStarts.length}{uiText(" 处", " Location ")}{semantic ? uiText("模型", "Model") : uiText("文本", "Text")}{uiText("差异", " Variance")}</span></span>
                    {comparison && !comparison.error && <label>{uiText("比较 ", "Comparison ")}<select aria-label={uiText("差异比较规则", "Rule for comparison of differences")} value={comparisonMode} onChange={event => { setComparisonMode(event.target.value as 'semantic' | 'text'); setActiveChange(0); }}><option value="semantic">{uiText("模型语义", "Model syntax")}</option><option value="text">{uiText("原始文本", "Original text")}</option></select></label>}
                    {semantic && <span className="xml-git-note">{uiText("已忽略排版和等值数值表示 · 规范化行号", "The layout and equivalence values are ignored.")}</span>}
                    {comparison?.commentsDiffer && <span className="xml-git-note">{uiText("注释有变化，可切换原始文本查看", "Changes in the notes, toggle original text view")}</span>}
                    {diff.finalNewlineDiffers && <span className="xml-git-note">{uiText("文件末尾换行不同", "Line break at end of file")}</span>}
                    {diff.lineEndingDiffers && <span className="xml-git-note">{uiText("换行格式不同（CRLF/LF）", "Line Breaking Format Different (CRLF/LF)")}</span>}
                    {diff.approximate && <span className="xml-git-note">{uiText("文件较大，按行近似对齐", "Bigger file, line-like")}</span>}
                    {!semantic && <label><input type="checkbox" checked={ignoreWhitespace} onChange={event => { setIgnoreWhitespace(event.target.checked); setActiveChange(0); }} />{uiText("忽略空白", "Ignore Space")}</label>}
                    <label><input type="checkbox" checked={showWhitespace} onChange={event => setShowWhitespace(event.target.checked)} />{uiText("显示空白", "Show spaces")}</label>
                    <button onClick={() => setExpanded(value => !value)} disabled={!diff.changeStarts.length}>{expanded ? uiText("收起未改动行", "Unchanged Lines") : uiText("展开全部", "Expand All")}</button>
                    <div className="xml-git-nav"><button onClick={() => jumpToChange(-1)} disabled={!diff.changeStarts.length} aria-label={uiText("上一处差异", "Previous Difference")}>↑</button><span>{diff.changeStarts.length ? `${activeChange + 1} / ${diff.changeStarts.length}` : '0 / 0'}</span><button onClick={() => jumpToChange(1)} disabled={!diff.changeStarts.length} aria-label={uiText("下一处差异", "Next difference")}>↓</button></div>
                  </div>
                  <div className={`xml-git-scroll ${viewMode}`} ref={diffScrollRef} tabIndex={0} aria-label={uiText("{0} 差异", "{0} Variance", selected.path)}>
                    {viewMode === 'split' && <div className="xml-git-pane-head"><span>{pulling ? uiText("上位机当前版本", "Current version of the upboard machine") : uiText("仿真机版本", "Simulator Version")}（{semantic ? uiText("语义规范化", "Semantic Normalization") : pulling ? uiText("覆盖前", "Overwrite Before") : uiText("保存前", "Before saving")}）</span><span>{restoring ? uiText("历史版本", "History Version") : pulling ? uiText("仿真机拉取版本", "Simulator Pull Version") : uiText("本机版本", "This machine version")}（{semantic ? uiText("语义规范化", "Semantic Normalization") : restoring ? uiText("待恢复", "To be restored") : pulling ? uiText("待应用", "To be applied") : uiText("待保存", "To Save")}）</span></div>}
                    {displayRows.map(item => 'skipped' in item ? (
                      <button className="xml-git-skipped" key={`skip-${item.index}`} onClick={() => setExpanded(true)}>··· {item.skipped}{uiText(" 行未改动，点击展开 ···", " Lines unaltered, click in motion...")}</button>
                    ) : viewMode === 'split' ? (
                      <div className={`xml-git-row ${item.row.changed ? 'has-change' : ''}`} data-diff-row={item.index} key={item.index}>
                        {renderSide(item.row.left.text, item.row.left.number, item.row.left.kind, item.row.right.number === null ? undefined : item.row.right.text, item.row.left.kind === 'empty' ? '' : item.row.changed ? '−' : '')}
                        {renderSide(item.row.right.text, item.row.right.number, item.row.right.kind, item.row.left.number === null ? undefined : item.row.left.text, item.row.right.kind === 'empty' ? '' : item.row.changed ? '+' : '')}
                      </div>
                    ) : (
                      <div className="xml-git-unified-row" data-diff-row={item.index} key={item.index}>
                        {item.row.changed ? <>
                          {item.row.left.number !== null && renderSide(item.row.left.text, item.row.left.number, 'removed', item.row.right.number === null ? undefined : item.row.right.text, '−', null)}
                          {item.row.right.number !== null && renderSide(item.row.right.text, null, 'added', item.row.left.number === null ? undefined : item.row.left.text, '+', item.row.right.number)}
                        </> : renderSide(item.row.left.text, item.row.left.number, 'same', undefined, ' ', item.row.right.number)}
                      </div>
                    ))}
                    {!diff.changeStarts.length && <div className="xml-git-empty">{semantic ? uiText("模型语义一致，真实变更为 0{0}。可切换原始文本查看排版、数值表示和注释差异。", "The model is semantic, with a real change to 0,{0}. Toggle the original text to see variations in layout, numerical expression and comment.", pulling ? '' : uiText("，无需同步", ", no sync")) : ignoreWhitespace ? uiText("忽略空白后没有文本差异", "There is no text difference after ignoring the blanks") : uiText("两个文件的文本完全一致", "The texts of the two documents are identical.")}</div>}
                  </div>
                </> : <pre className="xml-source-code" tabIndex={0} aria-label={uiText("{0} 源码", "{0} Source Code", selected.path)}>
                  {content.split('\n').map((line, index) => <span className="xml-source-line" key={index}><i>{String(index + 1).padStart(5, ' ')}</i><code>{line || ' '}</code></span>)}
                </pre>}
              </>
            ) : <div className="xml-source-empty">{uiText("当前工程没有可浏览的 XML 源码", "No XML source code available for the current project")}</div>}
          </main>
        </div>
        {footer}
      </section>
    </div>
  );
}
