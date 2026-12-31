import { BRAND } from '@dusk/shared/brand';
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { CornerRightDown, MessageCircle, Pencil, RotateCw, X } from 'lucide-react';
import { ChatThread } from '@/components/chat/ChatThread';
import type { ChatMessage } from '@/components/chat/grouping';
import { JumpToLatest } from '@/components/chat/JumpToLatest';
import { deliveryOf, OutgoingRow, type Delivery } from '@/components/chat/OutgoingRows';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { InlineMarkdown } from '@/components/MarkdownText';
import { toast } from '@/components/liquid-glass/glass-toast';
import { SideLine, SideSection } from '@/components/side-panel';
import { Button } from '@/components/ui/button';
import { MessageScroller, MessageScrollerContent, useMessageScroller } from '@/components/ui/message-scroller';
import { useFluidHover } from '@/hooks/use-fluid-hover';
import { dropUnsent, editUnsent, putBack, sayAbout, sayAgain, write, type Unsent } from '@/lib/maintenance-chat';
import { useCanReach } from '@/lib/reach';
import type { MaintenanceAbout, MaintenanceAnswer, MaintenanceDoor, MaintenanceMessage } from '@/lib/types';
import { Answer } from './AnswerParts';
import { ABOUT_ICON, ABOUT_KIND, AGENT, EMPTY, HIDDEN_WORDS } from './maintenance-words';

const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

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
      <span className="min-w-0 truncate"><InlineMarkdown plainLinks exact={about.exact} text={about.name} /></span>
    </p>
  );
}

/** Whoever sends wants to see it go, wherever they were reading, and whoever scrolls back to the end stays there. */
function GoesToEnd({ unsent }: { unsent: readonly Unsent[] }) {
  const { atEnd, scrollToEnd } = useMessageScroller();
  const mark = useRef<HTMLSpanElement>(null);
  const seen = useRef<readonly Unsent['id'][]>([]);
  useIsoLayoutEffect(() => {
    const ids = unsent.map(({ id }) => id);
    // One that got through or was taken away leaves an older one as the last
    if (ids.length > 0 && !seen.current.includes(ids.at(-1)!)) scrollToEnd();
    seen.current = ids;
  }, [unsent, scrollToEnd]);
  // The scroller takes a way back that ends where it stood itself for its own, and would not follow the talk any more.
  // Two pixels beside that place it sees the person, and that they are at the end. A glide would pull against their finger.
  useEffect(() => {
    const view = mark.current?.closest('[role="region"]');
    if (atEnd || !view) return;
    const onScroll = () => {
      if (view.scrollHeight - view.clientHeight - view.scrollTop < 1) view.scrollTop -= 2;
    };
    view.addEventListener('scroll', onScroll, { passive: true });
    return () => view.removeEventListener('scroll', onScroll);
  }, [atEnd]);
  return <span ref={mark} hidden />;
}

export interface ConversationProps {
  messages: readonly MaintenanceMessage[];
  /** Words that Dusk has not yet. They stand under what was said. */
  unsent: readonly Unsent[];
  examples: readonly string[];
  /** False while the picked plan cannot answer; retry buttons stay hidden then. */
  planReady?: boolean;
  onOpen: (to: MaintenanceDoor) => void;
  /** Words went into the box, and the person goes on with them there. */
  onWrite: () => void;
  /** The button that was pressed goes away with it, so the focus needs another place. */
  onGone: () => void;
}

function Talk({ messages, unsent, planReady = true, onOpen, onWrite, onGone }: Omit<ConversationProps, 'examples'>) {
  const online = useCanReach();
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
  /** Asks the same once more. Only where another try can help and the newest answer stands last. Covered words are never sent back. */
  const again = (answer: MaintenanceAnswer) => {
    const words = messages.find(({ id }) => id === answer.to);
    if (!planReady || answer.canRetry === false || unsent.length > 0 || messages.at(-1) !== answer || words?.from !== 'you' || words.text === HIDDEN_WORDS || answer.text === HIDDEN_WORDS) return null;
    return () => {
      sayAbout(words.text, words.about);
      onGone();
    };
  };
  const edit = ({ id, mayHaveArrived }: Unsent) => {
    editUnsent(id);
    onWrite();
    if (mayHaveArrived) toast.info('It may already have arrived', { description: `The chat shows it once ${BRAND.name} answers.` });
  };
  const remove = (words: Unsent) => {
    dropUnsent(words.id);
    onGone();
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
          {words.stopped && !words.gone && planReady && (
            <Button
              type="button"
              size="compact"
              variant="secondary"
              leadingIcon={RotateCw}
              onClick={() => {
                sayAgain(words.id);
                onGone();
              }}
            >
              Send again
            </Button>
          )}
          <Button type="button" size="compact" variant="tertiary" leadingIcon={Pencil} disabled={delivery.busy} onClick={() => edit(words)}>Edit</Button>
          <Button type="button" size="compact" variant="ghost" leadingIcon={X} disabled={delivery.busy} onClick={() => remove(words)}>Remove</Button>
        </OutgoingRow>
      ))}
    </>
  );
}

/** What was said, and before that what can be said. The code of it comes on demand, the box below is there before. */
export function Conversation({ messages, unsent, examples, planReady = true, onOpen, onWrite, onGone }: ConversationProps) {
  return (
    <MessageScroller label="Chat" className="min-h-0 flex-1" viewportClassName="flex flex-col px-3 pb-3">
      {/* It fills the window and grows beyond it. With a base of 0 its rows would stick out at the top, where nothing scrolls to */}
      <MessageScrollerContent className="flex-[1_0_auto] justify-end" aria-busy={messages.some((one) => one.from === 'agent' && one.state === 'reading')}>
        {messages.length === 0 && unsent.length === 0 ? (
          <Welcome
            examples={examples}
            onPick={(example) => {
              write(example);
              onWrite();
            }}
          />
        ) : <Talk messages={messages} unsent={unsent} planReady={planReady} onOpen={onOpen} onWrite={onWrite} onGone={onGone} />}
      </MessageScrollerContent>
      <GoesToEnd unsent={unsent} />
      <JumpToLatest />
    </MessageScroller>
  );
}
