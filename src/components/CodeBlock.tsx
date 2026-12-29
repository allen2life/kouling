import { Suspense, lazy, useState } from 'react';
import { getCodeLangLabel } from '../codeLangs';

const LazyCodeMirrorPane = lazy(() => import('./CodeMirrorPane'));

export default function CodeBlock({ code, lang }: { code: string; lang?: string }) {
  const [lineWrap, setLineWrap] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : true,
  );

  return (
    <div className="rounded-lg overflow-hidden border border-gray-800/80 bg-[#282c34]">
      <div className="flex items-center justify-between px-3 py-1.5 bg-[#21252b] border-b border-white/10 text-xs text-gray-300">
        <span className="font-mono text-[11px] uppercase tracking-wide text-gray-400">
          {getCodeLangLabel(lang)}
        </span>
        <button
          type="button"
          onClick={() => setLineWrap((v) => !v)}
          className="text-[11px] px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-gray-200 transition-colors"
          title={lineWrap ? '切换为横向滚动' : '切换为自动换行'}
        >
          {lineWrap ? '自动换行: 开' : '自动换行: 关'}
        </button>
      </div>
      <Suspense
        fallback={
          <pre className="p-3 overflow-x-auto text-[14px] leading-relaxed font-mono text-gray-200 bg-[#282c34] m-0">
            <code>{code}</code>
          </pre>
        }
      >
        <LazyCodeMirrorPane
          value={code}
          lang={lang || 'plain'}
          readOnly
          lineWrapping={lineWrap}
          maxHeight="460px"
        />
      </Suspense>
    </div>
  );
}
