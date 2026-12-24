import { readClosingAsk } from '../../collectors/closing-card.js';
import { evaluateT3ThreadAsks, parseClosingBlock, type CardMark, type DispatchedReplyRecord, type ThreadEvalMessage } from '../../collectors/t3.js';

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
    const { fingerprint } = readClosingAsk('th', 'th', text!, parseClosingBlock(text!, created_at)!);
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
    /** The person answers on the card, which closes, or asks something back there, and it stays open. */
    card(ask: string, words: string, { closes = true } = {}) {
      if (closes) mark(ask, false);
      dispatches.set(messages.length, { cardId: ask, askMessageId: asked.get(ask), messageHash: '', messageId: `m-${messages.length}`, createdAtMs: 0 });
      return turn('user', `[Re: ${ask}]\n\n${words}`);
    },
    types: (words: string, id?: string) => turn('user', words, id),
    otherAgent: (words = 'The export is ready.') => turn('agent', words),
    done: (runId = run, words = 'All set.') => { say('assistant', 'agent', `${words}\n\n${block('DONE')}`, runId); },
    says: (words: string, state = 'RUNNING') => { say('assistant', 'agent', `${words}\n\n${block(state)}`, run); },
    progress: (words: string) => { say('assistant', 'agent', words, run); },
    closesCard: (ask: string) => mark(ask, false),
    opensCard: (ask: string) => mark(ask, true),
    read: (from = ruleFrom) => evaluateT3ThreadAsks({ threadId: 'th', messages, dispatches, doneRuleFrom: from, cardMarks }),
    open: (from = ruleFrom) => {
      const names = new Map([...asked].map(([ask, id]) => [id, ask]));
      return t.read(from).unresolvedAsks.map((ask) => names.get(ask.messageId!));
    },
    messages, dispatches, cardMarks,
  };
  return t;
}

/** Whether T3 names the run of each message, as every T3 of today does, or none, as an older one. */
export const RUNS = [['with runs named', { named: true }], ['with no run named', { named: false }]] as const;
