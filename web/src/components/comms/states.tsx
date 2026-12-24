import { BRAND, toolState, type ConnectorSetupResponse, type ToolState } from '@dusk/shared';
import type { WhatsAppStatusResponse } from '@dusk/shared/whatsapp';
import { useEffect, useState, type ReactNode } from 'react';
import { AlertCircle, Archive, CheckCheck, MessagesSquare, PencilLine, Plug, RefreshCw, type LucideIcon } from 'lucide-react';
import { listWords } from '@/components/connectors/tool-words';
import { rowWords } from '@/components/whatsapp/whatsapp-words';
import { useAgainWhenBack } from '@/lib/away';
import type { LostConversation, LostReason, PeopleTab } from '@/lib/comms-people';
import { connectorsApi } from '@/lib/connectors-api';
import { whatsappApi } from '@/lib/whatsapp-api';
import { Button } from './controls';

const PLATE = {
  ok: 'bg-[var(--ok-soft)] text-[var(--ok-ink)]',
  care: 'bg-[var(--u-high-soft)] text-[var(--u-high-ink)]',
  quiet: 'bg-[var(--surface-subtle)] text-[var(--ink-secondary)]',
} as const;

/** One state in the middle of an area: what is so, why, and what to press next. */
function State({ icon: Icon, tone, title, line, children, ...props }: {
  icon: LucideIcon;
  tone: keyof typeof PLATE;
  title: string;
  line: string;
  children?: ReactNode;
} & { [key: `data-${string}`]: string | undefined }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-6 py-10 text-center" {...props}>
      <div className={`mb-4 flex size-11 shrink-0 items-center justify-center rounded-2xl ${PLATE[tone]}`}>
        <Icon className="size-5" aria-hidden />
      </div>
      <h2 className="max-w-md text-[19px] leading-[26px] text-balance text-[var(--ink)]" style={{ fontVariationSettings: '"wght" 620' }}>
        {title}
      </h2>
      <p className="mt-1 max-w-sm text-[13px] leading-[19px] text-pretty text-[var(--ink-secondary)]">{line}</p>
      {children && <div className="mt-5 flex flex-wrap items-center justify-center gap-2">{children}</div>}
    </div>
  );
}

/** The tools that bring messages, by their IDs in the list of tools. WhatsApp answers for itself. */
const BRINGS_MESSAGES: ReadonlySet<string> = new Set(['slack', 'missive', 'outlook-zoho']);
const anyOf = new Intl.ListFormat('en-GB', { type: 'disjunction' });

/** How soon an account that cannot be read is looked at again. */
export const LOOK_AGAIN_MS = 10_000;

/** The tools that bring messages, by name. */
interface Accounts {
  works: string[];
  /** Connected, and closed to this app right now. */
  stuck: string[];
  /** What a person can connect here. */
  offered: string[];
  /** Whether every tool said how it stands. Null before the first answer. */
  known: boolean | null;
}

function standing(setup: ConnectorSetupResponse | null, whatsapp: WhatsAppStatusResponse | null): Accounts {
  const accounts: Accounts = { works: [], stuck: [], offered: [], known: setup !== null };
  const put = (name: string, state: ToolState) =>
    accounts[state === 'connected' ? 'works' : state === 'sign_in_again' || state === 'locked' ? 'stuck' : 'offered'].push(name);
  for (const tool of setup?.services ?? []) {
    if (BRINGS_MESSAGES.has(tool.id)) put(tool.name, tool.intake?.state === 'failed' ? 'sign_in_again' : toolState(tool));
  }
  if (whatsapp) {
    if (whatsapp.state !== 'not_mac') put('WhatsApp', rowWords(whatsapp, false, null).state);
  } else if (setup?.computer.mac) accounts.known = false;
  return accounts;
}

function useAccounts(ask: boolean): Accounts {
  const [accounts, setAccounts] = useState<Accounts>({ works: [], stuck: [], offered: [], known: null });
  const [round, setRound] = useState(0);
  const again = () => setRound((n) => n + 1);
  useAgainWhenBack(accounts.known === false, again);
  // The person may be putting it right in Settings or on the Mac, and a sign-in may renew itself.
  useEffect(() => {
    if (accounts.stuck.length === 0) return;
    const timer = setTimeout(again, LOOK_AGAIN_MS);
    return () => clearTimeout(timer);
  }, [accounts]);
  useEffect(() => {
    if (!ask) return;
    let alive = true;
    const answered = <T,>(result: PromiseSettledResult<T>) => (result.status === 'fulfilled' ? result.value : null);
    void Promise.allSettled([connectorsApi.getSetup(), whatsappApi.status()]).then(([setup, whatsapp]) => {
      if (alive) setAccounts(standing(answered(setup), answered(whatsapp)));
    });
    return () => {
      alive = false;
    };
  }, [ask, round]);
  return accounts;
}

export interface NobodyProps {
  tab: PeopleTab;
  counts: Record<PeopleTab, number>;
  /** Whether people are stored in any workspace. */
  anyone: boolean;
  /** The open workspace, when only one is shown. */
  workspaceLabel: string | null;
  /** Drafts that wait as a card in Needs you. */
  inNeedsYou: number;
  syncing: boolean;
  onSync?: () => void;
  onTab: (tab: PeopleTab) => void;
  onEveryWorkspace?: () => void;
  onOpenConnectors?: () => void;
  onOpenNeedsYou?: () => void;
}

/** Fills the screen when a tab has nobody in it and nothing narrows it down. */
export function Nobody({
  tab, counts, anyone, workspaceLabel, inNeedsYou, syncing, onSync, onTab, onEveryWorkspace, onOpenConnectors, onOpenNeedsYou,
}: NobodyProps) {
  const { works, stuck, offered, known } = useAccounts(!anyone);
  const their = (names: string[]) => (names.length > 1 ? 'their' : 'its');
  const connect = onOpenConnectors && (
    <Button type="button" size="default" variant="primary" leadingIcon={Plug} data-connect-account onClick={onOpenConnectors}>
      {stuck.length > 0 ? 'See what to do' : 'Connect an account'}
    </Button>
  );

  const check = onSync && (
    <Button type="button" size="default" variant="secondary" leadingIcon={RefreshCw} loading={syncing} disabled={syncing} data-check-now onClick={onSync}>
      Check now
    </Button>
  );

  if (!anyone) {
    if (known === null) return <div role="status" aria-label="Looking for connected accounts" data-comms-empty="asking" className="flex-1" />;
    if (stuck.length > 0) {
      const others = works.length > 0 ? ` ${listWords(works)} ${works.length > 1 ? 'are' : 'is'} connected.` : '';
      return (
        <State
          data-comms-empty="stuck"
          icon={AlertCircle}
          tone="care"
          title="No conversations yet"
          line={`${BRAND.name} cannot read ${listWords(stuck)} right now, so ${their(stuck)} messages do not show up here.${others}`}
        >
          {connect}
          {check}
        </State>
      );
    }
    if (works.length === 0 && known) {
      return (
        <State
          data-comms-empty="no-account"
          icon={MessagesSquare}
          tone="quiet"
          title="See everyone who writes to you in one place"
          line={`Connect ${anyOf.format(offered) || 'an account'}, and ${their(offered)} messages show up here. Nothing is sent without you.`}
        >
          {connect}
        </State>
      );
    }
    const connected = works.length > 0;
    return (
      <State
        data-comms-empty={connected ? 'connected' : 'unknown'}
        icon={MessagesSquare}
        tone="quiet"
        title="No conversations yet"
        line={connected
          ? 'Your account is connected. People show up here once they write to you, or you to them.'
          : 'People show up here once an account is connected and they write to you.'}
      >
        {check}
        {!connected && connect}
      </State>
    );
  }

  if (counts.all === 0) {
    return (
      <State
        data-comms-empty="workspace"
        icon={MessagesSquare}
        tone="quiet"
        title={workspaceLabel ? `Nobody wrote in ${workspaceLabel} yet` : 'No open conversations'}
        line={workspaceLabel ? 'There are conversations in your other workspaces.' : 'Every conversation is archived. Each comes back with the next message.'}
      >
        {workspaceLabel && onEveryWorkspace && <Button type="button" size="default" variant="secondary" onClick={onEveryWorkspace}>Show all workspaces</Button>}
      </State>
    );
  }

  const everyone = (
    <Button type="button" size="default" variant="secondary" data-show-everyone onClick={() => onTab('all')}>
      {`See everyone (${counts.all})`}
    </Button>
  );
  if (tab === 'drafts') {
    return (
      <State
        data-comms-empty="drafts"
        icon={PencilLine}
        tone="quiet"
        title="No drafts to check"
        line={
          inNeedsYou > 0
            ? `${inNeedsYou === 1 ? 'One draft is a card' : `${inNeedsYou} drafts are cards`} in Needs you. Answer ${inNeedsYou === 1 ? 'it' : 'them'} there.`
            : 'When an agent writes a message for someone, you check it here before you send it.'
        }
      >
        {inNeedsYou > 0 && onOpenNeedsYou && <Button type="button" size="default" variant="secondary" onClick={onOpenNeedsYou}>Open Needs you</Button>}
        {everyone}
      </State>
    );
  }
  return (
    <State
      data-comms-empty="waiting"
      icon={CheckCheck}
      tone="ok"
      title={workspaceLabel ? `Nobody waits on you in ${workspaceLabel}` : 'Nobody waits on you'}
      line="Whoever writes and has no answer yet shows up here."
    >
      {counts.drafts > 0 && (
        <Button type="button" size="default" variant="primary" data-show-drafts onClick={() => onTab('drafts')}>
          {counts.drafts === 1 ? 'Check 1 draft' : `Check ${counts.drafts} drafts`}
        </Button>
      )}
      {everyone}
    </State>
  );
}

/** In the list, when a search, a filter or the open tab leaves nobody. */
export function NoRows({ query, filter, tab, onClearQuery, onClearFilter, onTab }: {
  query: string;
  /** The channel the list is narrowed to. */
  filter: string | null;
  tab: PeopleTab;
  onClearQuery: () => void;
  onClearFilter: () => void;
  onTab: (tab: PeopleTab) => void;
}) {
  const searched = query.trim();
  const line = searched
    ? `Nobody matches “${searched}”${filter ? ` in ${filter}` : ''}.`
    : filter
      ? `Nobody here in ${filter}.`
      : tab === 'drafts' ? 'No drafts to check.' : tab === 'waiting_on_you' ? 'Nobody waits on you.' : 'No conversations.';
  return (
    <div data-comms-empty={searched ? 'search' : filter ? 'filter' : tab} className="flex flex-col items-center gap-3 px-4 py-10 text-center">
      <p className="text-[13px] leading-[19px] text-pretty break-words text-[var(--ink-secondary)] [overflow-wrap:anywhere]">{line}</p>
      <div className="flex flex-wrap justify-center gap-1.5">
        {searched && <Button type="button" variant="secondary" onClick={onClearQuery}>Clear search</Button>}
        {filter && <Button type="button" variant="secondary" onClick={onClearFilter}>All channels</Button>}
        {tab !== 'all' && <Button type="button" variant={searched || filter ? 'ghost' : 'secondary'} onClick={() => onTab('all')}>{searched ? 'Search everyone' : 'See everyone'}</Button>}
      </div>
    </div>
  );
}

const LOST: Record<Exclude<LostReason, 'asking'>, { title: string; line: string }> = {
  archived: { title: 'This conversation is archived', line: 'It comes back with the next message.' },
  answered: { title: 'You answered already', line: 'The conversation comes back with the next message.' },
  replaced: { title: 'This draft is not here any more', line: 'The agent went on in its thread, or it was put away.' },
  sent: { title: 'This draft was sent already', line: 'It was marked as sent, so there is nothing left to check.' },
  gone: { title: 'This conversation is not stored here any more', line: 'No other conversation was opened in its place.' },
  unread: { title: 'This conversation could not be read', line: `${BRAND.name} did not answer.` },
};

/** A card or a link named a conversation that is closed or gone. No other one opens in its place. */
export function LostConversationPane({ lost, name, onOpenPerson, onEveryone, onTryAgain }: {
  lost: LostConversation;
  /** Their person, when they have others here. */
  name: string | null;
  onOpenPerson: () => void;
  onEveryone: () => void;
  onTryAgain: () => void;
}) {
  if (lost.why === 'asking') return <div role="status" aria-label="Looking for this conversation" data-comms-asking className="flex-1" />;
  const { title, line } = LOST[lost.why];
  const unread = lost.why === 'unread';
  return (
    <State
      data-comms-missing={lost.why}
      icon={lost.why === 'archived' ? Archive : lost.why === 'sent' || lost.why === 'answered' ? CheckCheck : AlertCircle}
      tone={unread || lost.why === 'gone' ? 'care' : 'quiet'}
      title={title}
      line={name ? `${line} ${name} has other conversations here.` : line}
    >
      {unread && <Button type="button" size="default" variant="primary" leadingIcon={RefreshCw} onClick={onTryAgain}>Try again</Button>}
      {name && <Button type="button" size="default" variant="primary" data-open-person onClick={onOpenPerson}>{`Open ${name}`}</Button>}
      <Button type="button" size="default" variant="secondary" data-show-everyone onClick={onEveryone}>Show everyone</Button>
    </State>
  );
}
