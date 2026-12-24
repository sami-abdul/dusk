import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Check, Copy } from 'lucide-react';
import { toast } from '@/components/liquid-glass/glass-toast';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** Puts text on the clipboard. Falls back to a hidden field where the API is denied. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Denied: try the older way.
  }
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.position = 'fixed';
  field.style.opacity = '0';
  field.style.fontSize = '16px';
  document.body.appendChild(field);
  field.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
  }
}

/** Copy text and report it for a moment. */
export function useCopied(resetMs = 1600): [boolean, (text: string) => Promise<boolean>, boolean] {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );

  const copy = useCallback(
    async (text: string) => {
      const ok = await copyText(text);
      if (ok) {
        setFailed(false);
        setCopied(true);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), resetMs);
      } else {
        setCopied(false);
        setFailed(true);
        toast.error('Clipboard access blocked', {
          description: 'Copy manually from the text box or grant clipboard permission.',
        });
      }
      return ok;
    },
    [resetMs]
  );

  return [copied, copy, failed];
}

/** A quiet text button that copies and swaps its icon for a tick, with visible recovery on denial. */
export function CopyAction({
  label,
  getText,
  copiedLabel = 'Copied',
}: {
  label: string;
  getText: () => string;
  copiedLabel?: string;
}) {
  const [copied, copy, failed] = useCopied();
  const [manualText, setManualText] = useState<string | null>(null);
  return (
    <span className="inline-flex max-w-full min-w-0 flex-wrap items-center gap-1.5">
      <Button
        type="button"
        variant="ghost"
        size="compact"
        onClick={async () => {
          const text = getText();
          const ok = await copy(text);
          setManualText(ok ? null : text);
        }}
        leadingIcon={copied ? Check : failed ? AlertCircle : Copy}
        className={cn(
          'max-w-full shrink-0 px-2 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-2',
          copied && '[&_svg]:text-[var(--ok-ink)]',
          failed && 'text-[var(--u-urgent-ink)] [&_svg]:text-[var(--u-urgent-ink)]'
        )}
      >
        <span aria-live="polite">{copied ? copiedLabel : failed ? 'Copy blocked' : label}</span>
      </Button>
      {manualText !== null && (
        <span
          role="alert"
          data-copy-fallback
          className="inline-flex max-w-full min-w-0 flex-wrap items-center gap-1.5"
        >
          <textarea
            readOnly
            aria-label="Manual copy text"
            value={manualText}
            onFocus={(e) => e.currentTarget.select()}
            onClick={(e) => e.currentTarget.select()}
            rows={1}
            className="h-7 w-36 max-w-full min-w-0 flex-1 resize-none rounded border border-[var(--u-urgent-edge)] bg-[var(--surface)] px-2 py-1 font-mono text-[11px] text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand)] sm:w-44"
          />
          <button
            type="button"
            onClick={() => setManualText(null)}
            className="shrink-0 text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink)]"
          >
            Close
          </button>
        </span>
      )}
    </span>
  );
}
