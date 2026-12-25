import { useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, MessageSquare, Unlink } from 'lucide-react';
import { channelMark } from '@/components/comms/channels';
import { Button, Menu, MenuItem } from '@/components/comms/controls';
import { FluidHoverHighlight } from '@/components/fluid-hover-highlight';
import { MenuContent } from '@/components/Menu';
import type { RegisterLine } from '@/components/side-panel';
import { DropdownSeparator, DropdownTrigger } from '@/components/ui/dropdown';
import { useFluidHover, useRegisterFluidHoverItem } from '@/hooks/use-fluid-hover';
import { useHold, type Point } from '@/hooks/useHold';
import { safeHttpUrl } from '@/lib/api';
import { fullMoment } from '@/lib/comms-words';
import { whenCut } from '@/lib/cut-text';
import type { WorkMessage } from '@/lib/types';
import { headingsOf, reasonWords, saidBy, saidWhere, waitsOnWords, type Heading } from '@/lib/work-messages';
import { MORE_IN_PANEL, PanelFailed } from './PanelFailed';
import { RemindButton } from './RemindButton';
import { FirstFew } from './WorkItems';
import { WorkFace } from './WorkMarks';
import { DotsButton } from './WorkRow';
import type { WorkSaid } from './useWorkMessages';
import './work-messages.css';

/** The last messages about one thing show. Those before them are one press away. */
const LAST = 3;
const FEW_HEADINGS = 8;
const NOTHING: RegisterLine = () => {};

interface OpenMenu {
  message: WorkMessage;
  /** What it stands under. */
  title: string;
  at: { left: number; top: number; width: number; height: number };
  /** It hangs from the right edge of a button. */
  end: boolean;
}

interface LineProps {
  message: WorkMessage;
  title: string;
  index: number;
  register: RegisterLine;
  /** Its menu is open. */
  held: boolean;
  nowMs: number;
  onOpen: WorkMessagesProps['onOpen'];
  onMenu: (at: HTMLElement | Point) => void;
  onSay: (link: 'confirmed' | 'not_about_it') => void;
}

/** One message. A press opens it in Comms, where all of it stands. One that only seems to be about this asks whether it is. */
function SaidLine({ message, title, index, register, held, nowMs, onOpen, onMenu, onSay }: LineProps) {
  const { id, channel, text, at, conversation, link, why } = message;
  const ref = useRef<HTMLLIElement>(null);
  useRegisterFluidHoverItem(conversation ? register : NOTHING, index, ref);
  const hold = useHold(onMenu);
  const Mark = channelMark(channel);
  const [who, where] = [saidBy(message), saidWhere(message, nowMs)];
  return (
    <li ref={ref} className="said" data-said={id} data-link={link} data-work-held={held ? '' : undefined} {...hold}>
      <span className="said-mark"><Mark size={14} strokeWidth={1.8} /></span>
      <div className="min-w-0">
        <div className="said-top">
          {conversation
            ? <button type="button" className="said-who" aria-label={`${who}, ${where}. Open in Comms`} title={fullMoment(at) || undefined} onClick={() => onOpen(conversation)}>{who}</button>
            : <span className="said-who">{who}</span>}
          <time className="said-when" dateTime={at} title={fullMoment(at) || undefined}>{where}</time>
        </div>
        <p className="said-text">{text}</p>
        {link === 'proposed' && (
          <div className="said-ask" role="group" aria-label={`Is it about ${title}?`}>
            <p>Is it about this? {why}.</p>
            <div>
              <Button type="button" variant="secondary" data-said-yes onClick={() => onSay('confirmed')}>Yes</Button>
              <Button type="button" variant="ghost" data-said-no onClick={() => onSay('not_about_it')}>No</Button>
            </div>
          </div>
        )}
      </div>
      <DotsButton name={`the message of ${where}`} held={held} onPress={onMenu} />
    </li>
  );
}

/** What stands over the messages about one thing, and the way to its page. */
function HeadingLine({ matter: { title, ref, url } }: Pick<Heading, 'matter'>) {
  const href = safeHttpUrl(url);
  const name = <span className="said-title" {...whenCut(title)}>{title}</span>;
  return (
    <h3 className="said-heading">
      {href
        ? <a href={href} target="_blank" rel="noopener noreferrer">{name}{ref && <span className="said-ref">{ref}<ArrowUpRight strokeWidth={1.8} aria-hidden /></span>}</a>
        : <>{name}{ref && <span className="said-ref">{ref}</span>}</>}
    </h3>
  );
}

function SaidMenu({ menu, onClose, onOpen, onNo }: { menu: OpenMenu | null; onClose: () => void; onOpen: WorkMessagesProps['onOpen']; onNo: (menu: OpenMenu) => void }) {
  // What it showed stays while it goes away
  const kept = useRef(menu);
  if (menu) kept.current = menu;
  const now = kept.current;
  const pick = (act: (menu: OpenMenu) => void) => {
    if (!menu) return;
    onClose();
    act(menu);
  };
  const conversation = now?.message.conversation;
  return (
    <Menu open={menu !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DropdownTrigger render={<span aria-hidden className="pointer-events-none fixed" style={now?.at ?? { left: 0, top: 0 }} />} />
      <MenuContent align={now?.end ? 'end' : 'start'} sideOffset={4} collisionPadding={12} className="w-[272px] max-w-[calc(100vw-24px)] max-md:w-[320px]">
        {now && (
          <>
            {conversation && <MenuItem index={0} icon={MessageSquare} label="Open in Comms" data-said-pick="open" onSelect={() => pick(() => onOpen(conversation))} />}
            <MenuItem index={conversation ? 1 : 0} icon={Unlink} label="Not about this" data-said-pick="no" onSelect={() => pick(onNo)} />
            <DropdownSeparator />
            <p className="px-2 pt-1 pb-1.5 text-[12px] leading-[16px] break-words text-[var(--ink-tertiary)]">Why it is here: {reasonWords(now.message)}.</p>
          </>
        )}
      </MenuContent>
    </Menu>
  );
}

interface MatterProps extends Heading {
  workstream: string;
  /** The place of its first message among all that a mouse can be over. */
  from: number;
  children: (message: WorkMessage, index: number) => ReactNode;
  nowMs: number;
  onOpen: WorkMessagesProps['onOpen'];
}

/** What was said about one thing, the newest last as people read a talk, and then who it waits on. */
function Matter({ workstream, matter, said, from, children, nowMs, onOpen }: MatterProps) {
  const [all, setAll] = useState(false);
  const ref = useRef<HTMLElement>(null);
  // One message more costs no more room than the button that would stand in its place
  const earlier = all || said.length <= LAST + 1 ? 0 : said.length - LAST;
  const showAll = () => {
    setAll(true);
    // The button that had the focus is gone
    requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>('.said-who')?.focus({ preventScroll: true }));
  };
  return (
    <section ref={ref} data-said-about={matter.abouts.join(' ')} className="pt-3">
      <HeadingLine matter={matter} />
      {earlier > 0 && <Button type="button" variant="ghost" data-said-earlier={earlier} className={MORE_IN_PANEL} onClick={showAll}>{`${earlier} earlier`}</Button>}
      {said.length > 0 && <ol>{said.slice(earlier).map((message, at) => children(message, from + earlier + at))}</ol>}
      {matter.waits.map((wait) => (
        <div key={wait.on} className="said-wait" data-said-waits={wait.on}>
          <WorkFace name={wait.on} beside={matter.waits.map(({ on }) => on)} small />
          <span title={fullMoment(wait.since) || undefined}>{waitsOnWords(wait, nowMs)}</span>
          <RemindButton workstream={workstream} wait={wait} onOpen={onOpen} />
        </div>
      ))}
    </section>
  );
}

export interface WorkMessagesProps extends WorkSaid {
  /** The ID of the workstream that they are about. */
  workstream: string;
  nowMs: number;
  /** Opens a conversation in Comms. */
  onOpen: (conversation: string) => void;
}

/** What was said about a workstream over every channel, under the task or the pull request that it is about. */
export function WorkMessages({ workstream, answer, failed, again, say, sayPerson, nowMs, onOpen }: WorkMessagesProps) {
  const ref = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(ref, { axis: 'y' });
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  if (!answer) return failed ? <PanelFailed onRetry={again}>The messages could not be read.</PanelFailed> : null;
  const headings = headingsOf(answer);
  const people = answer.people ?? [];

  const lineOf = (id: string) => ref.current?.querySelector<HTMLElement>(`[data-said="${CSS.escape(id)}"]`);
  /** The focus stays near what was pressed, once that is gone. */
  const focus = (line: HTMLElement | null | undefined, button = '.said-who') => {
    const now = document.activeElement;
    if (now && now !== document.body && !now.closest('[role="menu"]')) return;
    ((line?.isConnected && line.querySelector<HTMLElement>(button)) || ref.current)?.focus({ preventScroll: true });
  };
  const tell = (message: WorkMessage, link: 'confirmed' | 'not_about_it', title: string) => {
    const lines = [...ref.current?.querySelectorAll<HTMLElement>('[data-said]') ?? []];
    const at = lines.findIndex(({ dataset }) => dataset.said === message.id);
    say(message, link, title);
    requestAnimationFrame(() => focus(link === 'confirmed' ? lines[at] : lines[at + 1] ?? lines[at - 1]));
  };
  const openMenu = (message: WorkMessage, title: string, from: HTMLElement | Point) => {
    const button = from instanceof HTMLElement;
    const { left, top, width, height } = button ? from.getBoundingClientRect() : new DOMRect(from.x, from.y);
    setMenu({ message, title, at: { left, top, width, height }, end: button });
  };
  const closeMenu = () => {
    setMenu(null);
    const line = menu && lineOf(menu.message.id);
    requestAnimationFrame(() => focus(line, '.work-dots'));
  };

  let index = 0;
  return (
    <div ref={ref} {...hover.handlers} tabIndex={-1} data-work-messages={answer.messages.length} className="relative outline-none">
      <FluidHoverHighlight hover={hover} className="rounded-[9px]" />
      {people.length > 0 && sayPerson && (
        <ul className="space-y-1.5 pt-2.5" aria-label="Confirm people">
          {people.map((person) => (
            <li key={person.id} className="said-person" data-said-person={person.id} role="group" aria-label={`Is ${person.login} ${person.sender}?`}>
              <p>Is <code>{person.login}</code> {person.sender}?</p>
              <div>
                <Button type="button" variant="secondary" data-person-yes onClick={() => sayPerson(person, true)}>Yes</Button>
                <Button type="button" variant="ghost" data-person-no onClick={() => sayPerson(person, false)}>No</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {headings.length === 0 && people.length === 0 && <p className="px-2 pt-3 text-[13px] leading-[19px] text-[var(--ink-tertiary)]">No message is left here.</p>}
      <FirstFew of={headings} few={FEW_HEADINGS} className={MORE_IN_PANEL}>
        {(shown) => shown.map(({ matter, said }) => {
          const from = index;
          index += said.length;
          return (
            <Matter key={matter.abouts[0]} workstream={workstream} matter={matter} said={said} from={from} nowMs={nowMs} onOpen={onOpen}>
              {(message, at) => (
                <SaidLine
                  key={message.id}
                  message={message}
                  title={matter.title}
                  index={at}
                  register={hover.registerItem}
                  held={menu?.message.id === message.id}
                  nowMs={nowMs}
                  onOpen={onOpen}
                  onMenu={(at) => openMenu(message, matter.title, at)}
                  onSay={(link) => tell(message, link, matter.title)}
                />
              )}
            </Matter>
          );
        })}
      </FirstFew>
      {failed && <PanelFailed onRetry={again}>This is from before. It could not be read again.</PanelFailed>}
      <SaidMenu menu={menu} onClose={closeMenu} onOpen={onOpen} onNo={({ message, title }) => tell(message, 'not_about_it', title)} />
    </div>
  );
}
