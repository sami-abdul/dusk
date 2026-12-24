import { createHash } from 'node:crypto';
import { isExcludedThreadTitle, isMetaThreadTitle, isOperatorRootThread, ORIGINAL_WORKSPACES, STARTING_WORKSPACES } from '../../config.js';
import type { ContextService } from '../../contexts/service.js';
import type { Store } from '../../db.js';
import type { EnvironmentAggregator } from '../../t3-host/aggregator.js';
import type { MachineWork } from '../../t3-host/work-list.js';
import type { RuntimeConfig } from '../../types.js';
import type { AskedSources, SourceSnapshot } from '../service.js';
import { projectPlace, type WorkFacts } from './facts.js';
import type { PullNow } from './pull-now.js';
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
  /** The machines that sent their threads since the start, as they are now. The same list as long as none of them says something else. */
  machines: () => readonly MachineWork[];
  /** What the tools say of a pull request now, by the ID of its build. Null when they know nothing of it. */
  pull: (id: string) => PullNow | null;
  /** Another text as soon as they say something else of any. */
  pullStamp: () => string;
  /** What a thread is called now and the repository or project that it is in, for one that came after the last look. */
  threadNow: (environmentId: string, threadId: string) => { title: string; place: string | null } | null;
}

interface Dependencies {
  config: RuntimeConfig;
  store: Pick<Store, 'listTrackerItems'>;
  contexts: Pick<ContextService, 'placeWorkstreams'>;
  tools: { held: () => SourceSnapshot; asked: () => AskedSources; logins: () => readonly string[] };
  machines: Pick<EnvironmentAggregator, 'threadLists' | 'workLists' | 'workStamp' | 'threadNow' | 'openAsks'>;
}

/** Whether the person wrote the workspaces. Those of a fresh copy say nothing of their work. */
export const hasOwnWorkspaces = ({ workspaces }: Pick<RuntimeConfig, 'workspaces'>) => workspaces !== STARTING_WORKSPACES && workspaces !== ORIGINAL_WORKSPACES;

/** What the settings file calls the person when it does not know their name. */
const ANYBODY = /^(?:me|you|operator)$/i;

export function workSource({ config, store, contexts, tools, machines }: Dependencies): WorkSource {
  const own = () => store.listTrackerItems().filter(({ ownerBucket }) => ownerBucket === 'me');
  const placed = ({ workstreams }: SourceSnapshot) => contexts.placeWorkstreams(workstreams);
  let last: { rows: SourceSnapshot['workstreams']; says: string } | undefined;
  let now: { stamp: string; machines: readonly MachineWork[] } | undefined;
  /** A short text for what the last read of the tools brought. One that brought the same again has the same. */
  const says = ({ workstreams: rows }: SourceSnapshot) => {
    if (last?.rows !== rows) last = { rows, says: createHash('sha1').update(JSON.stringify(rows)).digest('hex') };
    return last.says;
  };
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
    asks: () => machines.openAsks().map(({ environmentId, threadId, card }) => ({ card: card.id, ref: `${environmentId}:${threadId}`, text: card.summary || card.title, since: card.askCreatedAt })),
    machines() {
      const gone = lost();
      const stamp = JSON.stringify([machines.workStamp(), [...gone]]);
      if (now?.stamp !== stamp) {
        const heard = new Set(machines.threadLists().filter(({ arrived }) => arrived).map(({ environmentId }) => environmentId));
        now = { stamp, machines: listsNow(gone).filter(({ environmentId }) => heard.has(environmentId)) };
      }
      return now.machines;
    },
    pull: () => null,
    pullStamp: () => '',
    threadNow(environmentId, threadId) {
      const now = machines.threadNow(environmentId, threadId);
      return now && { title: now.title, place: now.project && projectPlace(environmentId, now.project) };
    },
  };
}
