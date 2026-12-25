import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react';
import { REPLY_MAX_CHARS } from '@dusk/shared';
import {
  approvalLine, type Approval, type ApprovalAnswer, type ApprovalDecision, type ApprovalKind, type ApprovalNow, type CardApproval,
} from '@dusk/shared/t3-approvals';
import { AgentInline, AgentWords } from '@/components/inbox/AgentWords';
import { FIELD, NotSent } from '@/components/inbox/QuestionForm';
import { AnswerInT3, sourceOf, useOutOfReach } from '@/components/inbox/T3Question';
import { Banner, BannerDescription, BannerTitle } from '@/components/ui/banner';
import { Button, type ButtonProps } from '@/components/ui/button';
import { useAutoHeight } from '@/hooks/useAutoHeight';
import { useReadThrough } from '@/hooks/useReadThrough';
import { hasCodes } from '@/lib/agent-words';
import { answerT3, sayMissed } from '@/lib/answer-t3';
import { api, failureText, replyFailure } from '@/lib/api';
import { answerDraftKey, clearScopedDraft, readScopedDraft, writeScopedDraft } from '@/lib/draft-store';
import type { DashboardSnapshot, InboxCard, ReplyFailure } from '@/lib/types';
import { cn } from '@/lib/utils';

/** What the agent's words are, by the kind of an approval. A non-shell tool is never called "Command". */
const WORDS: Record<ApprovalKind, string> = {
  command: 'Command', tool: 'Input', 'file-read': 'File', 'file-change': 'File', 'mcp-elicitation': 'Request', permission: 'Access', other: 'Request',
};
/** What leave for the session covers. Each agent decides itself what it takes for the same. */
const FROM_THEN_ON: Record<ApprovalKind, string> = {
  command: 'The agent can then run more commands in this session without asking.',
  tool: 'The agent can then do this again in this session without asking.',
  'file-read': 'The agent can then read more files in this session without asking.',
  'file-change': 'The agent can then change more files in this session without asking.',
  'mcp-elicitation': 'The agent can then do this again in this session without asking.',
  permission: 'The agent then keeps this access for the rest of the session.',
  other: 'The agent can then do this again in this session without asking.',
};
/** Why an agent with full access asks all the same. */
const DESPITE = {
  ask_rule: 'This agent has full access, but a rule in its own settings asks for this.',
  provider_check: 'This agent has full access, but it stops here for a check of its own.',
};

/** What an answer is called on its button and once it is given. An agent with another name for its plain yes may not mean one time. */
const namesOf = (decision: ApprovalDecision, { choices }: Pick<Approval, 'choices'>): readonly [button: string, given: string] => ({
  accept: choices.some((one) => one.decision === 'accept' && one.label) ? ['Allow', 'Allowed'] as const : ['Allow once', 'Allowed once'] as const,
  acceptForSession: ['Allow for this session', 'Allowed for this session'] as const,
  decline: ['Decline', 'Declined'] as const,
})[decision];

interface Saying {
  name: string;
  /** True when `name` itself came from the agent (for example, a tool input field name) and must neutralize hidden letters. */
  isAgentName?: boolean;
  text: string;
  isCode?: boolean;
  /** Show even when `text` is empty (for example, a file cleared to empty content). */
  allowEmpty?: boolean;
  /** Plain explanation shown right below this item (not agent text). */
  note?: string;
}

/** All that the agent and its T3 say of an approval, one after the other, each under the name of what it is. */
function sayingsOf(approval: Approval, machine: string | undefined): Saying[] {
  const { app, title, called = null, tool = null, kind, words, fields = [], change = null, hooks, folder, reason, choices } = approval;
  const actionLabel = tool ? 'Input' : kind === 'file-change' && words.includes('\n') ? 'Files' : WORDS[kind];
  const fileOmittedNote = change?.omitted
    ? `T3 does not say what changes in ${words.includes('\n') ? 'these files' : 'this file'}.`
    : undefined;
  const items: (Omit<Saying, 'text'> & { text: string | null })[] = [
    { name: 'App', text: app },
    { name: 'Title', text: title },
    { name: 'What the agent calls it', text: called },
    { name: 'Tool', text: tool, isCode: true },
    ...(fields.length
      ? fields.map(({ name, value, isCode }) => ({ name, isAgentName: true, text: value, isCode: isCode ?? true, allowEmpty: true }))
      : [{ name: actionLabel, text: words, isCode: kind !== 'mcp-elicitation', note: fileOmittedNote }]),
    ...(change?.diff ? [{ name: 'Change', text: change.diff, isCode: true }] : []),
    ...(change && !change.diff && change.before !== null && change.before !== '' ? [{ name: 'Before', text: change.before, isCode: true }] : []),
    ...(change && !change.diff && change.after !== null ? [{ name: 'After', text: change.after, isCode: true, allowEmpty: true }] : []),
    ...(hooks ? [
      { name: 'Branch', text: hooks.branch, isCode: true },
      ...hooks.files.map((file) => ({ name: 'Hook file', text: file, isCode: true })),
      ...hooks.commands.flatMap(({ name, command }) => [{ name: 'Hook', text: name }, { name: 'What this hook runs', text: command, isCode: true }]),
    ] : []),
    // A command can run in another folder. Its agent's T3 then says so in the words above.
    { name: `The agent's folder${machine ? ` on ${machine}` : ''}`, text: folder, isCode: true },
    { name: 'Why, in the words of the agent', text: reason },
    ...choices.flatMap(({ decision, label, warning }) => [
      { name: `“${namesOf(decision, approval)[0]}” in the words of the agent`, text: label },
      { name: `Warning for “${namesOf(decision, approval)[0]}”`, text: warning },
    ]),
  ];
  return items.filter((one): one is Saying => one.text !== null && (one.allowEmpty || one.text !== ''));
}

/** What stands above the answers. The history of T3 on this computer says all of it too, and offers none. */
const saidIn = ({ kind, title, called, tool, words, fields, change, reason, app, hooks, despite, folder }: Approval) =>
  JSON.stringify([kind, title, called, tool, words, fields, change, reason, app, hooks, despite, folder]);

interface Read {
  /** The approval, and which words of it, that this was read for. */
  asked: string | null;
  now: ApprovalNow | null;
  error: string | null;
  /** What the person saw first, and the mark of the first that they could answer. */
  first: { said: string; mark: string | null } | null;
}

/**
 * What T3 says of an approval. No card has the words of the agent, so a page reads them when a person looks, and again
 * whenever something about the card changes, so that nobody decides about words from before.
 */
function useApproval(card: InboxCard, { requestId, version, isUnsure }: CardApproval, isShut: boolean, away: string | null) {
  const [turn, setTurn] = useState(0);
  const [read, setRead] = useState<Read>({ asked: null, now: null, error: null, first: null });
  const askedAt = (sourceOf(card) as { askAt?: string } | undefined)?.askAt ?? card.askCreatedAt;
  const asked = `${requestId} ${version} ${askedAt ?? ''}`;
  const firstOf = (first: Read['first'], approval: Approval | null | undefined) => (!approval ? first
    : { said: first?.said ?? saidIn(approval), mark: first?.mark ?? (approval.choices.length ? approval.mark : null) });
  useEffect(() => {
    if (isShut) return;
    const reading = new AbortController();
    const take = (now: ApprovalNow | null, error: string | null) => {
      if (reading.signal.aborted) return;
      // What was read before stays while T3 does not say it again.
      setRead((before) => ({ asked, error, now: now ?? (before.asked === asked ? before.now : null), first: firstOf(before.first, now?.approval) }));
    };
    void api.approval(card.id, reading.signal).then((now) => take(now, null), (error: unknown) => take(null, failureText(error)));
    return () => reading.abort();
  }, [card.id, card.status, asked, isUnsure, isShut, away, turn]);
  const isCurrent = read.asked === asked;
  const now = isCurrent ? read.now : null;
  const { approval } = now ?? {};
  return {
    now,
    error: isCurrent ? read.error : null,
    /** The person can answer it, and saw something else before, or the same of a request that is over. */
    news: !approval?.choices.length ? null
      : saidIn(approval) !== read.first?.said ? 'The agent changed what it asks. Read it again, then answer.'
        : approval.mark !== read.first.mark ? 'The agent asks this again. Read it again, then answer.' : null,
    /** Reads it again. `tried`: an answer that may have arrived. Only that one can go out again, until T3 says more. */
    again(tried?: ApprovalAnswer) {
      if (tried) setRead((before) => (before.now ? { ...before, now: { ...before.now, tried } } : before));
      setTurn((before) => before + 1);
    },
  };
}

const NOTE = 'text-[12px] leading-[17px] text-[var(--ink-secondary)]';

/** What stands where something is missing for now. */
const Unread = ({ children, again }: { children: ReactNode; again?(): void }) => <div data-approval-unread
  className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[var(--ink-secondary)]">
  <p>{children}</p>
  {again && <Button type="button" size="compact" variant="secondary" className="pointer-coarse:h-11" onClick={() => again()}>Try again</Button>}
</div>;

/** A button that takes no press yet can be reached with the keyboard all the same, and that brings it into sight. */
function Press({ isOff, onPress, className, ...props }: Omit<ButtonProps, 'onClick' | 'disabled'> & { isOff: boolean; onPress(): void }) {
  return <Button type="button" aria-disabled={isOff || undefined} onClick={() => { if (!isOff) onPress(); }}
    className={cn('aria-disabled:cursor-default aria-disabled:opacity-50 pointer-coarse:h-11', className)} {...props} />;
}

/** The answers that T3 offers, after the words. */
function Answers({ card, approval, tried, away, endRef, isRead, toStart, onAnswer }: {
  card: InboxCard; approval: Approval; tried: ApprovalAnswer | null; away: string | null; onAnswer(answer: ApprovalAnswer): Promise<void>;
} & Pick<ReturnType<typeof useReadThrough>, 'endRef' | 'isRead' | 'toStart'>) {
  const { kind, mark, choices, requestId, takesReason } = approval;
  const draftKey = answerDraftKey(card, requestId);
  // What was typed for the words before stays, and the person sees it before it goes out.
  const [reason, setReason] = useState(() => readScopedDraft(draftKey, mark)?.value ?? '');
  const [going, setGoing] = useState<ApprovalDecision | null>(null);
  const [failure, setFailure] = useState<ReplyFailure | null>(null);
  const field = useRef<HTMLTextAreaElement | null>(null);
  useAutoHeight(field, reason, 168);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const about = useId();
  const why = reason.trim();
  const isOff = !isRead || away !== null || going !== null;

  const send = async (answer: ApprovalAnswer) => {
    setGoing(answer.decision);
    setFailure(null);
    try {
      await onAnswer(answer);
      clearScopedDraft(draftKey);
    } catch (error) {
      const failed = replyFailure(error);
      if (alive.current) setFailure(failed);
      else sayMissed(card, failed);
    } finally {
      if (alive.current) setGoing(null);
    }
  };
  const answer = (decision: ApprovalDecision, variant: ButtonProps['variant'], more: Partial<ButtonProps> = {}) => (
    choices.some((one) => one.decision === decision) && <Press key={decision} variant={variant} data-approve={decision} loading={going === decision}
      isOff={isOff || (decision !== 'decline' && why !== '')} onPress={() => void send({ decision, ...(decision === 'decline' && why && { feedback: why }) })} {...more}>
      {namesOf(decision, approval)[0]}
    </Press>);

  return <>
    {!tried && takesReason && <textarea ref={field} rows={1} value={reason} readOnly={going !== null} dir="auto" maxLength={REPLY_MAX_CHARS} data-approval-reason
      placeholder="If you decline, say why (optional)" aria-label="If you decline, say why (optional)" className={cn(FIELD, 'resize-none')}
      onChange={({ target: { value } }) => {
        setReason(value);
        writeScopedDraft(draftKey, value, mark);
      }}
      onKeyDown={(event) => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) event.currentTarget.blur(); }} />}
    {tried && !going ? <Banner status="warning" size="compact" className="mb-4" data-answer-unsure>
      <BannerTitle>Not known yet whether your answer arrived</BannerTitle>
      <BannerDescription>
        {failure && `${failure.error} `}You said “{namesOf(tried.decision, approval)[0]}”{tried.feedback && `, with “${tried.feedback}”`}. You can send the same answer again. It arrives only once.
      </BannerDescription>
    </Banner> : failure && !failure.mayHaveArrived && <NotSent error={failure.error} />}
    {away && <p data-answer-blocked className={NOTE}>{away} cannot be reached right now. You can answer this once it is back.</p>}
    {!away && toStart && <p data-approval-skipped className={NOTE}>
      Read this from its start before you answer. <button type="button" data-approval-start className="cursor-pointer font-medium text-[var(--brand-ink)] underline underline-offset-2" onClick={toStart}>Go to the start</button>
    </p>}
    {why !== '' && !tried && <p className={NOTE}>To allow this, clear what you wrote. It goes out only with “Decline”.</p>}
    <div ref={endRef} data-approval-answers className="space-y-3">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {tried ? <Press isOff={isOff} loading={going !== null} data-approve-again onPress={() => void send(tried)}>Send the same answer again</Press>
          : <>{answer('decline', 'secondary')}{answer('accept', 'primary')}</>}
      </div>
      {!tried && choices.some(({ decision }) => decision === 'acceptForSession') && <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1.5">
        <p id={about} className={NOTE}>{FROM_THEN_ON[kind]}</p>
        {answer('acceptForSession', 'tertiary', { 'aria-describedby': about })}
      </div>}
    </div>
  </>;
}

/** The words of an approval, from the first to the last, and what can be done about them. */
function Whole({ card, approval, now, away, again, onAnswer }: {
  card: InboxCard; approval: Approval; now: ApprovalNow; away: string | null; again(): void; onAnswer(answer: ApprovalAnswer): Promise<void>;
}) {
  const { startRef, ...read } = useReadThrough();
  const sayings = sayingsOf(approval, sourceOf(card)?.environmentName);
  return <>
    <div ref={startRef} />
    {approval.despite && <p className="text-[var(--ink-secondary)]">{DESPITE[approval.despite]}</p>}
    <dl className="space-y-3">
      {sayings.map(({ name, isAgentName, text, isCode, note }, at) => <div key={at}>
        <dt className={cn('mb-1', NOTE)}>{isAgentName ? <AgentInline text={name} /> : name}</dt>
        <dd><AgentWords text={text} isCode={isCode} /></dd>
        {note && <p data-file-change-omitted className={cn('mt-1.5', NOTE)}>{note}</p>}
      </div>)}
    </dl>
    {sayings.some(({ name, isAgentName, text }) => (isAgentName && (name.includes('\n') || hasCodes(name))) || hasCodes(text)) && <p data-letter-codes className={NOTE}>
      A mark such as U+200B stands for a letter that does not show, or that only looks like another one.
    </p>}
    {card.status === 'open' && (now.kept || !approval.choices.length ? <Kept card={card} now={now} again={again} />
      : <Answers card={card} approval={approval} tried={now.tried} away={away} onAnswer={onAnswer} {...read} />)}
  </>;
}

/** Why no answer can be given on the card. */
function Kept({ card, now: { approval, kept }, again }: { card: InboxCard; now: ApprovalNow; again(): void }) {
  const there = { machine: sourceOf(card)?.environmentName, threadLink: card.threadLink };
  if (kept === 'over') return <p data-approval-over className="text-[var(--ink-secondary)]">T3 no longer waits for this.</p>;
  if (kept === 'away') return <Unread again={again}>T3 cannot be reached right now. You can answer this once it is back.</Unread>;
  if (!approval) return <AnswerInT3 why="Not all of this can be shown here." {...there} />;
  if (kept === 'gone') return <AnswerInT3 why="The agent's session has ended, so it takes no answer any more." act="Start it again" {...there} />;
  return kept ? <AnswerInT3 why={null} kept={kept} {...there} /> : <AnswerInT3 why="T3 offers no answer to this that can be given here." {...there} />;
}

/** What an agent asks leave for: all of it as the agent wrote it, and after that the answers that T3 offers. */
export function T3Approval({ card, asked, online, onSnapshot }: {
  card: InboxCard; asked: CardApproval; online: boolean; onSnapshot(snapshot: DashboardSnapshot): void;
}) {
  const source = sourceOf(card);
  const away = useOutOfReach(card, online);
  // The history of T3 on this computer says it also while that T3 is closed.
  const isShut = away !== null && (!online || source !== undefined);
  const { now, error, news, again } = useApproval(card, asked, isShut, away);
  const approval = now?.approval;
  const answer = (said: ApprovalAnswer) => answerT3(card, api.answerApproval(card.id, approval!, said),
    `${namesOf(said.decision, approval!)[1]}${source ? ` on ${source.environmentName}` : ''}`, onSnapshot)
    .catch((failed: unknown) => {
      again(replyFailure(failed).mayHaveArrived ? said : undefined);
      throw failed;
    });
  const isOpen = card.status === 'open';
  const shownKind = approval?.kind ?? asked.kind;
  // The conversation around it is read out as it grows, and a command can be long.
  return <div data-approval={shownKind} aria-live="off" className="space-y-3 text-[13px] leading-[19px] text-[var(--ink)]">
    <p className="text-[14px] leading-[20px]" style={{ fontVariationSettings: '"wght" 600' }}>{approvalLine(shownKind)}</p>
    {isOpen && news && <p role="alert" className="text-[12px] leading-[17px] text-[var(--u-high-ink)]">{news}</p>}
    {now && approval ? <Whole key={approval.mark} card={card} approval={approval} now={now} away={away} again={again} onAnswer={answer} />
      : now ? isOpen && <Kept card={card} now={now} again={again} />
        : isShut ? <Unread>{away} cannot be reached right now. The rest shows here once it is back.</Unread>
          : error ? <Unread again={again}>{error}</Unread> : <Unread>Reading the rest from T3…</Unread>}
  </div>;
}
