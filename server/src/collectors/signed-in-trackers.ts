import { BRAND } from '@dusk/shared/brand';
import {
  failedReadWords, missingWords, readProblemWords, ServiceError, type SignedInIssue, type SignedInIssues, type SignIn, type TaskLists, untilStopped, useKeyWords,
} from '../connectors/sign-in/index.js';
import type { RuntimeConfig, TrackerItem } from '../types.js';
import { selectorsUse, trackerItemWorkspace, type TrackerGroup, type TrackerSelectors } from './tracker-ownership.js';
import { getTodayPkt, trackerAccountStamp, type OwnedTrackerItem, type TrackerReadResult } from './trackers.js';

/**
 * Linear and Plane read with a browser sign-in. The items become the same rows as those read with a
 * key: same IDs, same workspace rule, same due rule. So a key in place of a sign-in, or the other
 * way round, shows nothing twice.
 */
export interface SignedInTracker {
  /** For Needs You and Trackers. */
  read(config: RuntimeConfig, signal?: AbortSignal): Promise<TrackerReadResult>;
  /** The same issues, for Workstreams. */
  issues(): Promise<SignedInIssues>;
  /** Every task of a project, however it ended. */
  tasks(): TaskLists;
}

type Tracker = 'linear' | 'plane';
const NAMES = { linear: 'Linear', plane: 'Plane' } as const;

/** What a workspace may pick issues by that a sign-in does not say. */
const UNKNOWN_GROUPS = { linear: ['linearInitiatives', 'initiative'], plane: ['planeModules', 'module'] } as const;

/** Why a sign-in cannot sort this tracker's issues into the workspaces, or null when it can. */
export function unsortable(config: { workspaces: readonly TrackerSelectors[] }, tracker: string): string | null {
  if (tracker !== 'linear' && tracker !== 'plane') return null;
  const [scope, word] = UNKNOWN_GROUPS[tracker];
  return selectorsUse(config.workspaces, tracker, scope)
    ? `Your settings file picks ${NAMES[tracker]} issues by ${word}, which ${BRAND.name} can read only with a key`
    : null;
}

/** The team and project an issue is in, for the workspace rule. */
export function issueGroups(tracker: Tracker, { team, project }: SignedInIssue): TrackerGroup[] {
  if (tracker === 'plane') return project ? [{ scope: 'planeProjects', entity: project }] : [];
  return [
    ...(team ? [{ scope: 'linearTeams', entity: team } as const] : []),
    ...(project ? [{ scope: 'linearProjects', entity: project, ...(team ? { parent: team.name } : {}) } as const] : []),
  ];
}

const itemId = (tracker: Tracker, issue: SignedInIssue) => (tracker === 'linear' ? `linear:${issue.id}` : `plane:${issue.project?.id}:${issue.id}`);
/** The issue's own ID in a stored one. */
const ownId = (tracker: Tracker, stored: string) => stored.split(':').slice(tracker === 'linear' ? 1 : 2).join(':');

function trackerItem(config: RuntimeConfig, tracker: Tracker, issue: SignedInIssue, today: string): OwnedTrackerItem | null {
  const ownerScopes = issueGroups(tracker, issue);
  const workspace = trackerItemWorkspace(config, tracker, ownerScopes);
  if (!workspace) return null;
  const ownerBucket: TrackerItem['ownerBucket'] = issue.mine ? 'me' : issue.assigned ? 'others' : 'unassigned';
  return {
    id: itemId(tracker, issue), source: tracker, workspace, ownerScopes, ownerBucket,
    issueKey: issue.key, title: issue.title, url: issue.url, updatedAt: issue.updatedAt,
    stateName: issue.stateName, stateGroup: issue.stateType,
    priority: issue.priority === 'medium' || issue.priority === 'none' ? 'normal' : issue.priority,
    assigneeName: issue.assigneeName, projectName: issue.project?.name ?? null,
    dueDate: issue.due, isOverdue: issue.due !== null && issue.due < today, isDueToday: issue.due === today,
  };
}

export function signedInTracker(signIn: SignIn, tracker: Tracker, generation: number): SignedInTracker {
  const issues = () => signIn.list(tracker, generation);
  const signedIn: SignedInTracker = {
    issues,
    tasks: () => signIn.tasks(tracker, generation),
    async read(config, signal) {
      const reason = unsortable(config, tracker);
      if (reason) return { items: [], error: reason, repair: useKeyWords(tracker), why: `${reason}. ${useKeyWords(tracker)}` };
      const repair = `${BRAND.name} tries again by itself. If this stays, connect ${NAMES[tracker]} again or with a key in Settings, Connectors.`;
      let found: SignedInIssues;
      try {
        found = await untilStopped(issues(), signal);
      } catch (error) {
        if (!(error instanceof ServiceError)) throw error;
        // In the words of a refused key, so the account waits for a new sign-in as with one.
        return {
          items: [],
          repair,
          error: error.problem === 'signed_out' ? `${NAMES[tracker]} HTTP 401` : `${NAMES[tracker]} ${readProblemWords(tracker, error)}`,
          why: failedReadWords(tracker, error),
          waitMs: error.waitMs,
        };
      }
      const today = getTodayPkt();
      const account = trackerAccountStamp(config, tracker, null, { generation, signedIn });
      return {
        items: found.issues.map((issue) => trackerItem(config, tracker, issue, today)).filter((item): item is OwnedTrackerItem => item !== null),
        error: null,
        // A key names an issue only within one account. And the person's own row, or one read as another
        // person, stays only when the issue is on this person's own list: it may be somebody else's now.
        keeps: (row) => {
          const same = row.account === account;
          const came = [found.odd.get(ownId(tracker, row.id)), same ? found.odd.get(row.issueKey) : undefined];
          return came.some((odd) => odd && (odd.mine || (same && !row.mine)));
        },
        incomplete: found.unnamed > 0,
        cutShort: found.cutShort,
        note: missingWords(found.missing, 'open issue') ?? undefined,
        repair,
        account,
      };
    },
  };
  return signedIn;
}
