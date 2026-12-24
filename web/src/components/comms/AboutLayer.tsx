import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { PhoneSheet } from '@/components/PhoneSheet';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { spring } from '@/lib/springs';
import { Button } from './controls';

export interface AboutLayerProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}

/** The right column over the page, where there is no room beside the conversation. On a phone it comes up from below. */
export function AboutLayer({ sheet, from, ...layer }: AboutLayerProps & { sheet: boolean; from: RefObject<HTMLElement | null> }) {
  if (!sheet) return <Drawer {...layer} />;
  return (
    <PhoneSheet {...layer} from={from}>
      {/* The lines of the panel bring their own edge, so their words start under the title */}
      <div data-about-layer="sheet" className="-mx-2">{layer.children}</div>
    </PhoneSheet>
  );
}

function Drawer({ open, title, onClose, children }: AboutLayerProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  // Rendered from the first time it opens, so the way out is animated too
  const [used, setUsed] = useState(false);
  useEffect(() => {
    if (open) setUsed(true);
  }, [open]);
  useFocusTrap(open && used, panelRef);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!used) return null;
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          key="about-layer"
          data-about-layer="drawer"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: spring.moderate.exit }}
          transition={spring.fast}
          onClick={onClose}
          className="fixed inset-0 z-50 flex justify-end bg-black/25"
        >
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-label={title}
            tabIndex={-1}
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%', transition: spring.moderate.exit }}
            transition={spring.moderate}
            onClick={(event) => event.stopPropagation()}
            className="flex h-full w-[380px] max-w-[calc(100vw-48px)] flex-col border-l border-[var(--hairline-strong)] bg-[var(--surface)] pt-[var(--edge-top,env(safe-area-inset-top))] pr-[env(safe-area-inset-right)] text-[var(--ink)] shadow-[-8px_0_32px_rgb(17_25_48/0.12)] outline-none"
          >
            <div className="flex h-[52px] shrink-0 items-center justify-between gap-2 pr-3 pl-5">
              <h2 className="min-w-0 truncate text-[16px] leading-[22px]" style={{ fontVariationSettings: '"wght" 620' }}>
                {title}
              </h2>
              <Button type="button" size="icon-compact" variant="ghost" aria-label="Close" onClick={onClose}>
                <X />
              </Button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-[max(20px,env(safe-area-inset-bottom))]">{children}</div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}
