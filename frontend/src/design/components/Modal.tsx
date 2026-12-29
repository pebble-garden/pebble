import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ModalLayerContext } from './modal-layer'
import { Icon } from '../icons/Icon'
import { prefersReducedMotion } from '../../ui/feedback'

export function Modal({
  title,
  children,
  close,
  className = '',
  variant = 'full',
  backLabel,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  className?: string;
  // Short tasks open as content-sized bottom sheets on phones.
  variant?: 'full' | 'sheet';
  // A deeper screen shows a labelled Back arrow instead of the × close.
  backLabel?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const latestClose = useRef(close);
  useLayoutEffect(() => { latestClose.current = close; });
  // Owners decide whether to close (a busy form may refuse). The exit motion
  // plays on an inert copy after the real dialog unmounts.
  const requestClose = useCallback(() => latestClose.current(), []);
  const drag = useRef<{ id: number; y: number; offset: number } | null>(null);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [layerBack, setLayerBack] = useState<(() => void) | null>(null);
  const layerOpener = useRef<HTMLElement | null>(null);
  const activate = useCallback((back: () => void) => {
    layerOpener.current = document.activeElement as HTMLElement | null;
    setLayerBack(() => back);
    return () => setLayerBack(null);
  }, []);
  useLayoutEffect(() => {
    if (!layerBack && layerOpener.current) { layerOpener.current.focus(); layerOpener.current = null; }
  }, [layerBack]);
  const goBack = layerBack ?? requestClose;
  const titleId = useId();
  useEffect(() => {
    const element = dialog.current!,
      opener = document.activeElement as HTMLElement | null;
    element.showModal();
    return () => {
      // StrictMode's simulated unmount keeps the node connected; only a real
      // removal leaves a copy behind to animate out.
      if (!element.isConnected && !prefersReducedMotion()) {
        const ghost = element.cloneNode(true) as HTMLDialogElement;
        const backdrop = document.createElement('div');
        ghost.removeAttribute('aria-labelledby');
        ghost.setAttribute('aria-hidden', 'true');
        ghost.inert = true;
        ghost.setAttribute('open', '');
        ghost.classList.add('modal-ghost', 'is-closing');
        backdrop.className = 'modal-ghost-backdrop';
        document.body.append(backdrop, ghost);
        window.setTimeout(() => { ghost.remove(); backdrop.remove(); }, 220);
      }
      element.close();
      opener?.focus();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className={`account-modal ${variant === 'sheet' ? 'is-sheet' : ''} ${className} ${layerBack ? 'has-modal-layer' : ''}`}
      aria-labelledby={titleId}
      onKeyDown={(event) => {
        if (event.key !== 'Tab' || (event.target as Element).closest('dialog') !== event.currentTarget) return;
        const focusable = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])'))
          .filter(element => !element.matches(':disabled') && element.getClientRects().length > 0 && element.tabIndex >= 0);
        const first = focusable[0], last = focusable.at(-1);
        if (!first || !last) { event.preventDefault(); return; }
        if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) {
          event.preventDefault(); last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault(); first.focus();
        }
      }}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        goBack();
      }}
      onClick={(event) => {
        if (event.target === dialog.current) goBack();
      }}
    >
      {variant === 'sheet' && !layerBack && <div
        className="sheet-handle"
        aria-hidden="true"
        onPointerDown={(event) => {
          if (event.pointerType === 'mouse') return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { id: event.pointerId, y: event.clientY, offset: 0 };
        }}
        onPointerMove={(event) => {
          const state = drag.current;
          if (!state || state.id !== event.pointerId || !dialog.current) return;
          state.offset = Math.max(0, event.clientY - state.y);
          dialog.current.style.transform = `translateY(${state.offset}px)`;
        }}
        onPointerUp={(event) => {
          const state = drag.current;
          drag.current = null;
          if (!state || state.id !== event.pointerId || !dialog.current) return;
          dialog.current.style.transform = '';
          if (state.offset > 90) requestClose();
        }}
        onPointerCancel={() => { drag.current = null; if (dialog.current) dialog.current.style.transform = ''; }}
      ><span/></div>}
      <header className={`row ${backLabel ? 'modal-back-header' : 'between'}`} hidden={!!layerBack}>
        {backLabel && <button className="round modal-back" onClick={requestClose} aria-label={backLabel}><Icon name="Back" /></button>}
        <h2 id={titleId}>{title}</h2>
        {!backLabel && <button className="round" onClick={requestClose} aria-label="Close">
          ×
        </button>}
      </header>
      <ModalLayerContext.Provider value={{ host, activate }}>
        <div className="modal-content" hidden={!!layerBack}>{children}</div>
        <div ref={setHost} className="modal-layer-host" hidden={!layerBack}/>
      </ModalLayerContext.Provider>
    </dialog>
  );
}
