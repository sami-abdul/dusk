import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { AnimatePresence, motion, useDragControls, useReducedMotion, type PanInfo } from 'motion/react';
import { Button } from '@/components/ui/button';
import { BACK, useBackLayer } from '@/hooks/useBackLayer';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { useVisualViewport } from '@/hooks/useVisualViewport';
import { spring } from '@/lib/springs';

/** How far or how fast a finger pulls the sheet down before it closes. */
const PULL_PX = 96;
const PULL_SPEED = 480;

export interface PhoneSheetProps {
  open: boolean;
  title: string;
  /** The button that opened it. It takes the focus back, also on an iPhone, where a tap gives a button none. */
  from: RefObject<HTMLElement | null>;
  onClose: () => void;
  children: ReactNode;
}

/** A panel that comes up from below on a phone. It ends above the keyboard and the home bar. */
export function PhoneSheet({ open, title, from, onClose, children }: PhoneSheetProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);
  const drag = useDragControls();
  const still = useReducedMotion() ?? false;
  const area = useVisualViewport(open);
  useFocusTrap(open, panelRef);
  useBackLayer(BACK.menu, open, onClose);
  useEffect(() => {
    const active = document.activeElement;
    if (!open && wasOpen.current && (active === document.body || panelRef.current?.contains(active))) from.current?.focus({ preventScroll: true });
    wasOpen.current = open;
  }, [open, from]);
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

  if (typeof document === 'undefined') return null;
  const away = still ? { opacity: 0 } : { y: '100%' };
  const here = still ? { opacity: 1 } : { y: 0 };
  const onDragEnd = (_: unknown, info: PanInfo) => {
    if (info.offset.y > PULL_PX || info.velocity.y > PULL_SPEED) onClose();
  };

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          key="sheet"
          data-phone-sheet
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: spring.moderate.exit }}
          transition={spring.fast}
          onClick={onClose}
          style={area ? { top: area.top, height: area.height } : undefined}
          className="fixed inset-x-0 top-0 z-50 flex h-dvh flex-col justify-end bg-black/25"
        >
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-label={title}
            tabIndex={-1}
            initial={away}
            animate={here}
            exit={{ ...away, transition: spring.moderate.exit }}
            transition={spring.moderate}
            onClick={(event) => event.stopPropagation()}
            drag="y"
            dragControls={drag}
            dragListener={false}
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0, bottom: 1 }}
            dragMomentum={false}
            onDragEnd={onDragEnd}
            className="mx-auto flex max-h-[88%] w-full max-w-[560px] flex-col rounded-t-[22px] bg-[var(--surface)] text-[var(--ink)] shadow-[0_-8px_32px_rgb(17_25_48/0.16)] outline-none"
          >
            <div onPointerDown={(event) => drag.start(event)} className="shrink-0 cursor-grab touch-none active:cursor-grabbing">
              <span aria-hidden className="mx-auto mt-2 block h-1 w-9 rounded-full bg-[var(--hairline-strong)]" />
              <div className="flex items-start justify-between gap-2 py-1 pr-1.5 pl-5">
                <h2 className="line-clamp-3 min-w-0 pt-2.5 text-[16px] leading-[22px]" style={{ fontVariationSettings: '"wght" 620' }}>
                  {title}
                </h2>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label="Close"
                  className="size-11 shrink-0"
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={onClose}
                >
                  <X />
                </Button>
              </div>
            </div>
            <div className="min-h-0 overflow-y-auto overscroll-contain px-5 pb-[max(16px,env(safe-area-inset-bottom))]">{children}</div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}
