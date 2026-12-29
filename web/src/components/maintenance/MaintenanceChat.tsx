import { BRAND } from '@dusk/shared/brand';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, History, Loader2, MessageCircle, RotateCw, SquarePen, Unplug, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { CenterState } from '@/components/center-state';
import { toast } from '@/components/liquid-glass/glass-toast';
import { Logo } from '@/components/logos/Logo';
import { planLogo } from '@/components/logos/marks';
import { SteadyBox } from '@/components/SteadyBox';
import { Banner, BannerAction, BannerActions, BannerDescription, BannerTitle } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipGroup } from '@/components/ui/tooltip';
import { BACK, useBackLayer } from '@/hooks/useBackLayer';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { useFinger } from '@/hooks/useMediaQuery';
import { useVisualViewport } from '@/hooks/useVisualViewport';
import { failedWords } from '@/lib/access-api';
import { useAgainWhenBack } from '@/lib/away';
import { lazyPart } from '@/lib/chunk-recovery';
import { closeChat, followChat, isHere, leaveList, listChats, readChat, startOver, useMaintenanceChat } from '@/lib/maintenance-chat';
import { spring } from '@/lib/springs';
import type { MaintenanceDoor, MaintenancePlan } from '@/lib/types';
import { cn } from '@/lib/utils';
import { ChatBox } from './ChatBox';
import { AGENT, HIDDEN_WORDS, planTrouble, PREVIOUS } from './maintenance-words';

const Conversation = lazyPart(() => import('./Conversation').then((m) => ({ default: m.Conversation })));
const PreviousChats = lazyPart(() => import('./PreviousChats').then((m) => ({ default: m.PreviousChats })));
const AWAY = { x: '104%' };

/** The name of the agent, and the plan that answers. A press on it leads to the choice in Settings. */
function Head({ plan, fresh, others, touch, onOpenPlan, onGone }: {
  plan: MaintenancePlan | null;
  fresh: boolean;
  /** Whether there are previous chats. */
  others: boolean;
  touch: boolean;
  onOpenPlan: () => void;
  onGone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const logo = plan?.provider ? planLogo(plan.provider) : null;
  const again = async () => {
    setBusy(true);
    try {
      await startOver();
    } catch (err) {
      toast.error('No new chat began', { description: failedWords(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <header className="flex shrink-0 items-start gap-1 border-b border-[var(--hairline)] pt-2.5 pr-2.5 pb-2 pl-4">
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-[15px] leading-[20px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>{AGENT}</h2>
        {plan?.name && (
          <button
            type="button"
            data-maintenance-plan={plan.state}
            title={plan.line ?? undefined}
            aria-label={plan.state === 'ready'
              ? `${plan.name}${plan.model ? `, ${plan.model}` : ''} answers. Pick another plan`
              : `${plan.name}${plan.model ? `, ${plan.model}` : ''} ${plan.state === 'room' ? 'has no room now' : 'cannot answer now'}. ${plan.line ?? 'Pick another plan'}`}
            className="relative -ml-1 flex max-w-full cursor-pointer items-center gap-1.5 rounded-[6px] px-1 text-[12px] leading-[18px] text-[var(--ink-tertiary)] outline-none after:absolute after:-inset-x-1 after:-inset-y-1 hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand)] pointer-coarse:after:-inset-y-3"
            onClick={onOpenPlan}
          >
            {logo && <Logo id={logo} size={13} />}
            <span className="truncate">{[plan.name, plan.model].filter(Boolean).join(' · ')}</span>
            {plan.state !== 'ready' && <span className="shrink-0 text-[var(--u-high-ink)]">{plan.state === 'room' ? '· No room' : '· Cannot answer'}</span>}
            <ChevronRight className="-ml-0.5 size-3 shrink-0" strokeWidth={2} aria-hidden />
          </button>
        )}
      </div>
      <TooltipGroup>
        {others && (
          <Tooltip content={PREVIOUS}>
            <Button type="button" size="icon-compact" variant="ghost" aria-label={PREVIOUS} data-maintenance-chats onClick={listChats}><History /></Button>
          </Tooltip>
        )}
        {!fresh && (
          <Tooltip content="New chat">
            <Button
              type="button"
              size="icon-compact"
              variant="ghost"
              aria-label="New chat"
              loading={busy}
              data-maintenance-new
              onClick={() => {
                void again();
                onGone();
              }}
            >
              <SquarePen />
            </Button>
          </Tooltip>
        )}
        <CloseButton shortcut={touch ? undefined : 'Esc'} />
      </TooltipGroup>
    </header>
  );
}

const CloseButton = ({ shortcut }: { shortcut?: string }) => (
  <Tooltip content="Close" shortcut={shortcut}>
    <Button type="button" size="icon-compact" variant="ghost" aria-label="Close" data-maintenance-close onClick={closeChat}><X /></Button>
  </Tooltip>
);

/** The head over the list of the previous chats. The arrow leads back to the open one, and takes the focus as the list comes. */
function ListHead({ touch }: { touch: boolean }) {
  return (
    <header className="flex shrink-0 items-center gap-1 border-b border-[var(--hairline)] px-2.5 py-2.5">
      <Tooltip content="Back" shortcut={touch ? undefined : 'Esc'}>
        <Button type="button" size="icon-compact" variant="ghost" aria-label="Back to the chat" data-maintenance-back onClick={leaveList}><ArrowLeft /></Button>
      </Tooltip>
      <h2 className="min-w-0 flex-1 truncate text-[15px] leading-[20px] text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>{PREVIOUS}</h2>
      <CloseButton />
    </header>
  );
}

function Reads() {
  return (
    <div role="status" aria-label="Reading the chat" className="flex min-h-0 flex-1 items-center justify-center text-[var(--ink-tertiary)]">
      <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden />
    </div>
  );
}

export interface MaintenanceChatProps {
  phone: boolean;
  /** Another window lies over the page. */
  covered: boolean;
  /** Opens a place in the app that an answer names. On a phone it closes the chat, which lies over it. */
  onOpen: (to: MaintenanceDoor) => void;
  /** Opens the choice of the plan in Settings. */
  onOpenPlan: () => void;
}

/**
 * The chat with the maintenance agent. On a computer it lies over the right part of the page, which stays in use beside
 * it. On a phone it fills the screen. Its box is there with the first press, what was said follows once it is read.
 */
export function MaintenanceChat({ phone, covered, onOpen, onOpenPlan }: MaintenanceChatProps) {
  const touch = useFinger();
  // One by one, so that a letter in the box draws only the box
  const open = useMaintenanceChat((now) => now.open);
  const listing = useMaintenanceChat((now) => now.listing);
  const calls = useMaintenanceChat((now) => now.calls);
  const chat = useMaintenanceChat((now) => now.chat);
  const lost = useMaintenanceChat((now) => now.lost);
  const allUnsent = useMaintenanceChat((now) => now.unsent);
  const unsent = useMemo(() => allUnsent.filter((one) => isHere(one, chat)), [allUnsent, chat]);
  const panel = useRef<HTMLElement>(null);
  const [box, setBox] = useState<{ focus: () => void } | null>(null);
  const cameFrom = useRef<HTMLElement | null>(null);
  const area = useVisualViewport(open && phone);
  useFocusTrap(open && phone, panel, { autoFocus: false });
  useBackLayer(BACK.window, open && phone, closeChat);
  useBackLayer(BACK.menu, open && phone && listing, leaveList);
  useAgainWhenBack(lost, () => void readChat());

  // Open already after a reload
  useEffect(() => { if (open) followChat(); }, [open]);

  const takeFocus = () => {
    // On a phone the keyboard would cover what the chat has to say, so the person opens it with a tap
    if (box && !touch) box.focus();
    else panel.current?.focus({ preventScroll: true });
  };
  const answered = useRef(0);
  useEffect(() => {
    if (!open || calls === 0) return;
    // Search closes with the press that opens the chat. It hands the focus back in a microtask, and so it is known then where the person came from.
    queueMicrotask(() => {
      const active = document.activeElement;
      const nowhere = !active || active === document.body;
      if (answered.current !== calls) {
        answered.current = calls;
        if (!panel.current?.contains(active)) cameFrom.current = active instanceof HTMLElement && !nowhere ? active : null;
      } else if (!nowhere && active !== panel.current) return; // The box came later, and the person went on elsewhere
      takeFocus();
    });
  }, [open, calls, box, touch]);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) {
      const active = document.activeElement;
      if (!active || active === document.body || panel.current?.contains(active)) cameFrom.current?.focus({ preventScroll: true });
    }
    wasOpen.current = open;
  }, [open]);
  const wasListing = useRef(listing);
  useEffect(() => {
    // On the panel and not on "Back", whose hint would lie over the first row
    if (open && listing && !wasListing.current) panel.current?.focus({ preventScroll: true });
    else if (open && !listing && wasListing.current) takeFocus();
    wasListing.current = listing;
  }, [listing]);
  // Escape closes what lies on top, also when the focus is on the page beside it. A field there keeps its own Escape.
  useEffect(() => {
    if (!open || covered) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      const target = event.target instanceof Element ? event.target : null;
      const inside = panel.current?.contains(target) ?? false;
      if (!inside && target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], [role="listbox"]')) return;
      event.preventDefault();
      event.stopPropagation();
      if (listing) leaveList();
      else closeChat();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, covered, listing]);

  const messages = chat?.messages ?? [];
  const trouble = chat ? planTrouble(chat.plan) : null;
  const noPlan = chat?.plan.state === 'none';
  const reading = messages.findLast((one) => one.from === 'agent' && one.state === 'reading')?.id ?? null;
  const history = useMemo(() => (chat?.messages ?? []).flatMap((one) => (one.from === 'you' && one.text !== HIDDEN_WORDS ? [one.text] : [])), [chat]);

  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.section
          key="chat"
          ref={panel}
          role="dialog"
          aria-modal={phone || undefined}
          aria-label={AGENT}
          tabIndex={-1}
          inert={covered || undefined}
          data-maintenance-chat={phone ? 'page' : 'over'}
          initial={AWAY}
          animate={{ x: 0 }}
          exit={{ ...AWAY, transition: spring.moderate.exit }}
          transition={spring.moderate}
          style={phone && area ? { top: area.top, height: area.height } : undefined}
          className={cn(
            'fixed z-40 flex flex-col overflow-hidden bg-[var(--surface)] text-[var(--ink)] outline-none',
            phone
              ? 'inset-x-0 top-0 h-dvh pt-[var(--edge-top,env(safe-area-inset-top))] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]'
              : 'top-[calc(var(--away-height,0px)+max(8px,var(--edge-top,env(safe-area-inset-top))))] right-[max(8px,env(safe-area-inset-right))] bottom-[max(8px,env(safe-area-inset-bottom))] w-[400px] max-w-[calc(100vw-16px)] rounded-2xl shadow-[var(--shadow-6)]'
          )}
        >
          {listing ? <ListHead touch={touch} /> : (
            <Head
              plan={chat?.plan ?? null}
              fresh={messages.length === 0}
              others={chat !== null && (chat.previous || unsent.length < allUnsent.length)}
              touch={touch}
              onOpenPlan={onOpenPlan}
              onGone={takeFocus}
            />
          )}
          {listing ? (
            <Suspense fallback={<Reads />}><PreviousChats onGone={() => panel.current?.focus({ preventScroll: true })} /></Suspense>
          ) : !chat && lost ? (
            <CenterState data-maintenance-lost="" icon={Unplug} tone="care" title="The chat could not be read" line={`What you typed is kept. It comes back by itself once ${BRAND.name} answers.`}>
              <Button type="button" size="default" variant="secondary" leadingIcon={RotateCw} onClick={() => void readChat()}>Try again</Button>
            </CenterState>
          ) : noPlan && messages.length === 0 && unsent.length === 0 ? (
            <CenterState data-maintenance-no-plan="" icon={MessageCircle} tone="quiet" title={trouble!.title} line={trouble!.line}>
              <Button type="button" size="default" variant="primary" data-maintenance-pick onClick={onOpenPlan}>{trouble!.press}</Button>
            </CenterState>
          ) : (
            <>
              <Suspense fallback={<Reads />}>
                {/* A new one starts at its end, wherever somebody was reading in the one before */}
                {chat ? <Conversation key={chat.id} messages={messages} unsent={unsent} examples={chat.examples} planReady={chat.plan.state === 'ready'} onOpen={onOpen} onWrite={() => box?.focus()} onGone={takeFocus} /> : <Reads />}
              </Suspense>
              <div data-maintenance-foot className="shrink-0 px-2.5 pt-1 pb-[max(10px,env(safe-area-inset-bottom))]">
                {trouble && (
                  <Banner status="warning" size="compact" className="mb-2" data-maintenance-trouble={chat!.plan.state}>
                    <BannerTitle>{trouble.title}</BannerTitle>
                    <BannerDescription>{trouble.line}</BannerDescription>
                    <BannerActions><BannerAction variant="secondary" onClick={onOpenPlan}>{trouble.press}</BannerAction></BannerActions>
                  </Banner>
                )}
                {!noPlan && <SteadyBox><ChatBox ref={setBox} reading={reading} history={history} /></SteadyBox>}
              </div>
            </>
          )}
        </motion.section>
      )}
    </AnimatePresence>
  );
}
