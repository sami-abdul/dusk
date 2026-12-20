import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { QrCode, X } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { MobilePairQr } from './MobilePairQr';
import './onboarding.css';

/** The quick pairing dialog the sidebar pill opens. */
export function MobilePairDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(true, ref);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const dialog = (
    <div
      className="onb onb-modal-scrim"
      data-onb-pair-scrim
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div ref={ref} className="onb-modal" role="dialog" aria-modal="true" aria-labelledby="onb-pair-title" tabIndex={-1}>
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <h2 id="onb-pair-title" className="text-[15px] font-semibold">
            Pair {BRAND.name} Mobile
          </h2>
          <button type="button" className="onb-icon-btn" aria-label="Close" data-onb-pair-close onClick={onClose}>
            <X aria-hidden="true" />
          </button>
        </div>
        <p className="onb-note mb-3">Scan with the {BRAND.name} app. Each code works once and expires in 10 minutes.</p>
        <MobilePairQr variant="modal" />
      </div>
    </div>
  );
  return typeof document === 'undefined' ? dialog : createPortal(dialog, document.body);
}

/**
 * A quiet reminder in the sidebar footer until Dusk Mobile is paired or the operator hides it.
 * The pairing dialog makes a fresh single-use code each time it opens.
 */
export function MobilePairPill({ onDismiss }: { onDismiss: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="onb onb-pair-pill" data-onb-pair-pill>
        <button type="button" className="onb-pair-open" aria-haspopup="dialog" data-onb-pair-open onClick={() => setOpen(true)}>
          <QrCode aria-hidden="true" />
          <span className="min-w-0">
            <span className="block truncate">Pair {BRAND.name} Mobile</span>
            <span className="onb-pair-sub">Blockers reach your phone</span>
          </span>
        </button>
        <button
          type="button"
          className="onb-icon-btn"
          aria-label={`Hide the ${BRAND.name} Mobile reminder`}
          data-onb-pair-dismiss
          onClick={onDismiss}
        >
          <X aria-hidden="true" />
        </button>
      </div>
      {open && <MobilePairDialog onClose={() => setOpen(false)} />}
    </>
  );
}
