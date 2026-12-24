import { useEffect, useState, type RefObject } from 'react';
import { ArrowDown } from 'lucide-react';
import { useReducedMotion } from 'motion/react';
import { Button } from '@/components/ui/button';
import { MessageScrollerButton, useMessageScroller } from '@/components/ui/message-scroller';
import { cn } from '@/lib/utils';
import { READING_WORDS } from './ReadingBadge';

/** What the person still has to do on this card, in a few words. Null when nothing waits. */
export function waitsBelow({ decisions, draft, reading = false }: { decisions: number; draft: boolean; reading?: boolean }): string | null {
  if (decisions > 0) return reading ? READING_WORDS : decisions === 1 ? '1 decision' : `${decisions} decisions`;
  return draft ? 'Copy and confirm' : null;
}

/** True while `target` starts under the visible part of the conversation. */
function useIsBelow(target: RefObject<HTMLElement | null>, active: boolean): boolean {
  const [below, setBelow] = useState(false);
  useEffect(() => {
    const el = target.current;
    const view = el?.closest('[role="region"]');
    if (!active || !el || !view || typeof IntersectionObserver === 'undefined') {
      setBelow(false);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        setBelow(!entry.isIntersecting && entry.boundingClientRect.top > (entry.rootBounds?.top ?? 0));
      },
      // A sliver at the edge is not seen yet
      { root: view, rootMargin: '0px 0px -64px 0px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [target, active]);
  return below;
}

/**
 * The foot of the conversation on a phone and in a narrow column, where the answers stand in it. A long question
 * hides what it asks for, so a label names it and leads there. With nothing to answer below it is the plain way
 * back to the end. `roomy` is for a thumb. While the thread is `loading`, only its bones are further down.
 */
export function WaitsBelow({ label, target, roomy = true, loading = false }: {
  label: string | null; target: RefObject<HTMLElement | null>; roomy?: boolean; loading?: boolean;
}) {
  const { atEnd } = useMessageScroller();
  const below = useIsBelow(target, label !== null);
  const still = useReducedMotion() ?? false;
  if (loading && !below) return null;
  return (
    // A sticky element stops at the padding of the view, and the view has 16px of it at its foot.
    // It goes while the person writes in a field of the conversation, which it could cover.
    <div data-waits-below className="pointer-events-none sticky -bottom-4 z-20 h-0 group-has-[:is(input,textarea):focus]/talk:hidden">
      {/* The text fades out under the label, so the two never run into each other */}
      <div
        aria-hidden
        className={cn(
          'absolute -inset-x-3 bottom-0 bg-gradient-to-t from-[var(--surface)] from-35% to-transparent transition-opacity duration-150',
          roomy ? 'h-[76px] sm:-inset-x-5' : 'h-[60px]',
          atEnd && 'opacity-0'
        )}
      />
      {label !== null && below ? (
        <div className="absolute inset-x-0 bottom-2.5 flex justify-center">
          <Button
            type="button"
            variant="primary"
            trailingIcon={ArrowDown}
            size={roomy ? 'default' : 'compact'}
            data-go-below
            className={cn('pointer-events-auto', roomy && 'h-11 px-4')}
            // Taking the focus would close the keyboard, and the change of height would stop the scroll halfway
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => target.current?.scrollIntoView({ block: 'start', behavior: still ? 'auto' : 'smooth' })}
          >
            {label}
          </Button>
        </div>
      ) : (
        <MessageScrollerButton className={cn('mr-1 ml-auto', roomy && 'size-11')} />
      )}
    </div>
  );
}
