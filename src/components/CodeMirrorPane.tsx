import { useEffect, useRef } from 'react';
import { Compartment, EditorState, Prec, type Extension } from '@codemirror/state';
import {
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  placeholder as cmPlaceholder,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, defaultHighlightStyle, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { oneDark } from '@codemirror/theme-one-dark';

export interface CodeMirrorPaneProps {
  value: string;
  lang?: string;
  readOnly?: boolean;
  lineWrapping?: boolean;
  placeholder?: string;
  maxLength?: number;
  autoFocus?: boolean;
  maxHeight?: string;
  onChange?: (value: string) => void;
  onSubmit?: () => void;
  onEscape?: () => void;
  onPasteFile?: (file: File) => void;
}

async function loadLangExtension(lang?: string): Promise<Extension> {
  switch (lang) {
    case 'cpp':
    case 'c': {
      const m = await import('@codemirror/lang-cpp');
      return m.cpp();
    }
    case 'python': {
      const m = await import('@codemirror/lang-python');
      return m.python();
    }
    case 'js': {
      const m = await import('@codemirror/lang-javascript');
      return m.javascript({ jsx: true });
    }
    case 'ts': {
      const m = await import('@codemirror/lang-javascript');
      return m.javascript({ jsx: true, typescript: true });
    }
    case 'java': {
      const m = await import('@codemirror/lang-java');
      return m.java();
    }
    case 'html': {
      const m = await import('@codemirror/lang-html');
      return m.html();
    }
    case 'css': {
      const m = await import('@codemirror/lang-css');
      return m.css();
    }
    case 'json': {
      const m = await import('@codemirror/lang-json');
      return m.json();
    }
    default:
      return [];
  }
}

export default function CodeMirrorPane({
  value,
  lang = 'cpp',
  readOnly = false,
  lineWrapping = false,
  placeholder = '',
  maxLength,
  autoFocus = false,
  maxHeight,
  onChange,
  onSubmit,
  onEscape,
  onPasteFile,
}: CodeMirrorPaneProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const langCompRef = useRef(new Compartment());
  const wrapCompRef = useRef(new Compartment());

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSubmitRef = useRef(onSubmit);
  onSubmitRef.current = onSubmit;
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;
  const onPasteFileRef = useRef(onPasteFile);
  onPasteFileRef.current = onPasteFile;
  const maxLengthRef = useRef(maxLength);
  maxLengthRef.current = maxLength;

  useEffect(() => {
    const host = containerRef.current;
    if (!host) return;

    const extensions: Extension[] = [
      lineNumbers(),
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      oneDark,
      EditorView.contentAttributes.of({
        spellcheck: 'false',
        autocorrect: 'off',
        autocapitalize: 'off',
        autocomplete: 'off',
      }),
      EditorView.theme({
        '&': {
          backgroundColor: '#282c34',
          maxHeight: maxHeight || 'none',
        },
        '.cm-scroller': {
          maxHeight: maxHeight || 'none',
        },
        '.cm-gutters': {
          backgroundColor: '#21252b',
          borderRight: '1px solid rgba(255,255,255,0.06)',
        },
      }),
      langCompRef.current.of([]),
      wrapCompRef.current.of(lineWrapping ? EditorView.lineWrapping : []),
    ];

    if (readOnly) {
      extensions.push(EditorState.readOnly.of(true), EditorView.editable.of(false));
    } else {
      extensions.push(
        history(),
        bracketMatching(),
        indentOnInput(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        Prec.highest(
          keymap.of([
            {
              key: 'Mod-Enter',
              run: () => {
                onSubmitRef.current?.();
                return true;
              },
            },
            {
              key: 'Escape',
              run: () => {
                if (onEscapeRef.current) {
                  onEscapeRef.current();
                  return true;
                }
                return false;
              },
            },
          ]),
        ),
        keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
        EditorView.domEventHandlers({
          paste: (event) => {
            const files = event.clipboardData?.files;
            if (files && files.length > 0 && onPasteFileRef.current) {
              event.preventDefault();
              onPasteFileRef.current(files[0]);
              return true;
            }
            return false;
          },
        }),
        EditorState.changeFilter.of((tr) => {
          const cap = maxLengthRef.current;
          if (cap && tr.docChanged && tr.newDoc.length > cap) {
            return false;
          }
          return true;
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current?.(update.state.doc.toString());
          }
        }),
      );
      if (placeholder) {
        extensions.push(cmPlaceholder(placeholder));
      }
    }

    const state = EditorState.create({
      doc: value,
      extensions,
    });

    const view = new EditorView({
      state,
      parent: host,
    });
    viewRef.current = view;

    if (autoFocus && !readOnly) {
      requestAnimationFrame(() => view.focus());
    }

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Only recreate editor instance if readOnly/maxHeight/placeholder structural mode changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readOnly, maxHeight, placeholder]);

  // Sync external value changes without resetting cursor
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const cur = view.state.doc.toString();
    if (cur !== value) {
      view.dispatch({
        changes: { from: 0, to: cur.length, insert: value },
      });
    }
  }, [value]);

  // Dynamically load & reconfigure language parser on demand
  useEffect(() => {
    let cancelled = false;
    void loadLangExtension(lang).then((ext) => {
      if (cancelled || !viewRef.current) return;
      viewRef.current.dispatch({
        effects: langCompRef.current.reconfigure(ext),
      });
    });
    return () => {
      cancelled = true;
    };
  }, [lang, readOnly, maxHeight, placeholder]);

  // Dynamically reconfigure line wrapping
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: wrapCompRef.current.reconfigure(lineWrapping ? EditorView.lineWrapping : []),
    });
  }, [lineWrapping]);

  return <div ref={containerRef} className="wh-cm-host w-full h-full" />;
}
