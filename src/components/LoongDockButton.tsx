declare global {
  interface Window {
    LoongDock?: {
      toggle?: (options?: { placement?: 'top' | 'bottom' }) => Promise<void> | void;
      open?: (options?: { placement?: 'top' | 'bottom' }) => Promise<void> | void;
      close?: () => void;
    };
  }
}

interface LoongDockButtonProps {
  compact?: boolean;
}

export default function LoongDockButton({ compact = false }: LoongDockButtonProps) {
  const handleClick = () => {
    if (typeof window.LoongDock?.toggle === 'function') {
      void window.LoongDock.toggle({ placement: 'top' });
      return;
    }
    window.open('https://loongclan.xyz/zh/', '_blank', 'noopener,noreferrer');
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      className={
        compact
          ? 'shrink-0 inline-flex items-center gap-1 px-2 sm:px-2.5 py-1.5 rounded-full bg-gray-100 hover:bg-gray-200/80 border border-gray-200 text-gray-700 text-xs font-medium transition-colors'
          : 'shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full bg-gray-100 hover:bg-gray-200/80 border border-gray-200 text-gray-700 text-xs sm:text-sm font-medium transition-colors'
      }
      title="龙族应用矩阵"
      aria-label="打开龙族应用矩阵"
    >
      <svg
        className="w-3.5 h-3.5 shrink-0 text-primary"
        viewBox="0 0 16 16"
        fill="currentColor"
        aria-hidden="true"
      >
        <rect x="1.5" y="1.5" width="5" height="5" rx="1.2" />
        <rect x="9.5" y="1.5" width="5" height="5" rx="1.2" />
        <rect x="1.5" y="9.5" width="5" height="5" rx="1.2" />
        <rect x="9.5" y="9.5" width="5" height="5" rx="1.2" />
      </svg>
      <span className={compact ? 'hidden sm:inline' : ''}>龙族</span>
    </button>
  );
}
