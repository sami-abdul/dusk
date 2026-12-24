import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, CheckCheck, Clock, ExternalLink, Loader2, RefreshCw, RotateCcw } from 'lucide-react';
import { alertInfo, BRAND, canCheckAgain, closesByItself, onlyClosesByItself, type AlertFix } from '@dusk/shared';
import { SNOOZE_CHOICES } from '@/components/inbox/card-actions';
import { buildCardStatusGuard, buildUndoCardStatusGuard } from '@/components/inbox/CardDetail';
import { ConnectMachine } from '@/components/inbox/ConnectMachine';
import { PhoneCardHead } from '@/components/inbox/PhoneCardHead';
import { GlassButtonGroup, GlassButtonGroupItem } from '@/components/liquid-glass/glass-button-group';
import { SignalMeter } from '@/components/SignalMeter';
import { Button } from '@/components/ui/button';
import { MenuContent } from '@/components/Menu';
import { DropdownLabel, DropdownMenu, DropdownTrigger } from '@/components/ui/dropdown';
import { MenuItem } from '@/components/ui/menu-item';
import { useActionFeedback } from '@/hooks/useActionFeedback';
import { useFinger } from '@/hooks/useMediaQuery';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { api, ApiError, formatLocalTime } from '@/lib/api';
import { cardSource } from '@/lib/card-kinds';
import { cardToast, cardToastRef } from '@/lib/cardToast';
import { closedReason, isOver } from '@/lib/closed-reason';
import { capital, momentWords, plannedWords, sinceWords, whenWords } from '@/lib/comms-words';
import { plansPage, saidByServer, type Source } from '@/lib/environments-api';
import { isOverlayTarget, isPlainKey, isTypingTarget } from '@/lib/key-scope';
import { isShortcutSuppressedAfterInvoluntaryBlur } from '@/lib/shortcut-guard';
import type { DashboardSnapshot, InboxCard } from '@/lib/types';
import { getUrgencyLevel } from '@/lib/urgency';
import { cn } from '@/lib/utils';

export interface AlertCardProps {
  card: InboxCard;
  nowMs: number;
  /** False while another surface owns the keyboard (batch select, the palette). */
  keysEnabled: boolean;
  onSnapshot: (snapshot: DashboardSnapshot) => void;
  /** Opens Settings on Connectors, at the row of this tool or at the top. */
  onOpenConnectors?: (toolId: string | null) => void;
  /** Opens Settings on the tidying plan picker. */
  onOpenTidyingPlan?: () => void;
  onBack?: () => void;
}

/**
 * A card about what the inbox itself runs on: a plan that is signed out, a tool that stopped, a machine
 * that has to be connected again. No agent waits for an answer to it, so it says what is wrong, what that
 * means and the one thing to press. It closes when its cause is gone, and until then it can only be put off.
 */
export function AlertCard({ card, nowMs, keysEnabled, onSnapshot, onOpenConnectors, onOpenTidyingPlan, onBack }: AlertCardProps) {
  const phone = usePhoneLayout();
  const touch = useFinger();
  const actions = useActionFeedback();
  const [more, setMore] = useState(false);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  /** What the last "Check again" found, while the card stays open. */
  const [found, setFound] = useState<{ words: string; at?: string | null } | null>(null);

  const { fix, since } = alertInfo(card);
  const open = card.status === 'open';
  // Whoever wants no tidying or not that machine, or no longer uses what brings nothing new, may be done with the card. Any other says that something is broken.
  const canClose = !onlyClosesByItself(card);
  // A machine that has to be connected again is no stored card, so there is nothing to put off.
  const canSnooze = !(card.metadata.environment as Partial<Source> | undefined)?.signIn;
  const over = isOver(card);
  const moving = actions.busyAction('status');
  const checking = actions.isBusy('check');

  const failed = (title: string, error: unknown) => {
    const changed = error instanceof ApiError && error.status === 409;
    cardToast.error(changed ? 'This card just changed' : title, { ...cardToastRef(card), description: saidByServer(error) });
    if (changed) void api.getSnapshot().then(onSnapshot, () => undefined);
  };
  const move = (status: 'done' | 'snoozed' | 'open', title: string, opts: { note?: string; snoozedUntil?: string } = {}) =>
    actions.runAction('status', status, async () => {
      const { snapshot } = await api.setCardStatus(card.id, status, { ...opts, ...buildCardStatusGuard(card) });
      const undo = buildUndoCardStatusGuard(card, status, snapshot);
      onSnapshot(snapshot);
      cardToast(title, {
        ...cardToastRef(card),
        description: opts.snoozedUntil ? `Back ${plannedWords(opts.snoozedUntil, Date.now())}` : card.title,
        ...(status !== 'open' && {
          action: {
            label: 'Undo',
            onAction: () => api.setCardStatus(card.id, 'open', undo)
              .then((back) => onSnapshot(back.snapshot), (error: unknown) => failed('Could not undo', error)),
          },
        }),
      });
    }, { onError: (error) => failed('That did not work', error) });
  const done = () => void move('done', 'Marked done', { note: 'marked_done_in_inbox' });
  const snooze = (until: string) => void move('snoozed', 'Card snoozed', { snoozedUntil: until });

  const checkAgain = () => void actions.runAction('check', 'check', async () => {
    setFound(null);
    const { state, checkedAt, snapshot } = await api.checkAlert(card.id);
    onSnapshot(snapshot);
    // Once it works the card closes, and the inbox says so.
    if (state === 'checking') setFound({ words: 'This takes longer than usual. The card closes by itself when it works again.' });
    if (state === 'same') setFound({ words: 'No change yet.', at: checkedAt });
  }, {
    onError: (error) => {
      setFound({ words: saidByServer(error) });
      if (error instanceof ApiError && error.status === 409) void api.getSnapshot().then(onSnapshot, () => undefined);
    },
  });

  // E is Done on every card that has it.
  const doneRef = useRef(done);
  doneRef.current = done;
  useEffect(() => {
    if (!keysEnabled || !open || !canClose) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key.toLowerCase() !== 'e' || !isPlainKey(event) || event.shiftKey) return;
      if (isShortcutSuppressedAfterInvoluntaryBlur() || isTypingTarget(event.target) || isOverlayTarget(event.target)) return;
      event.preventDefault();
      doneRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keysEnabled, open, canClose]);

  const level = getUrgencyLevel(card, nowMs);
  // Since when it does not work, or when a card came that is about no fault or whose fault is over.
  const lasts = closesByItself(card) && !over;
  const shownAt = (lasts && since) || card.askCreatedAt;
  const time = capital((lasts ? sinceWords : momentWords)(shownAt, nowMs));
  const fullTime = formatLocalTime(shownAt);
  const roomy = phone ? 'h-11 w-full' : undefined;

  return (
    <div data-card-detail data-alert-card data-card-id={card.id} data-card-kind={card.kind} className="flex min-h-0 flex-1 flex-col">
      {phone ? (
        <PhoneCardHead
          title={cardSource(card)}
          meta={time}
          headline={card.title}
          level={level}
          open={open}
          priority={card.priority}
          busy={moving !== null}
          finishing={moving === 'done'}
          threadUrl={null}
          thread={null}
          more={more}
          onMore={setMore}
          moreRef={moreRef}
          onBack={onBack}
          onDone={canClose ? done : undefined}
          onSnooze={canSnooze ? snooze : undefined}
        />
      ) : (
        <header
          data-card-header
          className="flex min-h-12 shrink-0 items-center gap-2.5 border-b border-[var(--hairline)] px-3 py-1.5 sm:px-4"
        >
          {onBack && (
            <Button type="button" size="icon-compact" variant="ghost" aria-label="Back to Needs you" className="shrink-0 lg:hidden" onClick={onBack}>
              <ArrowLeft />
            </Button>
          )}
          {open && <SignalMeter level={level} />}
          <div data-card-title-block className="min-w-0 flex-1">
            <h2 data-card-source className="truncate text-[13.5px] leading-[18px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 600' }}>
              {cardSource(card)}
            </h2>
            <p data-card-context className="truncate text-[11.5px] leading-[16px] text-[var(--ink-tertiary)]">
              <time dateTime={shownAt} title={fullTime}>{time}</time>
            </p>
          </div>
          {open && (canClose || canSnooze) && (
            // The glass is white unless it is given a colour: the raised surface keeps it in the theme.
            <GlassButtonGroup aria-label="Card actions" size={touch ? 'lg' : 'sm'} className="shrink-0 bg-[var(--surface-raised)] text-[var(--ink)]">
              {canClose && (
                <GlassButtonGroupItem data-action="done" disabled={moving !== null} onClick={done}>
                  {moving === 'done' ? <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden /> : <CheckCheck className="size-3.5" aria-hidden />}
                  <span className="ml-1.5 text-[12.5px]">Done</span>
                </GlassButtonGroupItem>
              )}
              {canSnooze && (
                <DropdownMenu size="compact">
                  <DropdownTrigger
                    render={
                      <GlassButtonGroupItem data-action="snooze" disabled={moving !== null}>
                        {moving === 'snoozed' ? <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden /> : <Clock className="size-3.5" aria-hidden />}
                        <span className="ml-1.5 text-[12.5px]">Snooze</span>
                      </GlassButtonGroupItem>
                    }
                  />
                  <MenuContent align="end">
                    <DropdownLabel>Snooze until</DropdownLabel>
                    {SNOOZE_CHOICES.map((choice, index) => (
                      <MenuItem key={choice.label} index={index} label={choice.label} onSelect={() => snooze(choice.until())} />
                    ))}
                  </MenuContent>
                </DropdownMenu>
              )}
            </GlassButtonGroup>
          )}
        </header>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-5 pb-[max(24px,env(safe-area-inset-bottom))] sm:px-6 sm:pt-7">
        <article className="mx-auto w-full max-w-[640px]">
          <h3 className="text-[19px] leading-[26px] text-balance text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>
            {card.title}
          </h3>
          {card.body.split(/\n{2,}/).map((words) => (
            <p key={words} className="mt-2 text-[14px] leading-[21px] text-pretty [overflow-wrap:anywhere] text-[var(--ink-secondary)]">{words}</p>
          ))}

          {!open && (
            <div
              data-reopen-bar
              className="mt-5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--hairline)] bg-[var(--surface-subtle)] px-3 py-2 text-[12.5px] leading-[18px] text-[var(--ink-secondary)]"
            >
              <span>
                {card.status === 'snoozed'
                  ? `Snoozed${card.snoozedUntil ? ` until ${plannedWords(card.snoozedUntil, nowMs)}` : ''}`
                  : [card.status === 'hidden' ? 'Hidden' : 'Done', closedReason(card.resolutionNote)].filter(Boolean).join(' · ')}
              </span>
              {!over && (
                <Button type="button" size="compact" variant="secondary" leadingIcon={RotateCcw}
                  loading={moving === 'open'} disabled={moving !== null} onClick={() => void move('open', 'Card reopened')}>
                  {card.status === 'snoozed' ? 'Bring it back now' : 'Reopen'}
                </Button>
              )}
            </div>
          )}

          {!over && (
            <div className={cn('mt-5 flex gap-2', phone ? 'flex-col' : 'flex-wrap items-center')}>
              {fix && <FixButton fix={fix} className={roomy} onOpenConnectors={onOpenConnectors} onOpenTidyingPlan={onOpenTidyingPlan} />}
              {canCheckAgain(card) && (
                <Button type="button" variant="secondary" data-check-again className={roomy} leadingIcon={RefreshCw} loading={checking} onClick={checkAgain}>
                  Check again
                </Button>
              )}
            </div>
          )}
          <p role="status" data-check-result className="mt-3 text-[13px] leading-[19px] text-[var(--ink-secondary)] empty:hidden">
            {checking
              ? `${BRAND.name} is checking.`
              : found && `${found.words}${found.at ? ` Last checked ${whenWords(found.at, nowMs)}.` : ''}`}
          </p>
        </article>
      </div>
    </div>
  );
}

/** The one button that puts the cause right, or leads to where that is done. */
function FixButton({ fix, className, onOpenConnectors, onOpenTidyingPlan }: {
  fix: AlertFix; className?: string;
} & Pick<AlertCardProps, 'onOpenConnectors' | 'onOpenTidyingPlan'>) {
  if (fix.to === 'connect') return <ConnectMachine machine={fix.machine ?? ''} className={className} />;
  if (fix.to === 'connections') {
    return <Button asChild className={className}><a data-alert-fix href="?view=settings&tab=connections">{fix.text}</a></Button>;
  }
  if (fix.to === 't3-plans') {
    return (
      <Button asChild className={className} trailingIcon={ExternalLink}>
        <a data-alert-fix href={plansPage(fix.machine ?? '')} target="_blank" rel="noopener noreferrer">{fix.text}</a>
      </Button>
    );
  }
  const go = fix.to === 'connectors' ? () => onOpenConnectors?.(fix.tool ?? null) : () => onOpenTidyingPlan?.();
  return <Button type="button" data-alert-fix className={className} onClick={go}>{fix.text}</Button>;
}
