import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { BRAND } from '@dusk/shared';
import { ChunkErrorBoundary } from '../ChunkErrorBoundary';
import {
  AppBootSkeleton,
  InlineMediaSkeleton,
  LoadingSpinner,
  SettingsSkeleton,
  TimelineSkeleton,
  ViewSkeleton,
  type SkeletonView,
} from '../LoadingSkeleton';
import CsvTable from '../rich/CsvTable';
import HtmlPreview from '../rich/HtmlPreview';
import { ImageGallery } from '../rich/ImageCard';
import {
  CHUNK_RELOAD_COOLDOWN_MS,
  CHUNK_RELOAD_STORAGE_KEY,
  formatChunkBoundaryMessage,
  installChunkPreloadRecovery,
  isChunkLoadError,
  tryGuardedChunkReload,
} from '@/lib/chunk-recovery';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    dump: () => new Map(map),
  };
}

describe('LoadingSkeleton primitives', () => {
  it('renders LoadingSpinner with accessible live region, motion-safe animation, and label fallback', () => {
    const withLabel = renderToStaticMarkup(<LoadingSpinner label="Syncing state" tone="brand" />);
    expect(withLabel).toContain('role="status"');
    expect(withLabel).toContain('aria-live="polite"');
    expect(withLabel).toContain('motion-safe:animate-spin');
    expect(withLabel).toContain('Syncing state');

    const iconOnly = renderToStaticMarkup(<LoadingSpinner srLabel="Loading panel" />);
    expect(iconOnly).toContain('role="status"');
    expect(iconOnly).toContain('sr-only');
    expect(iconOnly).toContain('Loading panel');
  });

  it('renders AppBootSkeleton with structured rail, header, list, and detail skeletons', () => {
    const html = renderToStaticMarkup(<AppBootSkeleton />);
    expect(html).toContain('data-loading-skeleton="app-boot"');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('data-skeleton-rail');
    expect(html).toContain('data-skeleton-header');
    expect(html).toContain('data-skeleton-list');
    expect(html).toContain('data-skeleton-detail');
    expect(html).toContain('ci-skeleton');
    expect(html).not.toContain('Loading live control plane');
  });

  it('renders layout-matched ViewSkeleton across every view and overlay variant', () => {
    const views: SkeletonView[] = [
      'inbox',
      'workstreams',
      'comms',
      'health',
      'settings',
      'overlay',
      'modal',
      'drawer',
    ];
    for (const view of views) {
      const html = renderToStaticMarkup(<ViewSkeleton view={view} />);
      expect(html, `view ${view} should expose role="status"`).toContain('role="status"');
      expect(html, `view ${view} should expose aria-live="polite"`).toContain('aria-live="polite"');
      expect(html, `view ${view} should expose aria-busy="true"`).toContain('aria-busy="true"');
      expect(html, `view ${view} should render animated skeleton bones`).toContain('ci-skeleton');
      expect(html, `view ${view} must never show bare plain-text fallback`).not.toContain('Loading view...');
    }
  });

  it('renders TimelineSkeleton with alternating incoming and outgoing chat bubbles', () => {
    const html = renderToStaticMarkup(<TimelineSkeleton count={4} label="Loading thread turns" />);
    expect(html).toContain('data-loading-skeleton="timeline"');
    expect(html).toContain('role="status"');
    expect(html).toContain('data-skeleton-bubble="in"');
    expect(html).toContain('data-skeleton-bubble="out"');
    expect(html).toContain('Loading thread turns');

    const compact = renderToStaticMarkup(<TimelineSkeleton count={3} compact />);
    expect(compact).toContain('data-loading-skeleton="timeline"');
    expect(compact.match(/data-skeleton-bubble=/g)?.length).toBe(3);
  });

  it('renders SettingsSkeleton with structured maintenance cards and optional bottom grid', () => {
    const html = renderToStaticMarkup(<SettingsSkeleton />);
    expect(html).toContain('data-loading-skeleton="settings"');
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('ci-skeleton');
    expect(html).not.toContain('Loading automation settings');

    const full = renderToStaticMarkup(<SettingsSkeleton includeBottomCards />);
    expect(full).toContain('lg:grid-cols-2');
  });

  it('renders InlineMediaSkeleton across all media variants', () => {
    for (const variant of ['image', 'table', 'html', 'message', 'lightbox'] as const) {
      const html = renderToStaticMarkup(<InlineMediaSkeleton variant={variant} label="sample.png" />);
      expect(html).toContain(`data-loading-skeleton="media-${variant}"`);
      expect(html).toContain('role="status"');
      expect(html).toContain('motion-safe:animate-spin');
    }
  });

  it('uses animated InlineMediaSkeleton for loading HtmlPreview, CsvTable, and ImageGallery states', () => {
    const htmlLoading = renderToStaticMarkup(<HtmlPreview path="/tmp/synthetic/report.html" />);
    expect(htmlLoading).toContain('data-html-preview="loading"');
    expect(htmlLoading).toContain('data-loading-skeleton="media-html"');
    expect(htmlLoading).toContain('motion-safe:animate-spin');

    const csvLoading = renderToStaticMarkup(<CsvTable path="/tmp/synthetic/metrics.csv" />);
    expect(csvLoading).toContain('data-csv-table="loading"');
    expect(csvLoading).toContain('data-loading-skeleton="media-table"');
    expect(csvLoading).toContain('motion-safe:animate-spin');

    const imgLoading = renderToStaticMarkup(
      <ImageGallery images={[{ source: '/tmp/synthetic/chart.png', alt: 'Chart' }]} />
    );
    expect(imgLoading).toContain('data-image-state="loading"');
    expect(imgLoading).toContain('data-loading-skeleton="media-image"');
    expect(imgLoading).toContain('data-loading-spinner');
  });
});

describe('stale-chunk deploy recovery', () => {
  it('detects dynamic-import and chunk load errors accurately', () => {
    expect(
      isChunkLoadError(
        new TypeError(
          'Failed to fetch dynamically imported module: https://app.example.test/assets/WorkstreamsView-abc12345.js'
        )
      )
    ).toBe(true);
    expect(isChunkLoadError(new Error('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(Object.assign(new Error('boom'), { name: 'ChunkLoadError' }))).toBe(true);
    expect(isChunkLoadError(new Error('Loading chunk 42 failed'))).toBe(true);
    expect(isChunkLoadError(new Error('Unable to preload CSS for /assets/style-12345678.css'))).toBe(true);
    expect(isChunkLoadError(new Error('Unexpected token in JSON'))).toBe(false);
  });

  it('sanitizes raw JS asset URLs and stacks out of user-facing boundary copy', () => {
    const chunkErr = new TypeError(
      'Failed to fetch dynamically imported module: https://demo.example.test/assets/WorkstreamsView-a1b2c3d4.js'
    );
    const msg = formatChunkBoundaryMessage(chunkErr, 'Workstreams');
    expect(msg).not.toContain('https://');
    expect(msg).not.toContain('WorkstreamsView-a1b2c3d4.js');
    expect(msg).not.toContain('/assets/');
    expect(msg).toContain('Workstreams');
    expect(msg.toLowerCase()).toContain('reload');

    const urlErr = new Error('Could not load https://demo.example.test/assets/index-deadbeef.js at line 1');
    const urlMsg = formatChunkBoundaryMessage(urlErr, 'Settings');
    expect(urlMsg).not.toContain('https://');
    expect(urlMsg).not.toContain('deadbeef');
    expect(urlMsg).toContain('Settings');
  });

  it('guards automatic chunk reload with a one-shot sessionStorage cooldown', () => {
    const storage = createMemoryStorage();
    const reload = vi.fn();

    // First stale-chunk hit reloads once and records timestamp.
    expect(tryGuardedChunkReload({ nowMs: 1_000, storage, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(storage.getItem(CHUNK_RELOAD_STORAGE_KEY)).toBe('1000');

    // Second hit inside cooldown window is suppressed (no reload loop).
    expect(
      tryGuardedChunkReload({ nowMs: 1_000 + CHUNK_RELOAD_COOLDOWN_MS - 1, storage, reload })
    ).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    // After cooldown expires, a future deploy can auto-reload cleanly again.
    expect(
      tryGuardedChunkReload({ nowMs: 1_000 + CHUNK_RELOAD_COOLDOWN_MS + 1, storage, reload })
    ).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
    expect(storage.getItem(CHUNK_RELOAD_STORAGE_KEY)).toBe(
      String(1_000 + CHUNK_RELOAD_COOLDOWN_MS + 1)
    );
  });

  it('refuses auto-reload when storage is unavailable or throws', () => {
    const reload = vi.fn();
    expect(tryGuardedChunkReload({ nowMs: 5_000, storage: null, reload })).toBe(false);
    expect(
      tryGuardedChunkReload({
        nowMs: 5_000,
        storage: {
          getItem: () => {
            throw new Error('SecurityError');
          },
          setItem: () => {
            throw new Error('SecurityError');
          },
        },
        reload,
      })
    ).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it('handles vite:preloadError by preventing default only when guarded reload triggers', () => {
    const listeners = new Map<string, Set<EventListener>>();
    const target = {
      addEventListener: (type: string, fn: EventListener) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        listeners.get(type)?.delete(fn);
      },
    };
    const storage = createMemoryStorage();
    const reload = vi.fn();
    let now = 10_000;
    const dispose = installChunkPreloadRecovery(target, {
      storage,
      reload,
      nowMs: now,
    });

    const firstPrevent = vi.fn();
    for (const fn of listeners.get('vite:preloadError') ?? []) {
      fn({ preventDefault: firstPrevent } as unknown as Event);
    }
    expect(reload).toHaveBeenCalledTimes(1);
    expect(firstPrevent).toHaveBeenCalledTimes(1);

    // Immediate second preload error is suppressed by cooldown; event is NOT prevented so boundary handles it.
    const secondPrevent = vi.fn();
    for (const fn of listeners.get('vite:preloadError') ?? []) {
      fn({ preventDefault: secondPrevent } as unknown as Event);
    }
    expect(reload).toHaveBeenCalledTimes(1);
    expect(secondPrevent).not.toHaveBeenCalled();

    dispose();
    expect(listeners.get('vite:preloadError')?.size ?? 0).toBe(0);
    now += 1;
    expect(now).toBe(10_001);
  });

  it('ChunkErrorBoundary sanitizes chunk URLs, triggers guarded reload for full views, and preserves inline drafts', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const chunkErr = new TypeError(
        'Failed to fetch dynamically imported module: https://demo.example.test/assets/WorkstreamsView-9f8e7d6c.js'
      );

      // Static error derivation strips raw asset URLs cleanly.
      const derived = ChunkErrorBoundary.getDerivedStateFromError(chunkErr);
      expect(derived.hasError).toBe(true);
      expect(derived.isChunkError).toBe(true);

      // Full-view boundary when cooldown already tripped: renders sanitized fallback + Reload button, never URL.
      const blockedReload = vi.fn(() => false);
      const boundary = new ChunkErrorBoundary({
        label: 'Workstreams',
        onGuardedReload: blockedReload,
        children: createElement('div', null, 'ok'),
      });
      boundary.setState = ((partial: unknown) => {
        boundary.state = {
          ...boundary.state,
          ...(typeof partial === 'function' ? partial(boundary.state, boundary.props) : partial),
        };
      }) as typeof boundary.setState;
      boundary.componentDidCatch(chunkErr, { componentStack: '' });
      expect(blockedReload).toHaveBeenCalledTimes(1);
      expect(boundary.state.reloading).toBe(false);
      const fallbackHtml = renderToStaticMarkup(boundary.render() as React.ReactElement);
      expect(fallbackHtml).toContain('data-chunk-error');
      expect(fallbackHtml).toContain('Could not open Workstreams');
      expect(fallbackHtml).toContain('connection problem');
      expect(fallbackHtml).not.toMatch(/deployed|update ready/i);
      expect(fallbackHtml).toContain(renderToStaticMarkup(<>{`Reload ${BRAND.name}`}</>));
      expect(fallbackHtml).not.toContain('WorkstreamsView-9f8e7d6c.js');
      expect(fallbackHtml).not.toContain('https://demo.example.test');

      // Full-view boundary when guarded reload succeeds: renders calm spinner state.
      const allowedReload = vi.fn(() => true);
      const reloadingBoundary = new ChunkErrorBoundary({
        label: 'Workstreams',
        onGuardedReload: allowedReload,
        children: createElement('div', null, 'ok'),
      });
      reloadingBoundary.setState = ((partial: unknown) => {
        reloadingBoundary.state = {
          ...reloadingBoundary.state,
          ...(typeof partial === 'function'
            ? partial(reloadingBoundary.state, reloadingBoundary.props)
            : partial),
        };
      }) as typeof reloadingBoundary.setState;
      reloadingBoundary.componentDidCatch(chunkErr, { componentStack: '' });
      expect(allowedReload).toHaveBeenCalledTimes(1);
      expect(reloadingBoundary.state.reloading).toBe(true);
      const reloadingHtml = renderToStaticMarkup(reloadingBoundary.render() as React.ReactElement);
      expect(reloadingHtml).toContain('data-chunk-reloading');
      expect(reloadingHtml).toContain('motion-safe:animate-spin');
      expect(reloadingHtml).not.toContain('WorkstreamsView-9f8e7d6c.js');

      // Inline dialog boundary never auto-reloads so an active card draft stays safe.
      const inlineReload = vi.fn(() => true);
      const inlineBoundary = new ChunkErrorBoundary({
        label: 'Command Palette',
        inline: true,
        onGuardedReload: inlineReload,
        children: createElement('div', null, 'ok'),
      });
      inlineBoundary.setState = ((partial: unknown) => {
        inlineBoundary.state = {
          ...inlineBoundary.state,
          ...(typeof partial === 'function'
            ? partial(inlineBoundary.state, inlineBoundary.props)
            : partial),
        };
      }) as typeof inlineBoundary.setState;
      inlineBoundary.componentDidCatch(chunkErr, { componentStack: '' });
      expect(inlineReload).not.toHaveBeenCalled();
      const inlineHtml = renderToStaticMarkup(inlineBoundary.render() as React.ReactElement);
      expect(inlineHtml).toContain('data-chunk-error-inline');
      expect(inlineHtml).toContain('Finish any draft first');
      expect(inlineHtml).not.toContain('WorkstreamsView-9f8e7d6c.js');
    } finally {
      errSpy.mockRestore();
    }
  });
});
