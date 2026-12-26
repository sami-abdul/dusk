import { createHash } from 'node:crypto';
import { withReading } from '../../asks/on-card.js';
import { isExcludedThreadTitle, isMetaThreadTitle, isOperatorRootThread, ORIGINAL_WORKSPACES, STARTING_WORKSPACES } from '../../config.js';
import type { ContextService } from '../../contexts/service.js';
import type { Store } from '../../db.js';
import { personTimeZone } from '../../person-time.js';
import type { EnvironmentAggregator } from '../../t3-host/aggregator.js';
import type { PullSource } from '../../pulls/types.js';
import type { MachineWork } from '../../t3-host/work-list.js';
import type { RuntimeConfig } from '../../types.js';
import type { AskedSources, SourceSnapshot } from '../service.js';
import type { SourceIssue } from '../sources.js';
import { projectPlace, type WorkFacts } from './facts.js';
import { moreOfCard, needOfCard, notBefore, type ThreadNeed } from './needs.js';
import { unasked } from './seen.js';
import type { OpenAsk } from './standing.js';

/** The machines, by their environment, and the tools that sent nothing since the start, or only a part. Their work is not gone, only nobody knows how it is now. */
export interface Away {
  machines: ReadonlySet<string>;
  tools: ReadonlySet<string>;
  /** The account that each tool was asked with, by a name that holds no secret. One that nobody asked yet is not there. */
  accounts: ReadonlyMap<string, string>;
  /** GitHub said nothing of who the person is. It does so only along with a pull request, and there can be none. */
  isNameless: boolean;
}

/** All that the finding reads, from what the server holds anyway. Nothing here asks a machine or a tool. */
export interface WorkSource {
  machines: () => readonly MachineWork[];
  pulls: PullSource;
  whole: Dependencies['tools']['whole'];
  /** What is known of the person's work now. */
  facts: () => Omit<WorkFacts, 'hidden'>;
  /** Another text as soon as the facts are others. */
  stamp: () => string;
  away: () => Away;
  /** Whether every machine and every tool that can say something did so since the start. */
  isRead: () => boolean;
  /** Whether there is a machine or a tool at all. */
  isThere: () => boolean;
  /** The asks that the Inbox shows, the most urgent first. */
  asks: () => readonly OpenAsk[];
  /** The asks that the person put off, from the time on that they gave. The Inbox shows none of them until then. */
  asksPutOff: () => readonly ThreadNeed[];
  /** Until when they put off a due task, by the ID that it has in `Work`. */
  tasksPutOff: () => ReadonlyMap<string, number>;
  /** What a thread is called now and the repository or project that it is in, for one that came after the last look. */
  threadNow: (environmentId: string, threadId: string) => { title: string; place: string | null } | null;
}

interface Dependencies {
  pulls?: PullSource;
  config: RuntimeConfig;
  store: Pick<Store, 'listTrackerItems' | 'listDueCards'>;
  contexts: Pick<ContextService, 'placeWorkstreams'>;
  tools: {
    held: () => SourceSnapshot; asked: () => AskedSources; logins: () => readonly string[];
    /** Every task of each of these places that is known whole, however it ended. A list stays the same one until something in it changes. */
    whole: (places: Iterable<string>) => ReadonlyMap<string, readonly SourceIssue[]>;
  };
  machines: Pick<EnvironmentAggregator, 'threadLists' | 'workLists' | 'workStamp' | 'threadNow' | 'openAsks' | 'putOffAsks'>;
}

type ThreadAsk = ReturnType<EnvironmentAggregator['openAsks']>[number];

/** Whether the person wrote the workspaces. Those of a fresh copy say nothing of their work. */
export const hasOwnWorkspaces = ({ workspaces }: Pick<RuntimeConfig, 'workspaces'>) => workspaces !== STARTING_WORKSPACES && workspaces !== ORIGINAL_WORKSPACES;

/** A due task as the Inbox knows it, such as `plane:<project>:<task>`, by the ID that it has in `Work`. */
const taskId = (item: string) => `${item.split(':')[0]}:${item.split(':').at(-1)}`;

/** What the settings file calls the person when it does not know their name. */
const ANYBODY = /^(?:me|you|operator)$/i;

export function workSource({ config, store, contexts, pulls, tools, machines }: Dependencies): WorkSource {
  const own = () => store.listTrackerItems().filter(({ ownerBucket }) => ownerBucket === 'me');
  const placed = ({ workstreams }: SourceSnapshot) => contexts.placeWorkstreams(workstreams);
  let last: { rows: SourceSnapshot['workstreams']; says: string } | undefined;
  let now: { stamp: string; machines: readonly MachineWork[] } | undefined;
  /** A short text for what the last read of the tools brought. One that brought the same again has the same. */
  const says = ({ workstreams: rows }: SourceSnapshot) => {
    if (last?.rows !== rows) last = { rows, says: createHash('sha1').update(JSON.stringify(rows)).digest('hex') };
    return last.says;
  };
  const zone = () => personTimeZone() ?? undefined;
  const from = ({ environmentId, threadId, card }: ThreadAsk): ThreadNeed =>
    ({ ref: `${environmentId}:${threadId}`, groupId: card.groupId ?? null, need: needOfCard(card, Date.now(), zone()) });
  /** As the Inbox shows it, in the words of a plan that read it and with all that this one found. */
  const shown = (one: ThreadAsk): ThreadAsk => ({ ...one, card: withReading(one.card) });
  /** The machines that went away after they sent their threads. */
  const lost = () => new Set(machines.threadLists().filter(({ state, arrived }) => arrived && (state === 'offline' || state === 'signed_out')).map(({ environmentId }) => environmentId));
  /** Whether an agent is still at work on one that went away is not known. */
  const listsNow = (gone: ReadonlySet<string>) => machines.workLists().map((one) => (gone.has(one.environmentId) ? unasked(one) : one));
  return {
    facts() {
      const gone = lost();
      const [items, names] = [own(), config.operatorNames.map((name) => name.trim()).filter((name) => name && !ANYBODY.test(name))];
      // A task that several people share names all of them.
      const assigned = items.flatMap(({ assigneeName }) => (assigneeName && !assigneeName.includes(',') ? assigneeName.trim() : []));
      return {
        workspaces: config.workspaces, ownWorkspaces: hasOwnWorkspaces(config),
        me: {
          names: [...new Set([...names.filter((name) => !name.startsWith('@')), ...assigned])],
          logins: [...new Set([...names.filter((name) => name.startsWith('@')).map((name) => name.slice(1)), ...tools.logins()])],
        },
        machines: listsNow(gone), board: placed(tools.held()), mine: new Set(items.map(({ issueKey }) => issueKey)),
        started: (thread) => isOperatorRootThread(config, thread),
        leftOut: (title) => isMetaThreadTitle(config, title) || isExcludedThreadTitle(config, title),
        now: Date.now(),
      };
    },
    stamp() {
      const [held, gone] = [tools.held(), lost()];
      const cutOff = gone.size ? machines.workLists().filter(({ environmentId, threads }) => gone.has(environmentId) && threads.some(({ running }) => running)).map(({ environmentId }) => environmentId) : [];
      return JSON.stringify([
        machines.workStamp(), cutOff, says(held), held.configured, [...tools.asked()], placed(held).map(({ id, contextId }) => [id, contextId]), own().map(({ issueKey }) => issueKey), tools.logins(),
      ]);
    },
    away() {
      const [{ configured }, asked] = [tools.held(), tools.asked()];
      return {
        machines: new Set(machines.threadLists().filter(({ state, arrived }) => state !== 'off' && !arrived).map(({ environmentId }) => environmentId)),
        // The GitHub CLI brings pull requests without an account.
        tools: new Set(configured.length ? (['github', ...configured] as const).filter((tool) => !asked.get(tool)?.hasAnswered) : []),
        accounts: new Map([...asked].map(([tool, { account }]) => [tool, account])),
        isNameless: configured.length > 0 && !tools.logins().length,
      };
    },
    isRead() {
      const asked = tools.asked();
      return machines.threadLists().every(({ state, arrived }) => arrived || state !== 'sending') && tools.held().configured.every((tool) => asked.has(tool));
    },
    isThere: () => machines.threadLists().some(({ state }) => state !== 'off') || tools.held().configured.length > 0,
    asks: () => machines.openAsks().map(shown).map((one) => ({ card: one.card.id, since: one.card.askCreatedAt, ...from(one), more: moreOfCard(one.card, Date.now(), zone()) })),
    asksPutOff: () => machines.putOffAsks().map(shown).flatMap((one) => {
      const until = Date.parse(one.card.snoozedUntil ?? '');
      const { need, ...ask } = from(one);
      return until ? [{ ...ask, need: notBefore(need, until, zone()) }] : [];
    }),
    tasksPutOff: () => new Map(store.listDueCards('snoozed').flatMap(({ snoozedUntil, taskIds }) =>
      (snoozedUntil ? taskIds.map((id) => [taskId(id), Date.parse(snoozedUntil)] as const) : []))),
    machines() {
      const gone = lost();
      const stamp = JSON.stringify([machines.workStamp(), [...gone]]);
      if (now?.stamp !== stamp) {
        const heard = new Set(machines.threadLists().filter(({ arrived }) => arrived).map(({ environmentId }) => environmentId));
        now = { stamp, machines: listsNow(gone).filter(({ environmentId }) => heard.has(environmentId)) };
      }
      return now.machines;
    },
    pulls: pulls ?? { known: () => new Map() },
    whole: (places) => tools.whole(places),
    threadNow(environmentId, threadId) {
      const now = machines.threadNow(environmentId, threadId);
      return now && { title: now.title, place: now.project && projectPlace(environmentId, now.project) };
    },
  };
}
