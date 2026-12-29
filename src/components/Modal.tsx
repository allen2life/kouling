import { useEffect, useId, useRef, type ReactNode } from 'react';

interface ModalProps {
  title?: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  hideHeader?: boolean;
}

export default function Modal({ title, onClose, children, wide, hideHeader }: ModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (!dialog.open) {
      try {
        dialog.showModal();
      } catch {
        // Fallback if already open
      }
    }

    const handleClose = () => {
      onCloseRef.current();
    };
    dialog.addEventListener('close', handleClose);

    // Light-dismiss fallback when native `closedby="any"` is unsupported (e.g. Safari)
    let cleanupOutside: (() => void) | undefined;
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      const onDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) {
          dialog.close();
        }
        pressedOutside = false;
      };
      dialog.addEventListener('pointerdown', onDown);
      dialog.addEventListener('pointerup', onUp);
      cleanupOutside = () => {
        dialog.removeEventListener('pointerdown', onDown);
        dialog.removeEventListener('pointerup', onUp);
      };
    }

    return () => {
      dialog.removeEventListener('close', handleClose);
      cleanupOutside?.();
      if (dialog.open) {
        dialog.close();
      }
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: 'any' } as Record<string, string>)}
      aria-labelledby={title ? titleId : undefined}
      aria-label={!title ? '弹窗' : undefined}
      className="wh-dialog"
    >
      <div
        className={`w-[min(92vw,28rem)] ${wide ? 'sm:w-[min(92vw,48rem)]' : ''} max-h-[85dvh] overflow-auto rounded-xl bg-white shadow-xl border border-gray-200`}
      >
        {!hideHeader && (
          <div className="flex items-center justify-between px-5 py-3.5 border-b border-gray-100">
            <h1 id={titleId} className="text-base font-semibold text-gray-800">
              {title || ''}
            </h1>
            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              className="min-w-[28px] min-h-[28px] inline-flex items-center justify-center rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100 text-xl leading-none"
              aria-label="关闭"
            >
              ×
            </button>
          </div>
        )}
        <div className={hideHeader ? 'p-6' : 'p-5'}>{children}</div>
      </div>
    </dialog>
  );
}
