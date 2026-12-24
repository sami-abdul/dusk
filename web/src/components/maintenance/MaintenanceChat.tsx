import { BRAND } from '@dusk/shared/brand';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, CornerRightDown, Loader2, MessageCircle, Pencil, RotateCw, SquarePen, Unplug, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { CenterState } from '@/components/center-state';
import { ChatThread } from '@/components/chat/ChatThread';
import type { ChatMessage } from '@/components/chat/grouping';
import { JumpToLatest } from '@/components/chat/JumpToLatest';
import { deliveryOf, OutgoingRow, type Delivery } from '@/components/chat/OutgoingRows';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { InlineMarkdown } from '@/components/MarkdownText';
import { toast } from '@/components/liquid-glass/glass-toast';
import { Logo } from '@/components/logos/Logo';
import { planLogo } from '@/components/logos/marks';
import { SideLine, SideSection } from '@/components/side-panel';
import { SteadyBox } from '@/components/SteadyBox';
import { Banner, BannerAction, BannerActions, BannerDescription, BannerTitle } from '@/components/ui/banner';
import { Button } from '@/components/ui/button';
import { MessageScroller, MessageScrollerContent, useMessageScroller } from '@/components/ui/message-scroller';
import { Tooltip, TooltipGroup } from '@/components/ui/tooltip';
import { useFluidHover } from '@/hooks/use-fluid-hover';
import { BACK, useBackLayer } from '@/hooks/useBackLayer';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { useFinger } from '@/hooks/useMediaQuery';
import { useVisualViewport } from '@/hooks/useVisualViewport';
import { failedWords } from '@/lib/access-api';
import { useAgainWhenBack } from '@/lib/away';
import { closeChat, dropUnsent, editUnsent, followChat, putBack, readChat, sayAbout, sayAgain, startOver, useMaintenanceChat, write, type Unsent } from '@/lib/maintenance-chat';
import { useCanReach } from '@/lib/reach';
import { spring } from '@/lib/springs';
import type { MaintenanceAbout, MaintenanceAnswer, MaintenanceChat as Chat, MaintenanceDoor, MaintenancePlan } from '@/lib/types';
import { cn } from '@/lib/utils';
import { Answer } from './AnswerParts';
import { ChatBox } from './ChatBox';
import { ABOUT_ICON, ABOUT_KIND, AGENT, EMPTY, planTrouble } from './maintenance-words';

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;
const AWAY = { x: '104%' };

/** The name of the agent, and the plan that answers. A press on it leads to the choice in Settings. */
function Head({ plan, fresh, touch, onOpenPlan }: { plan: MaintenancePlan | null; fresh: boolean; touch: boolean; onOpenPlan: () => void }) {
  const [busy, setBusy] = useState(false);
  const logo = plan?.provider ? planLogo(plan.provider) : null;
  const again = async () => {
    setBusy(true);
    try {
      await startOver();
    } catch (err) {
      toast.error('The conversation stays', { description: failedWords(err) });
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
            aria-label={`${plan.name}${plan.model ? `, ${plan.model}` : ''} answers. Pick another plan`}
            className="relative -ml-1 flex max-w-full cursor-pointer items-center gap-1.5 rounded-[6px] px-1 text-[12px] leading-[18px] text-[var(--ink-tertiary)] outline-none after:absolute after:-inset-x-1 after:-inset-y-1 hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-[var(--brand)] pointer-coarse:after:-inset-y-3"
            onClick={onOpenPlan}
          >
            {logo && <Logo id={logo} size={13} />}
            <span className="truncate">{[plan.name, plan.model].filter(Boolean).join(' · ')}</span>
            <ChevronRight className="-ml-0.5 size-3 shrink-0" strokeWidth={2} aria-hidden />
          </button>
        )}
      </div>
      <TooltipGroup>
        {!fresh && (
          <Tooltip content="New conversation">
            <Button type="button" size="icon-compact" variant="ghost" aria-label="New conversation" loading={busy} data-maintenance-new onClick={() => void again()}><SquarePen /></Button>
          </Tooltip>
        )}
        <Tooltip content="Close" shortcut={touch ? undefined : 'Esc'}>
          <Button type="button" size="icon-compact" variant="ghost" aria-label="Close" data-maintenance-close onClick={closeChat}><X /></Button>
        </Tooltip>
      </TooltipGroup>
    </header>
  );
}

/** What an empty chat can do, with things to say that fit the person's own list. */
function Welcome({ examples, onPick }: { examples: readonly string[]; onPick: (example: string) => void }) {
  const list = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(list, { axis: 'y' });
  return (
    <div data-maintenance-empty className="my-auto flex flex-col py-6">
      <span className="mx-auto mb-3.5 flex size-11 items-center justify-center rounded-2xl bg-[var(--brand-soft)] text-[var(--brand-ink)]"><MessageCircle className="size-5" aria-hidden /></span>
      <h3 className="mx-auto max-w-[280px] text-center text-[17px] leading-[24px] text-balance text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>{EMPTY}</h3>
      {examples.length > 0 && (
        <div ref={list} {...hover.handlers} className="relative mt-3">
          <FluidHoverHighlight hover={hover} className="rounded-lg" />
          <SideSection title="For example">
            {examples.map((example, index) => (
              <SideLine key={example} index={index} register={hover.registerItem} text={example} end={CornerRightDown} data-maintenance-example={String(index)} onPress={() => onPick(example)} />
            ))}
          </SideSection>
        </div>
      )}
    </div>
  );
}

/** What a message of the person was about, under its words. */
function AboutTag({ about }: { about: MaintenanceAbout }) {
  const Icon = ABOUT_ICON[about.kind];
  return (
    <p data-maintenance-was-about={about.kind} className="mt-1.5 flex items-center gap-1.5 text-[11.5px] leading-[16px] text-[var(--ink-secondary)]">
      <Icon className="size-3 shrink-0" strokeWidth={1.8} aria-hidden />
      <span className="sr-only">{`About ${ABOUT_KIND[about.kind]} `}</span>
      <span className="min-w-0 truncate"><InlineMarkdown plainLinks text={about.name} /></span>
    </p>
  );
}

/** Whoever sends wants to see it go, wherever they were reading. */
function GoesToEnd({ newest }: { newest: string | null }) {
  const { scrollToEnd } = useMessageScroller();
  const seen = useRef(newest);
  useIsoLayoutEffect(() => {
    if (newest && newest !== seen.current) scrollToEnd();
    seen.current = newest;
  }, [newest, scrollToEnd]);
  return null;
}

function Talk({ chat, unsent, onOpen, onEdit }: { chat: Chat; unsent: readonly Unsent[]; onOpen: (to: MaintenanceDoor) => void; onEdit: () => void }) {
  const online = useCanReach();
  const { messages } = chat;
  const answers = useMemo(() => new Map(messages.flatMap((one) => (one.from === 'agent' ? [[one.id, one] as const] : []))), [messages]);
  const abouts = useMemo(() => new Map([...messages, ...unsent].flatMap((one) => ('about' in one && one.about ? [[one.id, one.about] as const] : []))), [messages, unsent]);
  const underWay: Unsent[] = [];
  const held: { words: Unsent; delivery: Delivery }[] = [];
  for (const words of unsent) {
    // Those that were refused hold back nobody
    const before = held.findLast((one) => !one.words.stopped)?.words;
    const delivery = deliveryOf({ ...words, machine: BRAND.name }, before, Date.now(), online);
    if (delivery.state === 'sending') underWay.push(words);
    else held.push({ words, delivery });
  }
  const rows: ChatMessage[] = [
    ...messages.map((one): ChatMessage => (one.from === 'you'
      ? { id: one.id, side: 'out', sender: 'You', sentAt: one.at, text: one.text }
      : { id: one.id, side: 'in', sender: AGENT, sentAt: one.state === 'reading' || one.state === 'waits' ? null : one.at, text: one.text })),
    ...underWay.map(({ id, at, text }): ChatMessage => ({ id, side: 'out', sender: 'You', sentAt: new Date(at).toISOString(), text, delivery: 'pending' })),
  ];
  /** Asks the same once more. Only the newest answer offers it: for an older one the person has gone on. */
  const again = (answer: MaintenanceAnswer) => {
    const words = messages.find(({ id }) => id === answer.to);
    if (unsent.length > 0 || messages.at(-1) !== answer || words?.from !== 'you') return null;
    return () => sayAbout(words.text, words.about);
  };
  const edit = ({ id, mayHaveArrived }: Unsent) => {
    editUnsent(id);
    onEdit();
    if (mayHaveArrived) toast.info('It may already have arrived', { description: `The conversation shows it once ${BRAND.name} answers.` });
  };
  const remove = (words: Unsent) => {
    dropUnsent(words.id);
    toast.info('Message removed', {
      ...(words.mayHaveArrived && { description: 'It may already have arrived.' }),
      action: { label: 'Undo', onAction: () => putBack(words) },
    });
  };
  return (
    <>
      <ChatThread
        messages={rows}
        faces={false}
        renderBody={({ id }) => {
          const answer = answers.get(id);
          return answer && <Answer answer={answer} onOpen={onOpen} onAskAgain={again(answer)} />;
        }}
        renderFooter={({ id }) => {
          const about = abouts.get(id);
          return about && <AboutTag about={about} />;
        }}
      />
      {held.map(({ words, delivery }) => (
        <OutgoingRow key={words.id} id={words.id} at={words.at} text={words.text} delivery={delivery} footer={words.about && <AboutTag about={words.about} />}>
          {words.stopped && <Button type="button" size="compact" variant="secondary" leadingIcon={RotateCw} onClick={() => sayAgain(words.id)}>Send again</Button>}
          <Button type="button" size="compact" variant="tertiary" leadingIcon={Pencil} disabled={delivery.busy} onClick={() => edit(words)}>Edit</Button>
          <Button type="button" size="compact" variant="ghost" leadingIcon={X} disabled={delivery.busy} onClick={() => remove(words)}>Remove</Button>
        </OutgoingRow>
      ))}
      <GoesToEnd newest={unsent.at(-1)?.id ?? null} />
    </>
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
 * it. On a phone it fills the screen.
 */
export function MaintenanceChat({ phone, covered, onOpen, onOpenPlan }: MaintenanceChatProps) {
  const touch = useFinger();
  const { open, calls, chat, lost, unsent } = useMaintenanceChat((state) => state);
  const panel = useRef<HTMLElement>(null);
  const box = useRef<{ focus: () => void }>(null);
  const cameFrom = useRef<HTMLElement | null>(null);
  const area = useVisualViewport(open && phone);
  useFocusTrap(open && phone, panel, { autoFocus: false });
  useBackLayer(BACK.window, open && phone, closeChat);
  useAgainWhenBack(lost, () => void readChat());

  // Open already after a reload
  useEffect(() => { if (open) followChat(); }, [open]);

  const ready = chat !== null;
  const answered = useRef(0);
  useEffect(() => {
    if (!open || calls === 0) return;
    const active = document.activeElement;
    const inside = panel.current?.contains(active) ?? false;
    const nowhere = !active || active === document.body;
    if (answered.current !== calls) {
      answered.current = calls;
      if (!inside) cameFrom.current = active instanceof HTMLElement && !nowhere ? active : null;
    } else if (!inside && !nowhere) return; // Whoever went on elsewhere while it was read stays there
    // On a phone the keyboard would cover what the chat has to say, so the person opens it with a tap
    if (box.current && !touch) box.current.focus();
    else panel.current?.focus({ preventScroll: true });
  }, [open, calls, ready, touch]);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) {
      const active = document.activeElement;
      if (!active || active === document.body || panel.current?.contains(active)) cameFrom.current?.focus({ preventScroll: true });
    }
    wasOpen.current = open;
  }, [open]);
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
      closeChat();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, covered]);

  const messages = chat?.messages ?? [];
  const fresh = messages.length === 0 && unsent.length === 0;
  const trouble = chat ? planTrouble(chat.plan) : null;
  const noPlan = chat?.plan.state === 'none';
  const reading = messages.findLast((one) => one.from === 'agent' && one.state === 'reading')?.id ?? null;
  const history = useMemo(() => (chat?.messages ?? []).flatMap((one) => (one.from === 'you' ? [one.text] : [])), [chat]);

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
              : 'top-[max(8px,var(--edge-top,env(safe-area-inset-top)))] right-[max(8px,env(safe-area-inset-right))] bottom-[max(8px,env(safe-area-inset-bottom))] w-[400px] max-w-[calc(100vw-16px)] rounded-2xl shadow-[var(--shadow-6)]'
          )}
        >
          <Head plan={chat?.plan ?? null} fresh={messages.length === 0} touch={touch} onOpenPlan={onOpenPlan} />
          {!chat ? (
            lost ? (
              <CenterState data-maintenance-lost="" icon={Unplug} tone="care" title="The conversation could not be read" line={`What you typed is kept. It comes back by itself once ${BRAND.name} answers.`}>
                <Button type="button" size="default" variant="secondary" leadingIcon={RotateCw} onClick={() => void readChat()}>Try again</Button>
              </CenterState>
            ) : (
              <div role="status" aria-label="Reading the conversation" className="flex flex-1 items-center justify-center text-[var(--ink-tertiary)]"><Loader2 className="size-4 motion-safe:animate-spin" aria-hidden /></div>
            )
          ) : noPlan && fresh ? (
            <CenterState data-maintenance-no-plan="" icon={MessageCircle} tone="quiet" title={trouble!.title} line={trouble!.line}>
              <Button type="button" size="default" variant="primary" data-maintenance-pick onClick={onOpenPlan}>{trouble!.press}</Button>
            </CenterState>
          ) : (
            <>
              <MessageScroller label="Conversation" className="min-h-0 flex-1" viewportClassName="flex flex-col px-3 pb-3">
                <MessageScrollerContent className="min-h-full flex-1 justify-end" aria-busy={reading !== null}>
                  {fresh ? (
                    <Welcome
                      examples={chat.examples}
                      onPick={(example) => {
                        write(example);
                        box.current?.focus();
                      }}
                    />
                  ) : <Talk chat={chat} unsent={unsent} onOpen={onOpen} onEdit={() => box.current?.focus()} />}
                </MessageScrollerContent>
                <JumpToLatest />
              </MessageScroller>
              <div data-maintenance-foot className="shrink-0 px-2.5 pt-1 pb-[max(10px,env(safe-area-inset-bottom))]">
                {trouble && (
                  <Banner status="warning" size="compact" className="mb-2" data-maintenance-trouble={chat.plan.state}>
                    <BannerTitle>{trouble.title}</BannerTitle>
                    <BannerDescription>{trouble.line}</BannerDescription>
                    <BannerActions><BannerAction variant="secondary" onClick={onOpenPlan}>{trouble.press}</BannerAction></BannerActions>
                  </Banner>
                )}
                {!noPlan && <SteadyBox><ChatBox ref={box} reading={reading} history={history} /></SteadyBox>}
              </div>
            </>
          )}
        </motion.section>
      )}
    </AnimatePresence>
  );
}
