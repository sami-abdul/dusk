import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Smartphone, X } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import { PhoneCode } from '@/components/access/PhoneCode';
import { useBackLayer } from '@/hooks/useBackLayer';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import './onboarding.css';

/** Over every other layer that the back gesture closes. */
const BACK_LEVEL = 9;

/** The window with the code for a phone. The reminder opens it, and Settings. */
export function PhoneDialog({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(true, ref);
  useBackLayer(BACK_LEVEL, true, onClose);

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
          <button
            type="button"
            className="onb-icon-btn relative pointer-coarse:after:absolute pointer-coarse:after:-inset-[11px]"
            aria-label="Close"
            data-onb-phone-close
            onClick={onClose}
          >
            <X aria-hidden="true" />
          </button>
        </div>
        <PhoneCode />
      </div>
    </div>
  );
  return typeof document === 'undefined' ? dialog : createPortal(dialog, document.body);
}

/** A quiet reminder in the sidebar footer, until a phone is signed in or the person hides it. */
export function PhoneReminder({ show, onDismiss }: { show: boolean; onDismiss: () => void }) {
  const [open, setOpen] = useState(false);
  // The window says that the phone is signed in, so it stays until the person closes it.
  if (!show && !open) return null;
  return (
    <>
      <div className="onb onb-phone-pill" data-onb-phone-pill>
        <button type="button" className="onb-phone-open" aria-haspopup="dialog" data-onb-phone-open onClick={() => setOpen(true)}>
          <Smartphone aria-hidden="true" />
          <span className="min-w-0">
            <span className="block truncate">{BRAND.name} on your phone</span>
            <span className="onb-phone-sub">Scan a code to open it there</span>
          </span>
        </button>
        <button type="button" className="onb-icon-btn" aria-label="Hide this reminder" data-onb-phone-dismiss onClick={onDismiss}>
          <X aria-hidden="true" />
        </button>
      </div>
      {open && <PhoneDialog onClose={() => setOpen(false)} />}
    </>
  );
}
