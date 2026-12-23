import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Check, ChevronRight, CircleCheck, Clock, Cloud, KeyRound, Laptop, LoaderCircle, MonitorOff, RefreshCw, Server, Unplug, Waypoints,
  type LucideIcon,
} from 'lucide-react';
import { BRAND, type HealthCheck, type MachineHealth, type T3Health } from '@dusk/shared';
import { ServiceLogo } from '@/components/connectors/service-logos';
import {
  agoWords, computerRows, healthEntries, healthHeadline, machineWords, planRows, toolRows,
  type HealthEntry, type HealthHeadline, type LostContact, type StateWords,
} from '@/components/health/health-words';
import { useHealthReads, type HealthReads } from '@/components/health/useHealthReads';
import { ProviderLogo } from '@/components/ProviderLogo';
import { T3CoverageBanner } from '@/components/T3CoverageBanner';
import { ToneBadge } from '@/components/ToneBadge';
import { Button } from '@/components/ui/button';
import { getActionableHealthSummary, isSnapshotStale } from '@/lib/badges';
import { SSE_HEARTBEAT_WATCHDOG_MS } from '@/lib/live-events';
import { spring } from '@/lib/springs';
import type { DashboardSnapshot } from '@/lib/types';
import { cn } from '@/lib/utils';

const SLOW_CHECK_MS = 12_000;
/** A stream that a proxy closes, or a computer that wakes up, is back within this. */
const LOST_FOR_LONG_MS = 5_000;
/** A finger needs more room than a pointer. */
const TOUCH = 'pointer-coarse:h-11 pointer-coarse:px-4';

export interface HealthViewProps {
  snapshot: DashboardSnapshot;
  /** When the page last heard from the server, while it does not hear it now. */
  lostSince: number | null;
  syncing?: boolean;
  /** Reads every source again. Resolves once the state is new, or once the person was told that it failed. */
  onCheckNow: () => Promise<void> | void;
  onOpenSettings: (section: 'connections' | 'connectors') => void;
  nowMs?: number;
}

export function HealthView({ lostSince, ...props }: HealthViewProps) {
  const { snapshot } = props;
  const lost = lostSince !== null;
  const [long, setLong] = useState(lost && Date.now() - lostSince > SSE_HEARTBEAT_WATCHDOG_MS);
  useEffect(() => {
    if (!lost) return setLong(false);
    const timer = window.setTimeout(() => setLong(true), LOST_FOR_LONG_MS);
    return () => window.clearTimeout(timer);
  }, [lost]);
  // After every check of the server, and when T3 comes or goes, the tools and plans are read again.
  const reads = useHealthReads({ at: `${snapshot.syncedAt} ${snapshot.t3?.state}`, lost });
  return <HealthPage {...props} lost={lost ? { since: lostSince, long } : null} reads={reads} />;
}

const HEADLINES: Record<HealthHeadline['kind'], { icon: LucideIcon; spin?: boolean }> = {
  ok: { icon: CircleCheck }, connecting: { icon: LoaderCircle, spin: true }, offline: { icon: MonitorOff }, lost: { icon: Unplug }, stale: { icon: Clock },
};
const ENTRY_ICONS: Record<'t3' | 'machine' | 'account', LucideIcon> = { t3: Waypoints, machine: Laptop, account: KeyRound };
const MACHINE_ICONS: Record<MachineHealth['kind'], LucideIcon> = { desktop: Laptop, server: Server, cloud: Cloud };

/** A 32 px tile, the size of a tool's logo. */
function Tile({ icon: Icon, className }: { icon: LucideIcon; className?: string }) {
  return (
    <span aria-hidden className={cn('flex size-8 shrink-0 items-center justify-center rounded-lg', className ?? 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)]')}>
      <Icon className="size-4" />
    </span>
  );
}

function Headline({ headline }: { headline: HealthHeadline }) {
  const { icon: Icon, spin } = HEADLINES[headline.kind];
  const ok = headline.kind === 'ok';
  return (
    <div
      data-health-headline={headline.kind}
      className={cn(
        'flex items-center gap-3.5 rounded-2xl border px-5 py-4',
        ok ? 'border-[var(--ok-edge)] bg-[var(--ok-soft)]' : 'border-[var(--hairline)] bg-[var(--surface-muted)]'
      )}
    >
      <Icon aria-hidden className={cn('size-5 shrink-0', ok ? 'text-[var(--ok-ink)]' : 'text-[var(--ink-secondary)]', spin && 'motion-safe:animate-spin')} />
      <div className="min-w-0">
        <p className="text-[14px] leading-[20px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>{headline.title}</p>
        <p className="mt-0.5 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">{headline.line}</p>
      </div>
    </div>
  );
}

function EntryRow({ entry, onFix }: { entry: HealthEntry; onFix: HealthViewProps['onOpenSettings'] }) {
  const { fix, picture } = entry;
  return (
    <li data-health-entry={entry.id} data-tone={entry.tone} className="flex flex-wrap items-center gap-x-3 gap-y-2.5 px-5 py-3.5">
      {'tool' in picture ? (
        <ServiceLogo id={picture.tool} name={picture.name} />
      ) : (
        <Tile
          icon={ENTRY_ICONS[picture.icon]}
          className={entry.tone === 'urgent' ? 'bg-[var(--u-urgent-soft)] text-[var(--u-urgent-ink)]' : 'bg-[var(--u-high-soft)] text-[var(--u-high-ink)]'}
        />
      )}
      <Words title={entry.title} line={entry.line} />
      {fix && (
        <Button type="button" size="compact" variant="secondary" className={TOUCH} data-health-fix={fix.to} onClick={() => onFix(fix.to)}>
          {fix.text}
        </Button>
      )}
    </li>
  );
}

function Words({ title, tag, line }: { title: string; tag?: string; line?: string | null }) {
  return (
    <div className="min-w-0 flex-1 basis-40 [overflow-wrap:anywhere]">
      <p className="text-[13.5px] leading-[20px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 560' }}>
        {title}
        {tag && <span className="ml-2 text-[12px] text-[var(--ink-tertiary)]" style={{ fontVariationSettings: '"wght" 420' }}>{tag}</span>}
      </p>
      {line && <p className="text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">{line}</p>}
    </div>
  );
}

function Section({ id, title, action, children }: { id: string; title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={`health-${id}`} data-health-section={id} className="rounded-2xl border border-[var(--hairline)] bg-[var(--surface)]">
      <div className="flex min-h-[52px] items-center justify-between gap-3 px-5 py-2.5">
        <h2 id={`health-${id}`} className="text-[14px] leading-[20px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>{title}</h2>
        {action}
      </div>
      <div className="border-t border-[var(--hairline)]">{children}</div>
    </section>
  );
}

/** A machine, a tool or a plan: its picture, its name with one line, and how it stands. */
function StateRow({ id, picture, name, tag, words, lost }: {
  id: string;
  picture: ReactNode;
  name: string;
  tag?: string;
  words: StateWords;
  lost: boolean;
}) {
  // Nothing is shown as good while the page cannot know it.
  const ok = words.tone === 'ok' && !lost;
  return (
    <li data-health-row={id} className="flex items-center gap-3 px-5 py-3">
      {picture}
      <Words title={name} tag={tag} line={words.line} />
      <ToneBadge
        tone={ok ? 'ok' : words.tone === 'high' ? 'high' : 'neutral'}
        icon={ok && <Check className="size-2.5" strokeWidth={2.5} aria-hidden />}
        className="shrink-0"
      >
        {words.state}
      </ToneBadge>
    </li>
  );
}

const Rows = ({ children }: { children: ReactNode }) => <ul className="divide-y divide-[var(--hairline)]">{children}</ul>;

const Manage = ({ what, onClick }: { what: string; onClick: () => void }) => (
  <Button type="button" size="compact" variant="ghost" className={cn('-mr-2', TOUCH)} onClick={onClick}>{what}</Button>
);

function Machines({ t3, lost, nowMs, onManage }: { t3: T3Health; lost: boolean; nowMs: number; onManage: () => void }) {
  return (
    <Section id="machines" title="Machines" action={<Manage what="Manage machines" onClick={onManage} />}>
      <Rows>
        {t3.machines.map((machine) => (
          <StateRow
            key={machine.id}
            id={machine.id}
            picture={<Tile icon={MACHINE_ICONS[machine.kind]} />}
            name={machine.name}
            tag={machine.thisDevice ? `${BRAND.name} runs here` : undefined}
            words={machineWords(machine, { otherProfile: t3.otherProfile, nowMs })}
            lost={lost}
          />
        ))}
      </Rows>
    </Section>
  );
}

/** What the agents of this computer check on their own. Only a computer with their kit has any. */
function MoreChecks({ rows, nowMs }: { rows: HealthCheck[]; nowMs: number }) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  return (
    <section className="rounded-2xl border border-[var(--hairline)] bg-[var(--surface)]">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panel}
        data-health-more
        onClick={() => setOpen((was) => !was)}
        className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-2xl px-5 py-2.5 text-left text-[13px] text-[var(--ink-secondary)] outline-none hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand)]"
      >
        More checks on this computer ({rows.length})
        <ChevronRight aria-hidden className={cn('size-4 shrink-0 text-[var(--ink-tertiary)] transition-transform', open && 'rotate-90')} />
      </button>
      <div id={panel}>
        <AnimatePresence initial={false}>
          {open && (
            <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={spring.fast} className="overflow-hidden">
              <ul className="divide-y divide-[var(--hairline)] border-t border-[var(--hairline)]">
                {rows.map((row) => (
                  <li key={row.id} className="flex items-start justify-between gap-4 px-5 py-2.5">
                    <Words title={row.name} line={row.summary} />
                    <span className="shrink-0 text-[12px] leading-[20px] tabular-nums text-[var(--ink-tertiary)]">{agoWords(row.lastCheckedAt, nowMs)}</span>
                  </li>
                ))}
              </ul>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </section>
  );
}

/** The page itself. `reads` holds the tools and plans, which the page asks for on its own. */
export function HealthPage({ snapshot, lost: contact, syncing = false, onCheckNow, onOpenSettings, nowMs = Date.now(), reads }: Omit<HealthViewProps, 'lostSince'> & {
  lost: LostContact | null;
  reads: HealthReads;
}) {
  const lost = contact !== null;
  const { t3, syncedAt } = snapshot;
  const entries = useMemo(() => healthEntries(getActionableHealthSummary(snapshot)), [snapshot]);
  const headline = healthHeadline({ t3, entries: entries.length, lost: contact, syncedAt, stale: isSnapshotStale(syncedAt, nowMs), nowMs });
  const tools = toolRows(reads.tools, reads.whatsapp);
  const plans = reads.plans ? planRows(reads.plans, nowMs) : [];
  const { host, more } = computerRows(snapshot.health);

  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!syncing) return setSlow(false);
    const timer = window.setTimeout(() => setSlow(true), SLOW_CHECK_MS);
    return () => window.clearTimeout(timer);
  }, [syncing]);
  const check = async () => {
    await onCheckNow();
    await reads.refresh(true);
  };

  return (
    <div className="ci-view-reveal h-full overflow-y-auto px-4 py-6 sm:px-8">
      <div className="mx-auto max-w-4xl space-y-4 pb-8">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-1">
          <div className="min-w-0">
            <h1 className="font-display text-[22px] text-[var(--ink)]">Health</h1>
            <p data-health-checked className="mt-0.5 text-[12.5px] leading-[18px] text-[var(--ink-tertiary)]">
              <span role="status">{syncing && slow && 'Still checking. This takes longer than usual.'}</span>
              {!(syncing && slow) && `Checked ${agoWords(syncedAt, nowMs) ?? 'a while ago'}`}
            </p>
          </div>
          <Button type="button" size="compact" variant="secondary" leadingIcon={RefreshCw} loading={syncing} disabled={lost} className={TOUCH} data-health-sync onClick={() => void check()}>
            Check now
          </Button>
        </div>

        <div role="status">{headline && <Headline headline={headline} />}</div>
        {entries.length > 0 && (
          <section
            aria-labelledby="health-entries"
            data-health-entries={entries.length}
            className={cn('rounded-2xl border bg-[var(--surface)]', entries[0].tone === 'urgent' ? 'border-[var(--u-urgent-edge)]' : 'border-[var(--u-high-edge)]')}
          >
            <h2 id="health-entries" className="px-5 py-3.5 text-[14px] leading-[20px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>
              {entries.length === 1 ? '1 thing needs a look' : `${entries.length} things need a look`}
            </h2>
            <ul className="divide-y divide-[var(--hairline)] border-t border-[var(--hairline)]">
              {entries.map((entry) => <EntryRow key={entry.id} entry={entry} onFix={onOpenSettings} />)}
            </ul>
          </section>
        )}
        <T3CoverageBanner coverage={snapshot.t3Coverage} />

        {t3 && t3.machines.length > 0 && <Machines t3={t3} lost={lost} nowMs={nowMs} onManage={() => onOpenSettings('connections')} />}

        {/* What comes from its own reads waits for all of them, so nothing here moves as they come in. */}
        {reads.ready && (
          <>
            {(reads.tools || reads.toolsFailed) && (
              <Section
                id="tools"
                title="Tools"
                action={<Manage what={tools.length > 0 ? 'Manage tools' : 'Open tools'} onClick={() => onOpenSettings('connectors')} />}
              >
                {tools.length > 0 ? (
                  <Rows>
                    {tools.map((tool) => (
                      <StateRow key={tool.id} id={tool.id} picture={<ServiceLogo id={tool.id} name={tool.name} />} name={tool.name} words={tool} lost={lost} />
                    ))}
                  </Rows>
                ) : (
                  <p className="px-5 py-3.5 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
                    {reads.tools
                      ? 'No tool is connected. Connect GitHub, Linear or another one, and what waits on you there comes in here.'
                      : `Your tools could not be read just now. ${BRAND.name} tries again by itself.`}
                  </p>
                )}
              </Section>
            )}
            {plans.length > 0 && (
              <Section id="plans" title="Plans in T3">
                {!reads.plans?.live && (
                  <p className="border-b border-[var(--hairline)] px-5 py-3 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]">
                    T3 did not send this just now, so it may be out of date.
                  </p>
                )}
                <Rows>
                  {plans.map((plan) => (
                    <StateRow
                      key={plan.id}
                      id={plan.id}
                      picture={
                        <ProviderLogo
                          driver={plan.driver}
                          fallbackText={plan.badge}
                          fallbackColor={plan.color}
                          size={18}
                          className="flex size-8 shrink-0 items-center justify-center rounded-lg text-[11px] font-bold text-white data-[provider-logo]:bg-[var(--surface)] data-[provider-logo]:shadow-[inset_0_0_0_1px_var(--hairline-strong)]"
                        />
                      }
                      name={plan.name}
                      words={plan}
                      lost={lost}
                    />
                  ))}
                </Rows>
              </Section>
            )}
          </>
        )}

        {more.length > 0 && <MoreChecks rows={more} nowMs={nowMs} />}
        {host && (
          <p data-health-host className="px-1 text-[12.5px] leading-[18px] text-[var(--ink-tertiary)]">
            {BRAND.name} runs on {host.name}. {host.summary}
          </p>
        )}
      </div>
    </div>
  );
}
