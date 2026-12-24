import { useEffect, useMemo, useState } from 'react';
import { Play, RotateCw } from 'lucide-react';
import { InlineMediaSkeleton } from '@/components/LoadingSkeleton';
import { Button } from '@/components/ui/button';
import { Tabs, TabsItem } from '@/components/ui/tabs';
import { api } from '@/lib/api';
import { useAgainWhenBack } from '@/lib/away';
import { cn } from '@/lib/utils';
import { CodeFrame } from './CodeFrame';
import { TABLE_FRAME, TABLE_TOOLBAR } from './tableStyles';
import { buildPreviewDocument, fileNameOf, looksLikeHtmlDocument } from './text';

const WIDTHS = [
  { label: '390', value: 390, title: 'Phone width, 390px' },
  { label: '768', value: 768, title: 'Tablet width, 768px' },
  { label: 'Full', value: null, title: 'Full width' },
] as const;

type Source =
  | { status: 'ready'; code: string }
  | { status: 'loading' }
  | { status: 'error'; message: string };

function useHtmlSource(code: string | undefined, path: string | undefined, retryNonce: number): Source {
  const [loaded, setLoaded] = useState<Source>({ status: 'loading' });
  useEffect(() => {
    if (code !== undefined || !path) return;
    const controller = new AbortController();
    setLoaded({ status: 'loading' });
    api
      .getMediaText(path, controller.signal)
      .then((res) => setLoaded({ status: 'ready', code: res.content }))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setLoaded({ status: 'error', message: err instanceof Error ? err.message : 'Could not read the file' });
      });
    return () => controller.abort();
  }, [code, path, retryNonce]);
  if (code !== undefined) return { status: 'ready', code };
  if (!path) return { status: 'error', message: 'Nothing to show' };
  return loaded;
}

/**
 * HTML an agent wrote, shown two ways: the code, and a live preview in a locked frame.
 *
 * The frame is sandboxed with no permissions at all, so by default nothing in it can run a
 * script, submit a form, open a window or touch this app. A policy written into the document
 * also blocks every network request, which keeps remote images, fonts and beacons from loading.
 * `Run scripts` is an explicit choice per preview: it allows inline scripts only, still with no
 * access to this app's origin and still with no network.
 */
export default function HtmlPreview({
  code,
  path,
  name,
}: {
  /** The HTML, when the message carried it in a fenced block. */
  code?: string;
  /** A local .html file to read through the media route instead. */
  path?: string;
  name?: string;
}) {
  const [retryNonce, setRetryNonce] = useState(0);
  const source = useHtmlSource(code, path, retryNonce);
  const retry = () => setRetryNonce((n) => n + 1);
  useAgainWhenBack(source.status === 'error', retry);
  const html = source.status === 'ready' ? source.code : '';
  // A whole page opens on the preview. A fragment opens on its code: a lone tag previews as
  // very little, and the code is what the reader came for.
  const isDocument = looksLikeHtmlDocument(html) || Boolean(path);
  const [tab, setTab] = useState<number | null>(null);
  const [width, setWidth] = useState(2);
  const [scripts, setScripts] = useState(false);

  const activeTab = tab ?? (isDocument ? 1 : 0);
  const srcDoc = useMemo(() => buildPreviewDocument(html, scripts), [html, scripts]);
  const hasScript = useMemo(() => /<script[\s>]/i.test(html), [html]);
  const label = name ?? (path ? fileNameOf(path) : 'HTML');

  if (source.status === 'loading') {
    return (
      <figure data-html-preview="loading" className={TABLE_FRAME} aria-busy="true">
        <InlineMediaSkeleton variant="html" label={label} />
      </figure>
    );
  }

  if (source.status === 'error') {
    return (
      <figure data-html-preview="error" className={TABLE_FRAME}>
        <div className="flex flex-wrap items-start justify-between gap-2.5 px-3 py-2.5 text-[12.5px] text-[var(--ink-secondary)]">
          <div className="min-w-0 flex-1">
            <span className="text-[var(--ink)]">Could not open this page.</span> {source.message}
            {path && <code className="mt-1 block font-mono text-[11px] break-all text-[var(--ink-tertiary)]">{path}</code>}
          </div>
          {path && (
            <Button
              type="button"
              variant="secondary"
              size="compact"
              leadingIcon={RotateCw}
              data-retry-html
              onClick={retry}
            >
              Retry
            </Button>
          )}
        </div>
      </figure>
    );
  }

  const frameWidth = WIDTHS[width].value;

  return (
    <figure data-html-preview="ready" className={TABLE_FRAME}>
      <div className={cn(TABLE_TOOLBAR, 'pl-2')}>
        <div className="flex min-w-0 items-center gap-2">
          <Tabs size="compact" selectedIndex={activeTab} onSelect={setTab} aria-label="Code or preview">
            <TabsItem index={0} label="Code" />
            <TabsItem index={1} label="Preview" />
          </Tabs>
          <span className="min-w-0 truncate font-mono text-[11px] text-[var(--ink-tertiary)]" title={path ?? label}>
            {label}
          </span>
        </div>
        {activeTab === 1 && (
          <div className="flex flex-wrap items-center gap-1">
            {hasScript && (
              <Button
                type="button"
                variant="ghost"
                size="compact"
                active={scripts}
                aria-pressed={scripts}
                onClick={() => setScripts((on) => !on)}
                title={scripts ? 'Scripts are running in a locked frame with no network' : 'Scripts are off'}
                className="px-2"
              >
                <Play className="size-3.5" strokeWidth={1.5} aria-hidden />
                {scripts ? 'Scripts on' : 'Run scripts'}
              </Button>
            )}
            <Tabs size="compact" selectedIndex={width} onSelect={setWidth} aria-label="Preview width">
              {WIDTHS.map((w, i) => (
                <TabsItem key={w.label} index={i} label={w.label} title={w.title} />
              ))}
            </Tabs>
          </div>
        )}
      </div>

      {activeTab === 0 ? (
        <div className="p-2">
          <CodeFrame code={html.replace(/\n$/, '')} lang="html" maxHeight={420} />
        </div>
      ) : (
        <div className="ci-checker overflow-x-auto p-2">
          <iframe
            // A new frame per mode: sandbox flags are read when a frame is created.
            key={scripts ? 'scripts' : 'static'}
            title={`Preview of ${label}`}
            data-html-frame
            sandbox={scripts ? 'allow-scripts' : ''}
            srcDoc={srcDoc}
            referrerPolicy="no-referrer"
            loading="lazy"
            style={{ width: frameWidth ?? '100%' }}
            className="mx-auto block h-[300px] max-w-none resize-y rounded-lg border border-[var(--hairline)] bg-white"
          />
        </div>
      )}
    </figure>
  );
}
