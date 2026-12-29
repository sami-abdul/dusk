import { useRef, useState, type ReactNode } from 'react';
import { ChevronDown, Search, Smartphone } from 'lucide-react';
import { BRAND } from '@dusk/shared';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { FluidLabel } from '@/components/FluidLabel';
import { MaintenanceButton } from '@/components/maintenance/MaintenanceButton';
import { Menu, MenuContent } from '@/components/Menu';
import { PhoneDialog } from '@/components/onboarding/PhoneReminder';
import { TidyNowButton, type TidyNow } from '@/components/tidying/TidyNowButton';
import { Button } from '@/components/ui/button';
import { DropdownSeparator, DropdownTrigger } from '@/components/ui/dropdown';
import { MenuItem } from '@/components/ui/menu-item';
import { Tooltip } from '@/components/ui/tooltip';
import { useFluidHover, useRegisterFluidHoverItem } from '@/hooks/use-fluid-hover';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import type { T3Place } from '@/lib/inside-t3';
import { KeyCaps } from '@/lib/key-cap';
import { keysHere } from '@/lib/keys';
import { cn } from '@/lib/utils';
import './inside-t3.css';

/** A page of Dusk, as a tab. */
export interface RowTab extends T3Place {
  /** What its count means, and how much it presses. */
  tip?: string;
  badge: string;
  /** What a green dot stands for there. */
  dot?: string;
}

function Tab({ tab, index, registerItem, onClick }: {
  tab: RowTab;
  index: number;
  registerItem: (index: number, el: HTMLElement | null) => void;
  onClick: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useRegisterFluidHoverItem(registerItem, index, ref);
  const count = tab.count > 0 && (
    <span
      data-badge-count={tab.count}
      aria-label={tab.tip ?? `${tab.count} waiting`}
      className={cn('inline-flex h-[17px] min-w-[17px] items-center justify-center rounded-full px-1 font-mono text-[10.5px] leading-none tabular-nums', tab.badge)}
    >
      {tab.count}
    </span>
  );
  return (
    <button
      ref={ref}
      type="button"
      data-nav={tab.id}
      aria-current={tab.here ? 'page' : undefined}
      onClick={onClick}
      className={cn(
        'focus-ring-on-top relative z-10 flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2 text-[12.5px] transition-colors pointer-coarse:h-9 max-[720px]:px-1.5',
        tab.here ? 'bg-[var(--selected)] text-[var(--ink)]' : 'text-[var(--ink-secondary)] hover:text-[var(--ink)]'
      )}
    >
      <FluidLabel active={tab.here}>{tab.name}</FluidLabel>
      {count && (tab.tip ? <Tooltip content={tab.tip} side="bottom">{count}</Tooltip> : count)}
      {tab.dot && <span role="img" aria-label={tab.dot} data-nav-dot className="size-2 rounded-full bg-[var(--done)] ring-1 ring-[var(--ok)]" />}
    </button>
  );
}

/** The pages of Dusk where T3 does not draw them itself. */
function Tabs({ tabs, onGo }: { tabs: RowTab[]; onGo: (id: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(ref, { axis: 'x' });
  return (
    <nav aria-label="Primary navigation" className="scrollbar-hide min-w-0 overflow-x-auto">
      <div ref={ref} {...hover.handlers} className="relative flex w-max items-center gap-0.5">
        <FluidHoverHighlight hover={hover} className="rounded-lg" />
        {tabs.map((tab, index) => <Tab key={tab.id} tab={tab} index={index} registerItem={hover.registerItem} onClick={() => onGo(tab.id)} />)}
      </div>
    </nav>
  );
}

function Groups({ groups, chosen, onChoose }: { groups: { value: string; label: string }[]; chosen: string; onChoose: (value: string) => void }) {
  const at = groups.findIndex(({ value }) => value === chosen);
  return (
    <Menu size="compact">
      <DropdownTrigger
        render={(
          <button
            type="button"
            data-groups
            aria-label={`Groups, ${groups[at]?.label ?? ''} chosen`}
            className="focus-ring-on-top flex h-7 min-w-14 items-center gap-1 rounded-lg px-2 text-[12.5px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)] data-[state=open]:bg-[var(--hover)] pointer-coarse:h-9"
          >
            <span className="max-w-40 truncate">{groups[at]?.label}</span>
            <ChevronDown className="size-3.5 shrink-0 text-[var(--ink-tertiary)]" aria-hidden />
          </button>
        )}
      />
      <MenuContent align="start" collisionPadding={8} checkedIndex={at < 0 ? undefined : at} className="w-[220px]">
        {groups.map(({ value, label }, index) => (
          <MenuItem key={value} index={index} label={label} checked={index === at} data-workspace={value} onSelect={() => onChoose(value)} />
        ))}
      </MenuContent>
    </Menu>
  );
}

/** The reminder of the side bar, as a small button. Its menu hides it for good. */
function Phone({ show, onDismiss }: { show: boolean; onDismiss: () => void }) {
  const [open, setOpen] = useState(false);
  const name = `${BRAND.name} on your phone`;
  return (
    <>
      {show && (
        <Menu size="compact">
          <Tooltip content={name}>
            <DropdownTrigger render={<Button type="button" size="icon-compact" variant="ghost" aria-label={name} data-onb-phone-pill><Smartphone /></Button>} />
          </Tooltip>
          <MenuContent align="end" collisionPadding={8} className="w-[220px]">
            <MenuItem index={0} label="Scan a code to open it there" data-onb-phone-open onSelect={() => setOpen(true)} />
            <DropdownSeparator />
            <MenuItem index={1} label="Hide this reminder" data-onb-phone-dismiss onSelect={onDismiss} />
          </MenuContent>
        </Menu>
      )}
      {/* The window says that the phone is signed in, so it stays until the person closes it. */}
      {open && <PhoneDialog onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * The one slim row over the page in T3's window, in place of the side bar. T3 has a side bar of its own and draws the pages
 * as tabs in its head, so they stand here only where it does not. All else of the side bar is here: the groups as a menu,
 * the search, "Tidy now", the maintenance agent, the small buttons and the reminder of the phone.
 */
export function T3Row({ tabs, onGo, groups, chosenGroup, onGroup, reconnecting, onSearch, tidyNow, small, touch, phone, inert }: {
  /** Null where T3 draws them, or has not said yet whether it does. */
  tabs: RowTab[] | null;
  onGo: (id: string) => void;
  groups: { value: string; label: string }[];
  chosenGroup: string;
  onGroup: (value: string) => void;
  reconnecting: boolean;
  onSearch: () => void;
  tidyNow: TidyNow;
  /** The small buttons, which the side bar has too. */
  small: ReactNode;
  touch: boolean;
  phone: { show: boolean; onDismiss: () => void };
  inert: boolean;
}) {
  // With the tabs in it, only a wide row has room for words on its buttons.
  const slim = useMediaQuery('(max-width: 720px)') && tabs !== null;
  const roomy = useMediaQuery(tabs ? '(min-width: 1040px)' : '(min-width: 720px)');
  return (
    <header data-t3-row inert={inert || undefined} className={cn('t3-row flex shrink-0 items-center', slim ? 'px-1' : 'gap-1 px-2')}>
      {tabs && <Tabs tabs={tabs} onGo={onGo} />}
      {tabs && !slim && groups.length > 0 && <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-[var(--hairline-strong)]" />}
      {groups.length > 0 && <Groups groups={groups} chosen={chosenGroup} onChoose={onGroup} />}
      <span className={cn('ml-auto flex shrink-0 items-center', !slim && 'gap-0.5 pl-2')}>
        {reconnecting && (
          <span data-reconnecting className="mr-1 inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--u-high-soft)] px-2 py-0.5 text-[10.5px] text-[var(--u-high-ink)]">
            <span className="ci-breathe size-1.5 rounded-full bg-[var(--u-high)]" />
            Reconnecting
          </span>
        )}
        {roomy ? (
          <button
            type="button"
            onClick={onSearch}
            data-open-palette
            className="focus-ring-on-top mr-1 flex h-7 w-44 items-center gap-2 rounded-lg border border-[var(--hairline)] bg-[var(--surface-raised)] px-2 text-[12.5px] text-[var(--ink-tertiary)] transition-colors hover:border-[var(--hairline-strong)] hover:text-[var(--ink-secondary)] pointer-coarse:h-9"
          >
            <Search className="size-3.5 shrink-0" aria-hidden />
            <span className="flex-1 text-left">Search</span>
            {!touch && <KeyCaps keys={keysHere('⌘K')} />}
          </button>
        ) : (
          <Tooltip content="Search" shortcut={touch ? undefined : keysHere('⌘K')}>
            <Button type="button" size="icon-compact" variant="ghost" aria-label="Search" data-open-palette onClick={onSearch}><Search /></Button>
          </Tooltip>
        )}
        <TidyNowButton {...tidyNow} iconOnly={!roomy} variant="ghost" data-tidy-now />
        <MaintenanceButton variant="ghost" />
        {small}
        {/* Settings has a part for the phone too. */}
        <Phone {...phone} show={phone.show && !slim} />
      </span>
    </header>
  );
}
