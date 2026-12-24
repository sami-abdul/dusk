import type { ReactNode } from 'react';
import { TabsItem, useTabSize } from '@/components/comms/controls';
import { Tabs } from '@/components/ui/tabs';
import type { PanelPart } from '@/lib/workstreams-list';

const WORDS: Record<PanelPart, string> = { needs: 'Needs you', pulls: 'Pull requests', messages: 'Messages', about: 'About' };
const PREFIX = 'work-part';

export interface PanelPartsProps {
  /** The workstream that the panel is about. */
  of: { id: string; name: string };
  /** Its name and its group, where the page has no title of its own for them. */
  title?: ReactNode;
  /** Those that have something in them. A single one needs no switch. */
  parts: readonly PanelPart[];
  counts: Partial<Record<PanelPart, number>>;
  shown: PanelPart;
  onPart: (part: PanelPart) => void;
  /** The part that shows. */
  children: ReactNode;
}

/** The panel in parts: its title, the switch between them, and the one that shows, which scrolls by itself. */
export function PanelParts({ of, title, parts, counts, shown, onPart, children }: PanelPartsProps) {
  const size = useTabSize();
  const at = parts.indexOf(shown);
  const several = parts.length > 1;
  return (
    <div data-work-panel={of.id} data-work-part={shown} className="flex min-h-0 flex-1 flex-col">
      {title && <div className="shrink-0 px-3 pt-3">{title}</div>}
      {several && (
        <div className="shrink-0 overflow-x-auto border-b border-[var(--hairline)] px-3 pt-2 pb-2 [scrollbar-width:none] max-md:px-2.5 max-md:pt-1 max-md:pb-1">
          <Tabs size={size} aria-label={`What to see of ${of.name}`} idPrefix={PREFIX} selectedIndex={at} onSelect={(index) => onPart(parts[index] ?? shown)}>
            {parts.map((part, index) => <TabsItem key={part} index={index} label={counts[part] ? `${WORDS[part]} ${counts[part]}` : WORDS[part]} data-work-part-tab={part} />)}
          </Tabs>
        </div>
      )}
      <div
        key={shown}
        role={several ? 'tabpanel' : undefined}
        id={`${PREFIX}-panel-${at}`}
        aria-labelledby={several ? `${PREFIX}-tab-${at}` : undefined}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-[max(32px,env(safe-area-inset-bottom))] max-md:px-2.5"
      >
        {children}
      </div>
    </div>
  );
}
