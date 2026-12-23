import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Smartphone, X } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { PhoneSteps } from './PhoneSteps';
import './onboarding.css';

/** The window the reminder opens. */
export function PhoneDialog({ address, onClose }: { address: string | null; onClose: () => void }) {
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
      data-onb-phone-scrim
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div ref={ref} className="onb-modal" role="dialog" aria-modal="true" aria-labelledby="onb-phone-title" tabIndex={-1}>
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 id="onb-phone-title" className="text-[15px] font-semibold">
            {BRAND.name} on your phone
          </h2>
          <button type="button" className="onb-icon-btn" aria-label="Close" data-onb-phone-close onClick={onClose}>
            <X aria-hidden="true" />
          </button>
        </div>
        <PhoneSteps address={address} />
      </div>
    </div>
  );
  return typeof document === 'undefined' ? dialog : createPortal(dialog, document.body);
}

/** A quiet reminder in the sidebar footer, until the person hides it. */
export function PhoneReminder({ address, onDismiss }: { address: string | null; onDismiss: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="onb onb-phone-pill" data-onb-phone-pill>
        <button type="button" className="onb-phone-open" aria-haspopup="dialog" data-onb-phone-open onClick={() => setOpen(true)}>
          <Smartphone aria-hidden="true" />
          <span className="min-w-0">
            <span className="block truncate">{BRAND.name} on your phone</span>
            <span className="onb-phone-sub">Blockers reach you there</span>
          </span>
        </button>
        <button type="button" className="onb-icon-btn" aria-label="Hide this reminder" data-onb-phone-dismiss onClick={onDismiss}>
          <X aria-hidden="true" />
        </button>
      </div>
      {open && <PhoneDialog address={address} onClose={() => setOpen(false)} />}
    </>
  );
}
