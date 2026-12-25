import { readClosingAsk } from '../../collectors/closing-card.js';
import { evaluateT3ThreadAsks, parseClosingBlock, type CardMark, type DispatchedReplyRecord, type ThreadEvalMessage } from '../../collectors/t3.js';
import { emptyEvidence, noteWindow, openClosingAsks, type ThreadEvidence } from '../../t3-host/asks.js';
import { openInPassing } from '../../t3-host/passing-asks.js';

const block = (state: string, asks = ['none'], byDefault = 'none') =>
  [state, ...asks.flatMap((ask) => [`Needs operator: ${ask}`, `Default: ${byDefault}`])].join('\n');

/**
 * A thread as its reading sees it, one message a minute. `run` is what T3 names on a message: with `named`
 * every message carries one, a message of the agent that of the message it answers, and else none does.
 */
export function thread({ named = true, ruleFrom = 0 } = {}) {
  const messages: ThreadEvalMessage[] = [];
  const dispatches = new Map<number, DispatchedReplyRecord>();
  const cardMarks: CardMark[] = [];
  const asked = new Map<string, string>();
  let minutes = 0;
  let run = 'run-0';
  const now = () => new Date(Date.UTC(2026, 11, 24, 6) + (minutes += 1) * 60_000).toISOString();
  const say = (role: 'user' | 'assistant', createdBy: string, text: string, runId: string, id = `m-${messages.length}`) => {
    messages.push({ message_id: id, role, created_by: createdBy, created_at: now(), text, run_id: named ? runId : null });
    return id;
  };
  const turn = (createdBy: string, text: string, id?: string) => {
    run = `run-${messages.length}`;
    say('user', createdBy, text, run, id);
    return run;
  };
  const mark = (ask: string, open: boolean) => {
    const { message_id: askMessageId, text, created_at } = messages.find((m) => m.message_id === asked.get(ask))!;
    const { fingerprint } = readClosingAsk('th', text!, parseClosingBlock(text!, created_at)!);
    cardMarks.push({ fingerprint, askMessageId, at: now(), open });
  };
  const t = {
    /** The agent asks this, or several things at once, in a turn of its own unless `in` names one. */
    asks(asks: string | string[], { byDefault = 'none', state = 'NEEDS YOU', in: runId = '', words = 'Here is where it stands.' } = {}) {
      if (!runId) turn('agent', 'Go on.');
      const id = say('assistant', 'agent', `${words}\n\n${block(state, [asks].flat(), byDefault)}`, runId || run);
      asked.set([asks].flat().join(), id);
      return runId || run;
    },
    fails(ask = 'none') {
      turn('agent', 'Go on.');
      asked.set('failure', say('assistant', 'agent', `The import stopped.\n\n${block('FAILED', [ask])}`, run));
    },
    /**
     * The person answers on the card, which closes, or asks something back there, and it stays open. So does a card that asks
     * more than this: `on` names all that it asks.
     */
    card(ask: string, words: string, { on = [ask], closes = on.length === 1 }: { on?: string[]; closes?: boolean } = {}) {
      const its = on.join();
      if (closes) mark(its, false);
      dispatches.set(messages.length, { cardId: its, askMessageId: asked.get(its), messageHash: '', messageId: `m-${messages.length}`, createdAtMs: 0 });
      return turn('user', `[Re: ${ask}]\n\n${words}`);
    },
    types: (words: string, id?: string) => turn('user', words, id),
    /** The person answers a question that T3 itself waits on. T3 writes that down as their message, in the run that asked. */
    answersT3: (words: string, kind = 'async-answer') => say('user', 'user', words, run, `${kind}:request-${messages.length}`),
    otherAgent: (words = 'The export is ready.') => turn('agent', words),
    done: (runId = run, words = 'All set.') => { say('assistant', 'agent', `${words}\n\n${block('DONE')}`, runId); },
    says: (words: string, state = 'RUNNING') => { say('assistant', 'agent', `${words}\n\n${block(state)}`, run); },
    progress: (words: string) => { say('assistant', 'agent', words, run); },
    closesCard: (ask: string) => mark(ask, false),
    opensCard: (ask: string) => mark(ask, true),
    read: (from = ruleFrom) => evaluateT3ThreadAsks({ threadId: 'th', messages, dispatches, doneRuleFrom: from, cardMarks }),
    /** What the connection to T3 knows of the thread. */
    evidence(from = ruleFrom): ThreadEvidence {
      const evidence = { ...emptyEvidence(), doneRuleFrom: from,
        sent: new Map([...dispatches.values()].map(({ messageId, askMessageId }) => [messageId!, askMessageId ?? null])) };
      noteWindow(evidence, messages.map(({ message_id, role, text, created_by, created_at, run_id }) => ({
        id: message_id!, role: role as 'user' | 'assistant', text: text!, createdBy: created_by as 'user' | 'agent', createdAt: created_at,
        updatedAt: created_at, streaming: false, runId: run_id })));
      return evidence;
    },
    open: (from = ruleFrom) => {
      const names = new Map([...asked].map(([ask, id]) => [id, ask]));
      return t.read(from).unresolvedAsks.map((ask) => names.get(ask.messageId!));
    },
    messages, dispatches, cardMarks,
  };
  return t;
}

/**
 * The marks of a person who opened every older question again, right after the newest one. They wait side by side then, and
 * what is said after has to be sorted between them. The questions are those with which `messages` begin, up to the first
 * that asks nothing, or all of the first `count` messages.
 */
export function olderOpenedAgain(threadId: string, messages: readonly ThreadEvalMessage[], count?: number): CardMark[] {
  const closings = messages.map(({ role, text, created_at }) => (role === 'assistant' ? parseClosingBlock(text!, created_at) : null));
  const upTo = count ?? closings.findIndex((closing) => !closing?.items.length);
  const asked = messages.slice(0, upTo < 0 ? undefined : upTo).flatMap(({ message_id, text, created_at }, i) =>
    (closings[i]?.items.length ? [{ askMessageId: message_id, created_at, fingerprint: readClosingAsk(threadId, text!, closings[i]).fingerprint }] : []));
  const at = new Date(Date.parse(asked.at(-1)!.created_at) + 1).toISOString();
  return asked.slice(0, -1).map(({ askMessageId, fingerprint }) => ({ fingerprint, askMessageId, at, open: true }));
}

/** Whether T3 names the run of each message, as every T3 of today does, or none, as an older one. */
export const RUNS = [['with runs named', { named: true }], ['with no run named', { named: false }]] as const;

export type Thread = ReturnType<typeof thread>;
/** The IDs of the messages whose questions wait, as each reader of a thread says. */
const READERS = {
  'on this computer': (t: Thread, from?: number) => t.read(from).unresolvedAsks.map((ask) => ask.messageId),
  'over a connection to T3': (t: Thread, from?: number) => {
    const evidence = t.evidence(from);
    return [...openInPassing(evidence), ...openClosingAsks(evidence)].map((mark) => mark.id);
  },
};
/** What waits, one list of questions for each message that asked, oldest first. */
export const open = (t: Thread, from?: number, reader: keyof typeof READERS = 'on this computer') => {
  const waiting = READERS[reader](t, from);
  return t.messages.filter((m) => waiting.includes(m.message_id))
    .map(({ text, created_at }) => parseClosingBlock(text!, created_at)!.items.map((item) => item.ask));
};
/** Every way to read a thread. Both readers go by the same rules. */
export const WAYS = (Object.keys(READERS) as (keyof typeof READERS)[]).flatMap((reader) => RUNS.map(([runs, given]) =>
  [`${reader}, ${runs}`, given, (t: Thread, from?: number) => open(t, from, reader)] as const));
