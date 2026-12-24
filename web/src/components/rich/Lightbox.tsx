import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'motion/react';
import { ChevronLeft, ChevronRight, ExternalLink, ImageOff, Maximize, Minus, Plus, RotateCw, X } from 'lucide-react';
import { InlineMediaSkeleton, LoadingSpinner } from '@/components/LoadingSkeleton';
import { Button } from '@/components/ui/button';
import { BACK, useBackLayer } from '@/hooks/useBackLayer';
import { useAgainWhenBack } from '@/lib/away';
import { spring } from '@/lib/springs';
import { cn } from '@/lib/utils';
import { follow, grip, swiped, type Point, type View } from './fingers';

export interface LightboxImage {
  src: string;
  name: string;
  alt: string;
}

const FIT: View = { scale: 1, x: 0, y: 0 };
const ZOOM_STEP = 1.25;

const FOCUSABLE = 'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

/**
 * A full-screen image viewer. Fits the image on open, zooms and pans with springs, and steps
 * through the other images of the same message. Keys: left and right move between images,
 * 0 fits, 1 shows actual size, plus and minus zoom, Esc closes. Two fingers zoom. One moves a zoomed
 * image, and on a fitted one a swipe goes to the next image, or closes when it goes down.
 */
export default function Lightbox({
  images,
  index,
  onIndexChange,
  onClose,
}: {
  images: LightboxImage[];
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
}) {
  const safeIndex = Math.min(Math.max(index, 0), images.length - 1);
  const image = images[safeIndex];
  const many = images.length > 1;

  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<View>(FIT);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ id: number; startX: number; startY: number; x: number; y: number; moved: boolean } | null>(
    null
  );
  /** The fingers on the stage by pointer, how they and the image stood when the last one came or went, and how it stands now. */
  const touch = useRef({ fingers: new Map<number, Point>(), from: { x: 0, y: 0, apart: 1 }, before: FIT, now: FIT, moved: false, two: false });

  // How much of its natural size the image shows at when fitted. Never above 1: a small image
  // is not blown up to fill the screen.
  const fit = natural && stage.w > 0 ? Math.min(1, stage.w / natural.w, stage.h / natural.h) : 1;
  const shownW = natural ? natural.w * fit : 0;
  const shownH = natural ? natural.h * fit : 0;
  const actualScale = 1 / fit;
  const maxScale = Math.max(8, actualScale * 4);

  const clamp = useCallback(
    (next: View): View => {
      const scale = Math.min(Math.max(next.scale, 1), maxScale);
      const maxX = Math.max(0, (shownW * scale - stage.w) / 2);
      const maxY = Math.max(0, (shownH * scale - stage.h) / 2);
      return {
        scale,
        x: Math.min(Math.max(next.x, -maxX), maxX),
        y: Math.min(Math.max(next.y, -maxY), maxY),
      };
    },
    [maxScale, shownW, shownH, stage.w, stage.h]
  );

  const zoomTo = useCallback(
    (scale: number) =>
      setView((current) => {
        const ratio = scale / current.scale;
        return clamp({ scale, x: current.x * ratio, y: current.y * ratio });
      }),
    [clamp]
  );
  const zoomBy = useCallback(
    (factor: number) =>
      setView((current) => {
        const scale = Math.min(Math.max(current.scale * factor, 1), maxScale);
        const ratio = scale / current.scale;
        return clamp({ scale, x: current.x * ratio, y: current.y * ratio });
      }),
    [clamp, maxScale]
  );
  const step = useCallback(
    (delta: number) => {
      if (!many) return;
      onIndexChange((safeIndex + delta + images.length) % images.length);
    },
    [many, onIndexChange, safeIndex, images.length]
  );

  const finger = (e: PointerEvent<HTMLElement>): Point => {
    const box = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - box.left - box.width / 2, y: e.clientY - box.top - box.height / 2 };
  };
  /** A finger came or went. The others go on from where the image stands now. */
  const regrip = () => {
    const t = touch.current;
    if (t.fingers.size) t.from = grip(t.fingers.values());
    t.before = t.now;
  };
  const touchDown = (e: PointerEvent<HTMLElement>) => {
    const t = touch.current;
    if (e.pointerType !== 'touch') t.moved = false;
    if (e.pointerType !== 'touch' || !natural || t.fingers.size === 2 || (e.target as Element).closest('button')) return;
    drag.current = null;
    if (t.fingers.size === 0) Object.assign(t, { now: view, moved: false, two: false });
    t.fingers.set(e.pointerId, finger(e));
    if (t.fingers.size === 2) t.moved = t.two = true;
    regrip();
  };
  const touchMove = (e: PointerEvent<HTMLElement>) => {
    const t = touch.current;
    if (!t.fingers.has(e.pointerId)) return;
    t.fingers.set(e.pointerId, finger(e));
    const to = grip(t.fingers.values());
    if (!t.moved && Math.hypot(to.x - t.from.x, to.y - t.from.y) < 8) return;
    t.moved = true;
    const next = follow(t.before, t.from, to, maxScale);
    // A fitted image follows one finger sideways or down, and springs back when that was too short.
    const sideways = Math.abs(next.x) > Math.abs(next.y);
    if (next.scale > 1 || t.two) t.now = clamp(next);
    else t.now = { scale: 1, x: sideways ? next.x : 0, y: sideways ? 0 : Math.max(0, next.y) };
    setDragging(true);
    setView(t.now);
  };
  const touchUp = (e: PointerEvent<HTMLElement>) => {
    const t = touch.current;
    if (!t.fingers.delete(e.pointerId)) return;
    regrip();
    if (t.fingers.size) return;
    setDragging(false);
    if (!t.moved || t.now.scale > 1) return;
    setView(FIT);
    const asked = t.two || e.type !== 'pointerup' ? null : swiped(t.now);
    if (asked === 'close') onClose();
    else if (asked) step(asked === 'next' ? 1 : -1);
  };

  const retry = () => {
    setFailed(false);
    setNatural(null);
    setRetryCount((n) => n + 1);
  };
  useAgainWhenBack(failed && image ? [image.src] : false, retry);
  useBackLayer(BACK.picture, true, onClose);

  // A different image starts fitted.
  useEffect(() => {
    setNatural(null);
    setFailed(false);
    setRetryCount(0);
    setView(FIT);
  }, [image?.src]);

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => setStage({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Keep the pan inside the new bounds when the window or the zoom limit changes.
  useEffect(() => {
    setView((current) => clamp(current));
  }, [clamp]);

  // Focus moves into the viewer and returns to where it was on close.
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus({ preventScroll: true });
    return () => previous?.focus?.({ preventScroll: true });
  }, []);

  // The viewer is modal: it takes every key while open, so the queue shortcuts under it rest.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      e.stopPropagation();
      switch (e.key) {
        case 'Escape':
          e.preventDefault();
          onClose();
          return;
        case 'ArrowLeft':
          e.preventDefault();
          step(-1);
          return;
        case 'ArrowRight':
          e.preventDefault();
          step(1);
          return;
        case '0':
          e.preventDefault();
          setView(FIT);
          return;
        case '1':
          e.preventDefault();
          zoomTo(actualScale);
          return;
        case '+':
        case '=':
          e.preventDefault();
          zoomBy(ZOOM_STEP);
          return;
        case '-':
        case '_':
          e.preventDefault();
          zoomBy(1 / ZOOM_STEP);
          return;
        case 'Tab': {
          const focusable = Array.from(rootRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
          if (focusable.length === 0) return;
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          const active = document.activeElement;
          if (e.shiftKey && (active === first || !rootRef.current?.contains(active))) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && (active === last || !rootRef.current?.contains(active))) {
            e.preventDefault();
            first.focus();
          }
          return;
        }
        default:
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose, step, zoomTo, zoomBy, actualScale]);

  if (!image) return null;

  const effectiveSrc =
    retryCount > 0 && image.src.startsWith('/api/media')
      ? `${image.src}${image.src.includes('?') ? '&' : '?'}retry=${retryCount}`
      : image.src;
  const zoomed = view.scale > 1.001;
  const percent = natural ? Math.round(view.scale * fit * 100) : 100;

  return createPortal(
    <motion.div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={`Image viewer: ${image.name}`}
      data-lightbox
      // Always dark, in both themes: an image reads best on a dark surround.
      className="dark fixed inset-0 z-[75] flex flex-col bg-[rgb(13_14_16/0.94)] pt-[var(--edge-top,env(safe-area-inset-top))] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] text-[var(--ink)] backdrop-blur-sm"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: spring.moderate.exit }}
      transition={spring.moderate}
    >
      <div className="flex h-12 shrink-0 items-center gap-2 pr-2 pl-4">
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] text-[var(--ink)]" title={image.name}>
            {image.name}
          </div>
          {many && <div className="text-[12px] tabular-nums text-[var(--ink-tertiary)] sm:hidden">{safeIndex + 1} of {images.length}</div>}
        </div>
        <span data-lightbox-meta className="hidden items-center gap-1.5 font-mono text-[11px] tabular-nums text-[var(--ink-tertiary)] sm:inline-flex">
          {natural ? (
            `${natural.w} × ${natural.h}`
          ) : failed ? (
            'Failed'
          ) : (
            <LoadingSpinner size="xs" srLabel={`Loading ${image.name}`} />
          )}
          {many ? ` · ${safeIndex + 1} of ${images.length}` : ''}
        </span>
        <div className="flex items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-compact"
            aria-label="Zoom out"
            title="Zoom out (-)"
            disabled={!zoomed}
            onClick={() => zoomBy(1 / ZOOM_STEP)}
          >
            <Minus strokeWidth={1.5} />
          </Button>
          <button
            type="button"
            data-lightbox-zoom
            aria-label={`${percent}% zoom, show actual size`}
            title="Actual size (1)"
            onClick={() => zoomTo(actualScale)}
            className="h-7 min-w-[52px] cursor-pointer rounded-md px-1.5 font-mono text-[11px] tabular-nums text-[var(--ink-secondary)] transition-colors duration-80 hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            {percent}%
          </button>
          <Button
            type="button"
            variant="ghost"
            size="icon-compact"
            aria-label="Zoom in"
            title="Zoom in (+)"
            disabled={view.scale >= maxScale}
            onClick={() => zoomBy(ZOOM_STEP)}
          >
            <Plus strokeWidth={1.5} />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-compact"
            aria-label="Fit to screen"
            title="Fit to screen (0)"
            disabled={!zoomed}
            onClick={() => setView(FIT)}
          >
            <Maximize strokeWidth={1.5} />
          </Button>
          <Button variant="ghost" size="icon-compact" asChild>
            <a href={image.src} target="_blank" rel="noopener noreferrer" aria-label="Open original in a new tab" title="Open original">
              <ExternalLink strokeWidth={1.5} />
            </a>
          </Button>
          <Button
            ref={closeRef}
            type="button"
            variant="ghost"
            size="icon-compact"
            aria-label="Close image viewer"
            title="Close (Esc)"
            onClick={onClose}
          >
            <X strokeWidth={1.5} />
          </Button>
        </div>
      </div>

      <div
        ref={stageRef}
        data-lightbox-stage
        className={cn(
          'relative flex min-h-0 flex-1 touch-none items-center justify-center overflow-hidden select-none',
          zoomed ? (dragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-zoom-out'
        )}
        onClick={(e) => {
          // A click on the surround closes; a click that ended a drag does not.
          if (e.target === e.currentTarget && !touch.current.moved) onClose();
        }}
        onPointerDown={touchDown}
        onPointerMove={touchMove}
        onPointerUp={touchUp}
        onPointerCancel={touchUp}
        onWheel={(e) => zoomBy(Math.exp(-e.deltaY * 0.0016))}
      >
        {!natural && !failed && (
          <InlineMediaSkeleton
            variant="lightbox"
            label={image.name}
            className="pointer-events-none absolute inset-0"
          />
        )}
        {failed ? (
          <div
            role="alert"
            data-lightbox-error
            onClick={(e) => e.stopPropagation()}
            className="flex flex-col items-center gap-3 rounded-2xl border border-[var(--hairline-strong)] bg-[var(--surface)] px-6 py-5 text-center shadow-xl"
          >
            <ImageOff className="size-5 text-[var(--ink-tertiary)]" strokeWidth={1.5} aria-hidden />
            <p className="text-[13px] text-[var(--ink-secondary)]">Could not load this image.</p>
            <Button
              type="button"
              variant="secondary"
              size="compact"
              leadingIcon={RotateCw}
              data-lightbox-retry
              onClick={retry}
            >
              Retry
            </Button>
          </div>
        ) : (
          <motion.img
            key={`${image.src}-${retryCount}`}
            src={effectiveSrc}
            alt={image.alt}
            draggable={false}
            decoding="async"
            onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            onError={() => setFailed(true)}
            style={natural ? { width: shownW, height: shownH } : { maxWidth: '100%', maxHeight: '100%' }}
            className={cn('ci-checker max-w-none rounded-[3px]', !zoomed && 'cursor-zoom-in')}
            initial={{ opacity: 0, scale: 0.97 }}
            animate={{ opacity: natural ? 1 : 0, scale: view.scale, x: view.x, y: view.y }}
            transition={dragging ? { duration: 0 } : spring.moderate}
            onClick={(e) => {
              // One click zooms to actual size, the next goes back to the fitted view. A click that
              // ended a drag is the end of a pan, not a zoom.
              e.stopPropagation();
              if (drag.current?.moved || touch.current.moved) return;
              if (zoomed) setView(FIT);
              else zoomTo(actualScale > 1.001 ? actualScale : 2);
            }}
            onPointerDown={(e) => {
              if (e.button !== 0 || e.pointerType === 'touch') return;
              drag.current = { id: e.pointerId, startX: e.clientX, startY: e.clientY, x: view.x, y: view.y, moved: false };
              if (!zoomed) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              setDragging(true);
            }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (!d || d.id !== e.pointerId || !zoomed) return;
              const dx = e.clientX - d.startX;
              const dy = e.clientY - d.startY;
              if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
              setView((current) => clamp({ scale: current.scale, x: d.x + dx, y: d.y + dy }));
            }}
            onPointerUp={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
              setDragging(false);
            }}
            onPointerCancel={() => {
              drag.current = null;
              setDragging(false);
            }}
          />
        )}

        {many && (
          <>
            <Button
              type="button"
              variant="secondary"
              size="icon"
              aria-label="Previous image"
              title="Previous image (←)"
              onClick={(e) => {
                e.stopPropagation();
                step(-1);
              }}
              className="absolute top-1/2 left-3 -translate-y-1/2"
            >
              <ChevronLeft strokeWidth={1.5} />
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="icon"
              aria-label="Next image"
              title="Next image (→)"
              onClick={(e) => {
                e.stopPropagation();
                step(1);
              }}
              className="absolute top-1/2 right-3 -translate-y-1/2"
            >
              <ChevronRight strokeWidth={1.5} />
            </Button>
          </>
        )}
      </div>

      <div className="flex h-9 shrink-0 items-center justify-center gap-3 px-4 font-mono text-[11px] text-[var(--ink-tertiary)]">
        <span className="sm:hidden">
          {natural ? `${natural.w} × ${natural.h}` : ''}
          {many ? ` · ${safeIndex + 1} of ${images.length}` : ''}
        </span>
        <span className="hidden sm:inline pointer-coarse:hidden">
          {many ? '← → move · ' : ''}0 fit · 1 actual size · Esc close
        </span>
      </div>
    </motion.div>,
    document.body
  );
}
