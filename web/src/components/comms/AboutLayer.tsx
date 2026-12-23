import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { AnimatePresence, motion, useDragControls, type PanInfo } from 'motion/react';
import { Button } from '@/components/ui/button';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { spring } from '@/lib/springs';
import { cn } from '@/lib/utils';

/** How far or how fast a finger pulls the sheet down before it closes. */
const PULL_PX = 96;
const PULL_SPEED = 480;

export interface AboutLayerProps {
  open: boolean;
  /** On a phone the panel comes up from below. Elsewhere it slides in from the right. */
  sheet: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}

/** The right column over the page, where there is no room beside the conversation. */
export function AboutLayer({ open, sheet, title, onClose, children }: AboutLayerProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const drag = useDragControls();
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
  const away = sheet ? { y: '100%' } : { x: '100%' };
  const here = sheet ? { y: 0 } : { x: 0 };
  const onDragEnd = (_: unknown, info: PanInfo) => {
    if (info.offset.y > PULL_PX || info.velocity.y > PULL_SPEED) onClose();
  };

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          key="about-layer"
          data-about-layer={sheet ? 'sheet' : 'drawer'}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: spring.moderate.exit }}
          transition={spring.fast}
          onClick={onClose}
          className={cn('fixed inset-0 z-50 flex bg-black/25', sheet ? 'flex-col justify-end' : 'justify-end')}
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
            {...(sheet
              ? {
                  drag: 'y' as const,
                  dragControls: drag,
                  dragListener: false,
                  dragConstraints: { top: 0, bottom: 0 },
                  dragElastic: { top: 0, bottom: 1 },
                  dragMomentum: false,
                  onDragEnd,
                }
              : {})}
            className={cn(
              'flex flex-col bg-[var(--surface)] text-[var(--ink)] outline-none',
              sheet
                ? 'max-h-[85dvh] w-full rounded-t-[22px] shadow-[0_-8px_32px_rgb(17_25_48/0.16)]'
                : 'h-full w-[380px] max-w-[calc(100vw-48px)] border-l border-[var(--hairline-strong)] shadow-[-8px_0_32px_rgb(17_25_48/0.12)]'
            )}
          >
            <div
              data-about-handle={sheet || undefined}
              onPointerDown={sheet ? (event) => drag.start(event) : undefined}
              className={cn('shrink-0', sheet && 'cursor-grab touch-none active:cursor-grabbing')}
            >
              {sheet && <span aria-hidden className="mx-auto mt-2 block h-1 w-9 rounded-full bg-[var(--hairline-strong)]" />}
              <div className={cn('flex items-center justify-between gap-2', sheet ? 'py-1.5 pr-2 pl-5' : 'h-[52px] pr-3 pl-5')}>
                <h2 className="min-w-0 truncate text-[16px] leading-[22px]" style={{ fontVariationSettings: '"wght" 620' }}>
                  {title}
                </h2>
                <Button
                  type="button"
                  size={sheet ? 'icon' : 'icon-compact'}
                  variant="ghost"
                  aria-label="Close"
                  data-close-about
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={onClose}
                >
                  <X />
                </Button>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-[max(20px,env(safe-area-inset-bottom))]">{children}</div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}
