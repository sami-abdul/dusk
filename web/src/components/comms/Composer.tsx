import { draftWords, isCut } from '@dusk/shared';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ChevronDown, Eye } from 'lucide-react';
import { MenuContent } from '@/components/Menu';
import { DropdownLabel, DropdownTrigger } from '@/components/ui/dropdown';
import { dropLeftText, leftFromDrafts, leftReply } from '@/lib/comms-begun-replies';
import { isDraftHeld, openedAt, rememberDraft } from '@/lib/comms-held-drafts';
import { isTakenBack, readReplyLock, sentWordsMark, subscribeReplyLocks } from '@/lib/comms-reply-lock';
import { forgetReply } from '@/lib/comms-sending';
import {
  closedDrafts, composerChoices, standingDrafts, waitingDrafts, type CommsPerson, type CommsThread, type ComposerChoice, type SentReply,
} from '@/lib/comms-people';
import { isReplyByAgent, markReplyByAgent, readDraftText, readReply, replyOpenedWith, writeReply } from '@/lib/comms-typed';
import { excerptOf, onChannel, plainLine, shortName, whenWords } from '@/lib/comms-words';
import { typedSlotOf } from '@/lib/draft-store';
import type { CommsItem, DashboardSnapshot } from '@/lib/types';
import { ComposerFrame, ComposerWords, QUIET_FRAME } from './ComposerFrame';
import { Button, Menu, MenuItem, useFingers } from './controls';
import { DraftComposer } from './DraftComposer';
import { copyWords, LeftTextNotice } from './LeftTextNotice';
import { ReplyComposer } from './ReplyComposer';
import { ThenNext } from './ThenNext';
import type { OpenView } from './useOpenConversation';
import { draftConfirmKey } from './useDraftActions';
import { WhatsAppComposer } from './WhatsAppComposer';

export const choiceKey = ({ kind, item }: ComposerChoice) => `${kind}:${item.id}`;

/** What the person wrote last in this conversation. */
const lastWords = (item: CommsItem) =>
  plainLine(item.messages?.filter((message) => !message.isOperator).at(-1)?.text ?? item.preview);

/** Whether an answer from here is on its way, or nobody is sure of it, or it did not go out. */
const isUnsettled = ({ id, linkedReply }: CommsItem) =>
  readReplyLock(id) !== null ||
  sentWordsMark(id) !== '' ||
  (linkedReply?.outgoing !== undefined && linkedReply.outgoing.state !== 'sent' && !isTakenBack(linkedReply.outgoing.id));

/** Whether the operator is in the middle of this draft, began an answer of their own there, or has one that is not settled. */
const isStarted = ({ kind, item }: ComposerChoice) =>
  kind === 'draft' ? isDraftHeld(item.id) : readReply(item).trim() !== '' || isUnsettled(item);

/** The way to answer that opens: the first one, unless the operator started another. */
export function firstChoice(choices: readonly ComposerChoice[]): ComposerChoice | null {
  return choices.find(isStarted) ?? choices[0] ?? null;
}

/**
 * The way to answer that stays open while data arrives. A newer message or draft joins the menu. It
 * takes the place of an empty field only, never of a draft, of typed text or of what was picked.
 */
export function heldChoice(
  choices: readonly ComposerChoice[], chosen: string | null, held: { picked: boolean; focused: boolean }, first = firstChoice(choices)
): ComposerChoice | null {
  const current = choices.find((entry) => choiceKey(entry) === chosen);
  if (current && (current.kind === 'draft' || held.picked || held.focused || isStarted(current))) return current;
  return first;
}

interface OpenWay {
  /** The key of the way that is open. */
  chosen: string | null;
  /** The operator chose it. */
  picked: boolean;
  /** The key of the one they came for, which opens once the closed drafts are answered. */
  after: string | null;
}

/**
 * What opens for someone who came for a draft or a message. A closed draft is answered before it, or it
 * could count as sent in its place.
 */
function opensWith(choices: readonly ComposerChoice[], closed: ReadonlySet<string>, wantedId: string | undefined): OpenWay {
  const asked = choices.find(({ item }) => item.id === wantedId) ?? null;
  const after = asked && closed.size > 0 && !closed.has(asked.item.id) ? asked : null;
  const first = after ? firstChoice(choices) : asked ?? firstChoice(choices);
  return { chosen: first && choiceKey(first), picked: asked !== null && first === asked, after: after && choiceKey(after) };
}

const NO_DRAFTS: ReadonlySet<string> = new Set();

/** Whether the words in a field may be with the person already: a reply that is not settled, or one opened in WhatsApp. */
const mayBeOut = ({ kind, item }: ComposerChoice) => isUnsettled(item) || (kind === 'whatsapp' && replyOpenedWith(item) !== null);

export interface ComposerProps {
  person: CommsPerson;
  /** All conversations with them, and the one that is open. */
  threads: readonly CommsThread[];
  thread: CommsThread;
  status: OpenView['status'];
  /** A draft or a message the operator came for, from a card, a link or the panel. */
  wanted: { itemId: string; nonce: number } | null;
  /** When an answer went out from here, if nothing else waits and nobody wrote since. */
  answeredAt: string | null;
  offline: boolean;
  nowMs: number;
  /** Changes with every sync. */
  stamp: string;
  next: CommsPerson | null;
  thenNext: boolean;
  onThenNext: (on: boolean) => void;
  onSnapshot: (snapshot: DashboardSnapshot) => void;
  /** A draft was confirmed, or a reply is on its way. */
  onConfirmed: () => void;
  onSentReply: (reply: SentReply) => void;
  onUnsaved: (unsaved: boolean) => void;
}

/** Below every conversation: the way to answer it, or where to answer it instead. */
export function Composer({
  person, threads, thread, status, wanted, answeredAt, offline, nowMs, stamp, next, thenNext, onThenNext, onSnapshot, onConfirmed, onSentReply, onUnsaved,
}: ComposerProps) {
  const choices = useMemo(() => (status === 'open' ? composerChoices(thread) : []), [thread, status]);
  const closed = useMemo(() => closedDrafts(thread), [thread]);
  const [{ chosen, picked, after }, setHeld] = useState(() => opensWith(choices, closed, wanted?.itemId));
  const seenNonce = useRef(wanted?.nonce ?? null);
  useEffect(() => {
    if (!wanted || seenNonce.current === wanted.nonce) return;
    seenNonce.current = wanted.nonce;
    if (choices.some(({ item }) => item.id === wanted.itemId)) setHeld(opensWith(choices, closed, wanted.itemId));
  }, [wanted, choices, closed]);
  const rootRef = useRef<HTMLDivElement>(null);
  const focused = typeof document !== 'undefined' && Boolean(rootRef.current?.contains(document.activeElement));
  const first = (closed.size === 0 && choices.find((entry) => choiceKey(entry) === after)) || firstChoice(choices);
  const choice = heldChoice(choices, chosen, { picked, focused }, first);
  const key = choice ? choiceKey(choice) : null;
  useEffect(() => {
    if (key !== chosen) setHeld((held) => ({ ...held, chosen: key, picked: false }));
  }, [key, chosen]);

  // Words whose field went away: a reply that nobody waits for now, or a draft that closed elsewhere.
  // Of someone who is gone this is the last look, and nothing waits there any more
  const waiting = useMemo(() => (status === 'gone' ? NO_DRAFTS : waitingDrafts(person)), [person, status]);
  // A draft without a conversation closes with its place, and another conversation opens. Its words are kept for all of them
  const alone = `${person.workspace}:${person.id}`;
  const place = thread.entries.length === 0 ? alone : `${person.workspace}:${thread.key}`;
  const openDraft = choice?.kind === 'draft' ? choice.item : null;
  useEffect(() => {
    if (openDraft) rememberDraft({ item: openDraft, person, place });
  }, [place, openDraft, person]);
  // A draft that was all there was stands below as it last looked
  const shownId = status === 'gone' ? thread.drafts[0]?.conversation.itemId ?? null : null;
  // A draft that still stands has its own words. One that waits in another conversation offers those of the ones before it
  const standing = status === 'gone' ? NO_DRAFTS : standingDrafts(person);
  const offered = new Set(threads.flatMap(({ key, drafts }) =>
    key === thread.key ? [] : drafts.flatMap(({ item }) => (item && waiting.has(item.id) ? [typedSlotOf(item)] : []))));
  const opened = [...new Set([place, alone])].flatMap(openedAt).filter((item) => !offered.has(typedSlotOf(item)));
  const left = leftReply(thread, choices) ?? leftFromDrafts(opened, choices, standing, shownId);
  const field = choice && choice.kind !== 'draft' ? choice : choices.find(({ kind }) => kind !== 'draft') ?? null;
  const fieldMayBeOut = useSyncExternalStore(subscribeReplyLocks, () => field !== null && mayBeOut(field), () => false);
  /** Changes with every text that is put into the field from outside, so the field reads it. */
  const [filled, setFilled] = useState(0);
  const [, setDropped] = useState(0);
  const [dropping, setDropping] = useState(false);
  const atLeft = useRef(false);
  const drop = async () => {
    if (!left || atLeft.current) return;
    if (left.back) {
      atLeft.current = true;
      setDropping(true);
      try {
        if (!(await forgetReply(left.item, left.back.id, left.back.state === 'unsure'))) return;
      } finally {
        atLeft.current = false;
        setDropping(false);
      }
    } else {
      dropLeftText(left);
    }
    setDropped((n) => n + 1);
  };
  const takeLeft = async () => {
    if (!left || !field || atLeft.current) return;
    // It was opened in WhatsApp since this was drawn: draw it again, without the button
    if (mayBeOut(field)) return setDropped((n) => n + 1);
    if (left.back) {
      atLeft.current = true;
      setDropping(true);
      try {
        if (!(await forgetReply(left.item, left.back.id, left.back.state === 'unsure'))) return;
      } finally {
        atLeft.current = false;
        setDropping(false);
      }
    }
    const own = readReply(field.item);
    writeReply(field.item, own.trim() ? `${left.text.trimEnd()}\n\n${own}` : left.text);
    if (left.back ? left.back.byAgent : left.kind === 'draft' || isReplyByAgent(left.item)) markReplyByAgent(field.item);
    if (!left.back) dropLeftText(left);
    setHeld({ chosen: choiceKey(field), picked: true, after: null });
    setFilled((n) => n + 1);
  };
  useEffect(() => {
    if (filled === 0) return;
    const area = rootRef.current?.querySelector<HTMLTextAreaElement>('[data-composer-field]');
    area?.focus({ preventScroll: true });
    area?.setSelectionRange(area.value.length, area.value.length);
  }, [filled]);

  const fingers = useFingers();
  const name = shortName(person);
  const accountOf = useCallback(
    (itemId: string) => person.conversations.find((conversation) => conversation.itemId === itemId)?.account ?? null,
    [person]
  );

  const drafts = choices.filter(({ kind }) => kind === 'draft');
  const replies = choices.filter(({ kind }) => kind === 'reply');
  const labelOf = (entry: ComposerChoice): string => {
    if (entry.kind === 'draft') {
      return `${closed.has(entry.item.id) ? 'Closed draft' : 'Draft'} from ${whenWords(entry.item.updatedAt, nowMs)}: “${excerptOf(draftWords(entry.item.fullText), 40)}”`;
    }
    if (entry.kind === 'whatsapp') return 'Write your own in WhatsApp';
    return replies.length > 1 ? `Answer “${excerptOf(lastWords(entry.item), 40)}”` : `Write your own ${onChannel(entry.item.channel)}`;
  };
  const shortLabel = choice?.kind === 'draft' && drafts.length > 1 ? `Draft ${drafts.indexOf(choice) + 1} of ${drafts.length}` : 'Other ways';
  const menu: ReactNode = choices.length > 1 && choice ? (
    <Menu>
      <DropdownTrigger
        render={
          <Button type="button" variant="ghost" trailingIcon={ChevronDown} data-composer-choices={choices.length} className={fingers ? '-my-2.5 -mr-2 shrink-0' : '-my-1 -mr-1.5 shrink-0'}>
            {shortLabel}
          </Button>
        }
      />
      <MenuContent align="end" className="w-[400px] max-w-[calc(100vw-24px)]" collisionPadding={12} checkedIndex={choices.indexOf(choice)}>
        <DropdownLabel>Ways to answer</DropdownLabel>
        {choices.map((entry, i) => (
          <MenuItem key={choiceKey(entry)} index={i} label={labelOf(entry)} checked={entry === choice} onSelect={() => setHeld({ chosen: choiceKey(entry), picked: true, after: null })} />
        ))}
      </MenuContent>
    </Menu>
  ) : null;

  const then = <ThenNext next={next} on={thenNext} onChange={onThenNext} />;
  let composer: ReactNode;
  if (choice?.kind === 'draft') {
    composer = (
      <DraftComposer
        key={`${choice.item.workspace}:${draftConfirmKey(choice.item)}`}
        item={choice.item}
        closed={closed.has(choice.item.id)}
        waiting={waiting}
        to={person.name}
        account={accountOf(choice.item.id)}
        menu={menu}
        then={then}
        offline={offline}
        stamp={stamp}
        onSnapshot={onSnapshot}
        onConfirmed={onConfirmed}
        onUnsaved={onUnsaved}
      />
    );
  } else if (choice?.kind === 'reply') {
    composer = (
      <ReplyComposer
        key={`${choice.item.workspace}:${choice.item.id}:${filled}`}
        item={choice.item}
        answering={replies.length > 1 ? excerptOf(lastWords(choice.item), 120) || null : null}
        menu={menu}
        then={then}
        offline={offline}
        nowMs={nowMs}
        onSnapshot={onSnapshot}
        onTaken={onConfirmed}
        onSent={onSentReply}
        onUnsaved={onUnsaved}
      />
    );
  } else if (choice?.kind === 'whatsapp') {
    composer = (
      <WhatsAppComposer key={`${choice.item.workspace}:${choice.item.id}:${filled}`} item={choice.item} to={person.name} menu={menu} onUnsaved={onUnsaved} />
    );
  } else {
    // The words of a draft that closed while it was open, with what the operator changed in it
    const closedDraft = status === 'gone' ? thread.drafts[0]?.item : null;
    const closedCut = closedDraft ? isCut(closedDraft.fullText) : false;
    const closedIncomplete = closedCut || Boolean(closedDraft?.missingLinks);
    const closedWords = !closedDraft ? '' : closedCut ? draftWords(closedDraft.fullText) : readDraftText(closedDraft).text;
    composer = (
      <ComposerFrame
        data-comms-next
        data-read-only
        chip={{ tone: 'neutral', icon: Eye, label: 'Read only here' }}
        to={`${person.name} · ${thread.channel}`}
        hint={readOnlyLine({ person, thread, status, name, answered: answeredAt !== null })}
        className={QUIET_FRAME}
        left={closedWords && !closedIncomplete && <Button type="button" variant="secondary" data-copy-closed onClick={() => void copyWords(closedWords)}>Copy the text</Button>}
      >
        {closedWords && <ComposerWords data-closed-draft>{closedWords}</ComposerWords>}
      </ComposerFrame>
    );
  }
  return (
    <div ref={rootRef}>
      {left && (
        <LeftTextNotice
          left={left}
          status={choices.length > closed.size ? 'answerable' : status}
          busy={dropping}
          onUse={field && !fieldMayBeOut && !left.lockedAt && left.kind !== 'note' ? takeLeft : null}
          onDrop={drop}
        />
      )}
      {composer}
    </div>
  );
}

/** Where to answer when this screen cannot, and what happens then. */
export function readOnlyLine({ person, thread, status, name, answered = false }: {
  person: Pick<CommsPerson, 'kind'>;
  thread: CommsThread;
  status: OpenView['status'];
  name: string;
  answered?: boolean;
}): string {
  if (status === 'gone') {
    return thread.entries.length === 0 && thread.drafts.length > 0
      ? 'This draft is closed. The agent went on in its thread, or it was put away. Nothing was sent from here.'
      : 'This conversation is not stored here any more.';
  }
  if (status === 'archived') {
    return person.kind === 'group' ? 'It comes back with the next message.' : `It comes back when ${name} writes again.`;
  }
  if (thread.channelGroup === 'Calls') return `These are the records of your calls with ${name}.`;
  const saved = thread.entries.at(-1)?.item?.linkedReply?.draftSaved;
  if (saved) return 'Your answer is a draft in Outlook. Open Outlook and send it there.';
  const where = onChannel(thread.channel);
  if (answered) return `Your answer is out. To add something, write to ${name} ${where}.`;
  if (thread.next === 'you') return `Answer ${name} ${where}. This clears once your answer shows up there.`;
  return `You can read this here. Write to ${name} ${where}.`;
}
