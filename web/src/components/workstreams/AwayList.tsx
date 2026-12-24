import { useRef, useState } from 'react';
import { ChevronRight, Undo2 } from 'lucide-react';
import { Button } from '@/components/comms/controls';
import { fullMoment, whenWords } from '@/lib/comms-words';
import type { DismissedWorkstream, WorkGroup } from '@/lib/types';
import { dismissedWords } from '@/lib/workstreams-words';
import { FirstFew } from './WorkItems';

const FEW = 10;
/** So many names stand beside the number while the list is folded. */
const NAMES = 6;

interface Away {
  id: string;
  name: string;
  meta?: string;
  metaTitle?: string;
}

/** What the person took out of the list, behind one line, and the way back for each. */
function AwayList({ kind, label, lines, press, offline, onBack }: {
  kind: 'dismissed' | 'hidden'; label: string; lines: readonly Away[]; press: string; offline: boolean; onBack: (id: string) => void;
}) {
  const [shown, setShown] = useState(false);
  const box = useRef<HTMLElement>(null);
  if (lines.length === 0) return null;
  const back = (id: string, at: number) => {
    onBack(id);
    // Its line is gone by then, and the next one stands in its place
    requestAnimationFrame(() => {
      const presses = [...box.current?.querySelectorAll<HTMLElement>('[data-work-back]') ?? []];
      (presses[Math.min(at, presses.length - 1)] ?? box.current?.querySelector('button'))?.focus({ preventScroll: true });
    });
  };
  return (
    <section ref={box} data-work-away={kind} data-count={lines.length} aria-label={label}>
      <button type="button" className="work-fold hover:text-[var(--ink-secondary)]" aria-expanded={shown} onClick={() => setShown(!shown)}>
        <ChevronRight className="size-3.5" strokeWidth={1.8} aria-hidden />
        <span className="min-w-0 truncate"><b>{label}</b>{!shown && <>&ensp;{lines.slice(0, NAMES).map(({ name }) => name).join(', ')}</>}</span>
      </button>
      {shown && (
        <div className="pr-1.5 pb-2 pl-10 max-md:pl-9">
          <FirstFew of={lines} few={FEW} className="-ml-3 max-md:-ml-4 pointer-coarse:-ml-4">
            {(some) => (
              <ul>
                {some.map(({ id, name, meta, metaTitle }, at) => (
                  <li key={id} data-work-gone={id} className="flex min-h-11 items-center gap-3 border-b border-[var(--hairline)] py-1.5 last:border-b-0">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] leading-[18px] text-[var(--ink-secondary)]" title={name}>{name}</p>
                      {meta && <p className="truncate text-[12px] leading-[17px] text-[var(--ink-tertiary)]" title={metaTitle}>{meta}</p>}
                    </div>
                    <Button type="button" variant="ghost" leadingIcon={Undo2} disabled={offline} aria-label={`${press}: ${name}`} data-work-back="" className="shrink-0" onClick={() => back(id, at)}>{press}</Button>
                  </li>
                ))}
              </ul>
            )}
          </FirstFew>
        </div>
      )}
    </section>
  );
}

export function DismissedList({ dismissed, nameOf, groupName, nowMs, offline, onRestore }: {
  dismissed: readonly DismissedWorkstream[];
  /** The name of a workstream or of a dismissed one, for a duplicate of it. */
  nameOf: (id: string) => string | undefined;
  groupName: (groupId: string) => string;
  nowMs: number;
  offline: boolean;
  onRestore: (one: DismissedWorkstream) => void;
}) {
  return (
    <AwayList
      kind="dismissed"
      label={`${dismissed.length} dismissed`}
      lines={dismissed.map((one) => ({
        id: one.id, name: one.name, metaTitle: fullMoment(one.at),
        meta: [groupName(one.groupId), dismissedWords(one, nameOf), whenWords(one.at, nowMs)].filter(Boolean).join(' · '),
      }))}
      press="Bring back"
      offline={offline}
      onBack={(id) => {
        const one = dismissed.find((other) => other.id === id);
        if (one) onRestore(one);
      }}
    />
  );
}

export function HiddenGroups({ groups, offline, onShow }: { groups: readonly WorkGroup[]; offline: boolean; onShow: (group: WorkGroup) => void }) {
  return (
    <AwayList
      kind="hidden"
      label={`${groups.length} hidden ${groups.length === 1 ? 'group' : 'groups'}`}
      lines={groups}
      press="Show again"
      offline={offline}
      onBack={(id) => {
        const one = groups.find((other) => other.id === id);
        if (one) onShow(one);
      }}
    />
  );
}
