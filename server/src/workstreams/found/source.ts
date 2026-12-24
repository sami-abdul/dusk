import { isExcludedThreadTitle, isMetaThreadTitle, isOperatorRootThread, ORIGINAL_WORKSPACES, STARTING_WORKSPACES } from '../../config.js';
import type { ContextService } from '../../contexts/service.js';
import type { Store } from '../../db.js';
import type { EnvironmentAggregator } from '../../t3-host/aggregator.js';
import type { RuntimeConfig } from '../../types.js';
import type { SourceSnapshot } from '../service.js';
import { projectPlace, type WorkFacts } from './facts.js';
import type { OpenAsk } from './standing.js';

/** The machines, and the tools, that sent nothing since the start. Their work is not gone, only nobody knows how it is. */
export interface Away {
  machines: ReadonlySet<string>;
  tools: ReadonlySet<string>;
}

/** All that the finding reads, from what the server holds anyway. Nothing here asks a machine or a tool. */
export interface WorkSource {
  /** What is known of the person's work now. */
  facts: () => WorkFacts;
  /** Another text as soon as the facts are others. */
  stamp: () => string;
  away: () => Away;
  /** Whether every machine and every tool that can say something did so since the start. */
  isRead: () => boolean;
  /** Whether there is a machine or a tool at all. */
  isThere: () => boolean;
  /** The asks that the Inbox shows, the most urgent first. */
  asks: () => readonly OpenAsk[];
  /** The repository or project that a thread is in now, for one that came after the last look. */
  placeOf: (environmentId: string, threadId: string) => string | null;
}

interface Dependencies {
  config: RuntimeConfig;
  store: Pick<Store, 'listTrackerItems'>;
  contexts: Pick<ContextService, 'placeWorkstreams'>;
  tools: { held: () => SourceSnapshot; logins: () => readonly string[] };
  machines: Pick<EnvironmentAggregator, 'threadLists' | 'workLists' | 'workStamp' | 'projectOf' | 'openAsks'>;
}

/** Whether the person wrote the workspaces. Those of a fresh copy say nothing of their work. */
export const hasOwnWorkspaces = ({ workspaces }: Pick<RuntimeConfig, 'workspaces'>) => workspaces !== STARTING_WORKSPACES && workspaces !== ORIGINAL_WORKSPACES;

/** What the settings file calls the person when it does not know their name. */
const ANYBODY = /^(?:me|you|operator)$/i;

export function workSource({ config, store, contexts, tools, machines }: Dependencies): WorkSource {
  const own = () => store.listTrackerItems().filter(({ ownerBucket }) => ownerBucket === 'me');
  const board = () => contexts.placeWorkstreams(tools.held().workstreams);
  return {
    facts() {
      const [items, names] = [own(), config.operatorNames.map((name) => name.trim()).filter((name) => name && !ANYBODY.test(name))];
      // A task that several people share names all of them.
      const assigned = items.flatMap(({ assigneeName }) => (assigneeName && !assigneeName.includes(',') ? assigneeName.trim() : []));
      return {
        workspaces: config.workspaces, ownWorkspaces: hasOwnWorkspaces(config),
        me: {
          names: [...new Set([...names.filter((name) => !name.startsWith('@')), ...assigned])],
          logins: [...new Set([...names.filter((name) => name.startsWith('@')).map((name) => name.slice(1)), ...tools.logins()])],
        },
        machines: machines.workLists(), board: board(), mine: new Set(items.map(({ issueKey }) => issueKey)),
        started: (thread) => isOperatorRootThread(config, thread),
        leftOut: (title) => isMetaThreadTitle(config, title) || isExcludedThreadTitle(config, title),
        now: Date.now(),
      };
    },
    stamp() {
      const { syncedAt, unavailable } = tools.held();
      return JSON.stringify([machines.workStamp(), syncedAt, unavailable, board().map(({ id, contextId }) => [id, contextId]), own().map(({ issueKey }) => issueKey)]);
    },
    away() {
      const { configured, unavailable, workstreams, syncedAt } = tools.held();
      const read = new Set<string>(workstreams.map(({ tracker }) => tracker));
      return {
        machines: new Set(machines.threadLists().filter(({ state, arrived }) => state !== 'off' && !arrived).map(({ environmentId }) => environmentId)),
        tools: new Set(configured.filter((tool) => !read.has(tool) && (syncedAt === null || unavailable.includes(tool)))),
      };
    },
    isRead() {
      const { configured, unavailable, syncedAt } = tools.held();
      return machines.threadLists().every(({ state, arrived }) => arrived || state !== 'sending') && (syncedAt !== null || configured.every((tool) => unavailable.includes(tool)));
    },
    isThere: () => machines.threadLists().some(({ state }) => state !== 'off') || tools.held().configured.length > 0,
    asks: () => machines.openAsks().map(({ environmentId, threadId, card }) => ({ card: card.id, ref: `${environmentId}:${threadId}`, text: card.summary || card.title })),
    placeOf(environmentId, threadId) {
      const project = machines.projectOf(environmentId, threadId);
      return project && projectPlace(environmentId, project);
    },
  };
}
