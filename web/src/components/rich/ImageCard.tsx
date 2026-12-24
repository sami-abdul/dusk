import { Suspense, useMemo, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import { Globe, ImageOff, RotateCw } from 'lucide-react';
import { ChunkErrorBoundary } from '@/components/ChunkErrorBoundary';
import { InlineMediaSkeleton, LoadingSpinner } from '@/components/LoadingSkeleton';
import { Button } from '@/components/ui/button';
import { BACK, useBackLayer } from '@/hooks/useBackLayer';
import { mediaUrl } from '@/lib/api';
import { useAgainWhenBack } from '@/lib/away';
import { lazyPart } from '@/lib/chunk-recovery';
import { cn } from '@/lib/utils';
import { fileNameOf } from './text';

const Lightbox = lazyPart(() => import('./Lightbox'));

export interface RichImage {
  /** What the message gave: an absolute local path or an http(s) address. */
  source: string;
  alt?: string;
}

export interface ResolvedImage {
  source: string;
  /** Address the browser loads, or null when the source cannot be shown. */
  src: string | null;
  name: string;
  alt: string;
  /** A remote image is fetched only after the operator asks for it. */
  remote: boolean;
  host: string | null;
}

/**
 * Turn what a message wrote into something loadable. A local absolute path goes through the
 * media route, which serves only allowed folders. A remote address is kept but marked, so the
 * card can ask before fetching it. Anything else (a relative path, a data address) is not
 * loadable and shows as a named placeholder.
 */
export function resolveImage(image: RichImage): ResolvedImage {
  const source = image.source.trim();
  const base = { source, alt: image.alt?.trim() || fileNameOf(source) };
  if (/^https?:\/\//i.test(source)) {
    let host: string | null = null;
    try {
      host = new URL(source).host;
    } catch {
      return { ...base, src: null, name: fileNameOf(source), remote: true, host: null };
    }
    return { ...base, src: source, name: fileNameOf(source) || host, remote: true, host };
  }
  if (source.startsWith('/api/media?path=')) {
    let path = source;
    try {
      path = decodeURIComponent(source.slice('/api/media?path='.length));
    } catch {
      // keep the raw address as the name
    }
    return { ...base, alt: image.alt?.trim() || fileNameOf(path), src: source, name: fileNameOf(path), remote: false, host: null };
  }
  if (source.startsWith('/') && !source.startsWith('//')) {
    return { ...base, src: mediaUrl(source), name: fileNameOf(source), remote: false, host: null };
  }
  return { ...base, src: null, name: fileNameOf(source) || source, remote: false, host: null };
}

interface Dimensions {
  w: number;
  h: number;
}

function imageSrcWithRetry(image: ResolvedImage, retryCount: number): string | undefined {
  if (!image.src) return undefined;
  if (retryCount <= 0 || image.remote) return image.src;
  const sep = image.src.includes('?') ? '&' : '?';
  return `${image.src}${sep}retry=${retryCount}`;
}

function Tile({
  image,
  single,
  blocked,
  failed,
  retryCount,
  dimensions,
  onAllowRemote,
  remoteCount,
  onOpen,
  onLoad,
  onError,
  onRetry,
}: {
  image: ResolvedImage;
  single: boolean;
  blocked: boolean;
  failed: boolean;
  retryCount: number;
  dimensions: Dimensions | undefined;
  onAllowRemote: () => void;
  remoteCount: number;
  onOpen: () => void;
  onLoad: (d: Dimensions) => void;
  onError: () => void;
  onRetry: () => void;
}) {
  const showImage = image.src !== null && !blocked && !failed;
  const isLoading = showImage && !dimensions;
  const effectiveSrc = imageSrcWithRetry(image, retryCount);
  return (
    <figure
      data-image-card
      data-image-state={failed || image.src === null ? 'failed' : blocked ? 'blocked' : dimensions ? 'loaded' : 'loading'}
      className="m-0 min-w-0 overflow-hidden rounded-xl border border-[var(--hairline)] bg-[var(--surface)]"
    >
      <div className={cn('ci-checker relative flex items-center justify-center', single ? 'min-h-[88px]' : 'aspect-[4/3]')}>
        {showImage ? (
          <>
            {isLoading && <InlineMediaSkeleton variant="image" label={image.name} />}
            <button
              type="button"
              onClick={onOpen}
              aria-label={`Open image ${image.name}`}
              className={cn(
                'group block cursor-zoom-in outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] focus-visible:ring-inset',
                single ? 'max-w-full' : 'absolute inset-0 flex items-center justify-center'
              )}
            >
              <img
                key={`${image.src}-${retryCount}`}
                src={effectiveSrc}
                alt={image.alt}
                loading="lazy"
                decoding="async"
                draggable={false}
                onLoad={(e) => onLoad({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
                onError={onError}
                className={cn(
                  'block transition-opacity duration-150 group-hover:opacity-95',
                  single ? 'max-h-[420px] w-auto max-w-full' : 'max-h-full max-w-full object-contain',
                  !dimensions && 'opacity-0'
                )}
              />
            </button>
          </>
        ) : blocked ? (
          <div className="flex flex-col items-center gap-2 px-4 py-5 text-center">
            <Globe className="size-4 text-[var(--ink-tertiary)]" strokeWidth={1.5} aria-hidden />
            <span className="max-w-full truncate font-mono text-[11px] text-[var(--ink-tertiary)]">{image.host}</span>
            <Button type="button" variant="secondary" size="compact" onClick={onAllowRemote}>
              {remoteCount > 1 ? `Load ${remoteCount} remote images` : 'Load remote image'}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 px-4 py-5 text-center">
            <ImageOff className="size-4 text-[var(--ink-tertiary)]" strokeWidth={1.5} aria-hidden />
            <span className="text-[12px] text-[var(--ink-tertiary)]">Could not load this image</span>
            {image.src !== null && (
              <Button
                type="button"
                variant="secondary"
                size="compact"
                leadingIcon={RotateCw}
                data-retry-image
                onClick={onRetry}
              >
                Retry
              </Button>
            )}
          </div>
        )}
      </div>
      <figcaption className="flex items-center justify-between gap-3 border-t border-[var(--hairline)] px-2.5 py-1.5">
        <span className="min-w-0 truncate font-mono text-[11px] text-[var(--ink-secondary)]" title={image.source}>
          {image.name}
        </span>
        <span data-image-dimensions className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--ink-tertiary)]">
          {dimensions ? (
            `${dimensions.w} × ${dimensions.h}`
          ) : image.remote && blocked ? (
            'Remote'
          ) : isLoading ? (
            <LoadingSpinner size="xs" srLabel={`Loading ${image.name}`} />
          ) : (
            ''
          )}
        </span>
      </figcaption>
    </figure>
  );
}

/**
 * The images of one message block: a single card, or a grid when two or more sit together.
 * Each card shows the file name and the image's own pixel size, and opens the viewer on click.
 */
export function ImageGallery({ images, className }: { images: RichImage[]; className?: string }) {
  const resolved = useMemo(() => images.map(resolveImage), [images]);
  const [remoteAllowed, setRemoteAllowed] = useState(false);
  const [dimensions, setDimensions] = useState<Record<number, Dimensions>>({});
  const [failed, setFailed] = useState<Record<number, true>>({});
  const [retryCounts, setRetryCounts] = useState<Record<number, number>>({});
  const [openAt, setOpenAt] = useState<number | null>(null);

  const remoteCount = resolved.filter((r) => r.remote && r.src !== null).length;
  // The viewer steps through the images that are on screen: loaded, and allowed if remote.
  const viewable = resolved
    .map((image, index) => ({ image, index }))
    .filter(({ image, index }) => image.src !== null && !failed[index] && (!image.remote || remoteAllowed));
  const openPosition = openAt === null ? -1 : viewable.findIndex((v) => v.index === openAt);
  // Here and not in the viewer, which is still on its way at the first picture and fades out after closing.
  useBackLayer(BACK.picture, openPosition !== -1, () => setOpenAt(null));
  const single = resolved.length === 1;
  const retry = (which: number[]) => {
    setFailed((current) => Object.fromEntries(Object.entries(current).filter(([index]) => !which.includes(Number(index)))));
    setRetryCounts((current) => ({ ...current, ...Object.fromEntries(which.map((index) => [index, (current[index] ?? 0) + 1])) }));
  };
  const lost = Object.keys(failed).map(Number);
  useAgainWhenBack(lost, () => retry(lost));

  return (
    <div
      data-image-gallery={resolved.length}
      className={cn(
        'not-typeset',
        single ? 'max-w-[560px]' : 'grid max-w-[720px] grid-cols-2 gap-2',
        !single && resolved.length > 2 && 'sm:grid-cols-3',
        className
      )}
    >
      {resolved.map((image, index) => (
        <Tile
          key={`${image.source}-${index}`}
          image={image}
          single={single}
          blocked={image.remote && !remoteAllowed}
          failed={Boolean(failed[index])}
          retryCount={retryCounts[index] ?? 0}
          dimensions={dimensions[index]}
          remoteCount={remoteCount}
          onAllowRemote={() => setRemoteAllowed(true)}
          onOpen={() => setOpenAt(index)}
          onLoad={(d) => setDimensions((current) => ({ ...current, [index]: d }))}
          onError={() => setFailed((current) => ({ ...current, [index]: true }))}
          onRetry={() => retry([index])}
        />
      ))}
      <AnimatePresence>
        {openPosition !== -1 && (
          <ChunkErrorBoundary
            inline
            label="image viewer"
            resetKey={`lightbox:${openPosition}`}
            onDismiss={() => setOpenAt(null)}
          >
            <Suspense
              fallback={
                <div className="dark fixed inset-0 z-[75] flex items-center justify-center bg-[rgb(13_14_16/0.94)] backdrop-blur-sm">
                  <InlineMediaSkeleton variant="lightbox" label={viewable[openPosition]?.image.name} />
                </div>
              }
            >
              <Lightbox
                images={viewable.map(({ image }) => ({ src: image.src as string, name: image.name, alt: image.alt }))}
                index={openPosition}
                onIndexChange={(position) => setOpenAt(viewable[position]?.index ?? null)}
                onClose={() => setOpenAt(null)}
              />
            </Suspense>
          </ChunkErrorBoundary>
        )}
      </AnimatePresence>
    </div>
  );
}
