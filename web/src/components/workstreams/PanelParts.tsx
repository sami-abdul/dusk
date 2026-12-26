import { useState, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import { TabsItem, useTabSize } from '@/components/comms/controls';
import { Tabs } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';
import type { PanelPart } from '@/lib/workstreams-list';

const WORDS: Record<PanelPart, string> = { needs: 'Needs you', done: 'Done', pulls: 'Pull requests', about: 'About' };
const PREFIX = 'work-part';

/** The words of a tab with its number. The number of what is done stands in a green badge as long as there is any. */
export const tabLabel = (word: string, count: number, green: boolean) =>
  (green && count > 0 ? { label: word, 'aria-label': `${word} ${count}`, 'data-done': count } : { label: `${word} ${count}` });

export interface PanelPartsProps {
  /** The workstream or the group that the panel is about. */
  of: { id: string; name: string };
  /** Its name and its group, where the page has no title of its own for them. */
  title?: ReactNode;
  /** Those that have something in them. A single one needs no switch. */
  parts: readonly PanelPart[];
  pullsLabel?: string;
  counts: Partial<Record<PanelPart, number>>;
  shown: PanelPart;
  onPart: (part: PanelPart) => void;
  /** The part reaches from edge to edge and scrolls inside, as a card does. */
  fills?: boolean;
  /** The part that shows. */
  children: ReactNode;
  /** What stays in sight under it while it scrolls. */
  foot?: ReactNode;
  /** The person is at work in it: a press, a key, or the focus. A press gives a button no focus in Safari, and plain text none anywhere. */
  onEnter?: () => void;
}

/** Whether something here has needed the person since the panel opened. If so, it says when nothing is left. */
export function useNeeded(needs: number): boolean {
  const [needed, setNeeded] = useState(false);
  if (needs > 0 && !needed) setNeeded(true);
  return needed;
}

/** `rows`: some workstream of the group needs the person for something that only its own panel shows. */
export const NoneLeft = ({ rows = false }: { rows?: boolean }) => (
  <p role="status" data-work-none-left className="flex items-center gap-2 px-2 pt-3 pb-1 text-[13px] leading-[18px] text-[var(--ink-secondary)]">
    <Check className="size-3.5 shrink-0 text-[var(--ink-tertiary)]" strokeWidth={2.2} aria-hidden />
    {rows ? 'No question is left here. A row that says “Needs you” still has a review or a task for you.' : 'Nothing waits on you here.'}
  </p>
);

/** The panel in parts: its title, the switch between them, and the one that shows, which scrolls by itself. */
export function PanelParts({ of, title, parts, counts, pullsLabel, shown, onPart, fills = false, children, foot, onEnter }: PanelPartsProps) {
  const size = useTabSize();
  const at = parts.indexOf(shown);
  const several = parts.length > 1;
  return (
    <div data-work-panel={of.id} data-work-part={shown} className="flex min-h-0 flex-1 flex-col" onPointerDownCapture={onEnter} onKeyDownCapture={onEnter} onFocusCapture={onEnter}>
      {title && <div className="shrink-0 px-3 pt-3">{title}</div>}
      {several && (
        <div className="shrink-0 overflow-x-auto border-b border-[var(--hairline)] px-3 pt-2 pb-2 [scrollbar-width:none] max-md:px-2.5 max-md:pt-1 max-md:pb-1">
          <Tabs size={size} aria-label={`What to see of ${of.name}`} idPrefix={PREFIX} selectedIndex={at} onSelect={(index) => onPart(parts[index] ?? shown)}>
            {parts.map((part, index) => (
              <TabsItem key={part} index={index} {...(part === 'pulls' && pullsLabel ? { label: pullsLabel } : counts[part] ? tabLabel(WORDS[part], counts[part], part === 'done') : { label: WORDS[part] })} data-work-part-tab={part} />
            ))}
          </Tabs>
        </div>
      )}
      <div
        key={shown}
        data-work-scroll
        role={several ? 'tabpanel' : undefined}
        id={`${PREFIX}-panel-${at}`}
        aria-labelledby={several ? `${PREFIX}-tab-${at}` : undefined}
        className={cn('min-h-0 flex-1', fills ? 'flex flex-col' : 'overflow-y-auto overscroll-contain px-3 pb-[max(32px,env(safe-area-inset-bottom))] max-md:px-2.5')}
      >
        {children}
      </div>
      {foot}
    </div>
  );
}
