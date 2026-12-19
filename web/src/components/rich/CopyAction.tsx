import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** Copy text and report it for a moment. Falls back to a hidden field where the API is denied. */
export function useCopied(resetMs = 1600): [boolean, (text: string) => Promise<boolean>] {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );

  const copy = useCallback(
    async (text: string) => {
      let ok = false;
      try {
        await navigator.clipboard.writeText(text);
        ok = true;
      } catch {
        const field = document.createElement('textarea');
        field.value = text;
        field.setAttribute('readonly', '');
        field.style.position = 'fixed';
        field.style.opacity = '0';
        field.style.fontSize = '16px';
        document.body.appendChild(field);
        field.select();
        try {
          ok = document.execCommand('copy');
        } catch {
          ok = false;
        }
        field.remove();
      }
      if (ok) {
        setCopied(true);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), resetMs);
      }
      return ok;
    },
    [resetMs]
  );

  return [copied, copy];
}

/** A quiet text button that copies and swaps its icon for a tick. */
export function CopyAction({
  label,
  getText,
  copiedLabel = 'Copied',
}: {
  label: string;
  getText: () => string;
  copiedLabel?: string;
}) {
  const [copied, copy] = useCopied();
  return (
    <Button
      type="button"
      variant="ghost"
      size="compact"
      onClick={() => void copy(getText())}
      leadingIcon={copied ? Check : Copy}
      className={cn('px-2', copied && '[&_svg]:text-[var(--ok-ink)]')}
    >
      <span aria-live="polite">{copied ? copiedLabel : label}</span>
    </Button>
  );
}
