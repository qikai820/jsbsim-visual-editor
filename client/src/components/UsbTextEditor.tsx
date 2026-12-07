import { uiText } from '../i18n';
import { useEffect, useRef, useState } from 'react';
import { basicSetup } from 'codemirror';
import { EditorView } from '@codemirror/view';
import { Compartment } from '@codemirror/state';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { xml } from '@codemirror/lang-xml';
import { json } from '@codemirror/lang-json';
import { tags } from '@lezer/highlight';
import { useAppTheme } from '../utils/appTheme';
import SignalPathInput from './SignalPathInput';

const darkHighlighting = syntaxHighlighting(HighlightStyle.define([
  { tag: [tags.tagName, tags.attributeName, tags.propertyName], color: 'var(--theme-info)' },
  { tag: [tags.string, tags.attributeValue], color: 'var(--theme-positive)' },
  { tag: [tags.number, tags.bool, tags.null], color: 'var(--theme-warning)' },
  { tag: tags.comment, color: 'var(--theme-muted)' },
  { tag: tags.invalid, color: 'var(--theme-error)' },
]));

function languageFor(path: string) {
  const suffix = path.split('.').pop()?.toLowerCase();
  if (suffix === 'xml' || suffix === 'svg') return xml();
  if (suffix === 'json') return json();
  return [];
}

export default function UsbTextEditor({ path, content, onChange }: {
  path: string;
  content: string;
  onChange: (content: string) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const [highlighting] = useState(() => new Compartment());
  const theme = useAppTheme();
  const [signal, setSignal] = useState('');
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!container.current) return;
    const view = new EditorView({
      parent: container.current,
      doc: content,
      extensions: [
        basicSetup,
        languageFor(path),
        highlighting.of([]),
        EditorView.lineWrapping,
        EditorView.updateListener.of(update => {
          if (update.docChanged) onChangeRef.current(update.state.doc.toString());
        }),
      ],
    });
    editor.current = view;
    view.focus();
    return () => { editor.current = null; view.destroy(); };
  // This component is remounted for each opened file; document edits stay in CodeMirror.
  }, []);

  useEffect(() => {
    editor.current?.dispatch({ effects: highlighting.reconfigure(theme === 'dark' ? darkHighlighting : []) });
  }, [highlighting, theme]);

  return <>
    {path.toLowerCase().endsWith('.xml') && <div className="usb-fm-signal-insert">
      <span>{uiText("信号路径", "Signal Path")}</span>
      <SignalPathInput value={signal} onChange={setSignal} placeholder={uiText("从全局索引选择", "Select from a global index")} />
      <button type="button" disabled={!signal.trim()} onClick={() => {
        const view = editor.current;
        if (!view) return;
        const { from, to } = view.state.selection.main;
        view.dispatch({ changes: { from, to, insert: signal.trim() }, selection: { anchor: from + signal.trim().length } });
        view.focus();
      }}>{uiText("插入", "Insert")}</button>
    </div>}
    <div className="usb-fm-code-editor" ref={container} />
  </>;
}
