import { classifyWorkspace } from '../config.js';
import type { RuntimeConfig, Tracker } from '../types.js';

/**
 * Which workspace owns a tracker issue. The Inbox collectors, the stored tracker rows, the daily triage
 * card and the Workstreams view all answer it here, so an issue a hidden context claims by name never
 * shows under another context that reads the same tracker.
 */

/** A team, project, initiative or module an issue belongs to. */
export interface TrackerEntity { id: string; name: string; identifier?: string; key?: string }
export type TrackerScope = 'planeProjects' | 'planeModules' | 'linearTeams' | 'linearProjects' | 'linearInitiatives';
export interface TrackerGroup { scope: TrackerScope; entity: TrackerEntity; parent?: string }

/** The selectors a workspaces.json entry may carry. Entries without them need no migration. */
export interface TrackerSelectors {
  id: string;
  trackerSources?: readonly Tracker[];
  planeProjects?: string[];
  planeModules?: string[];
  linearTeams?: string[];
  linearProjects?: string[];
  linearInitiatives?: string[];
}

/** Each tracker's selectors, the most specific first. */
export const TRACKER_SCOPES: Record<Tracker, readonly TrackerScope[]> = {
  plane: ['planeModules', 'planeProjects'],
  linear: ['linearProjects', 'linearInitiatives', 'linearTeams'],
};

/** The names a workspace lists for one selector. The file is written by hand and read without a schema. */
export function selectorValues(ws: TrackerSelectors, scope: TrackerScope): string[] {
  const list: unknown = ws[scope];
  return Array.isArray(list)
    ? list.filter((value): value is string => typeof value === 'string' && value.trim() !== '')
    : [];
}

export function matchesSelector(entity: TrackerEntity, ids: readonly string[]): boolean {
  return ids.some(id => [entity.id, entity.name, entity.identifier, entity.key]
    .some(value => typeof value === 'string' && value.toLowerCase() === id.trim().toLowerCase()));
}

export function trackerOwners<W extends TrackerSelectors>(workspaces: readonly W[], tracker: Tracker): W[] {
  return workspaces.filter(ws => Array.isArray(ws.trackerSources) && ws.trackerSources.includes(tracker));
}

/** Whether a workspace names the teams, projects, initiatives or modules it takes from this tracker. */
export function isScoped(ws: TrackerSelectors, tracker: Tracker): boolean {
  return TRACKER_SCOPES[tracker].some(scope => selectorValues(ws, scope).length > 0);
}

/** The groups of one issue that a workspace names. */
export function claimedGroups(ws: TrackerSelectors, groups: readonly TrackerGroup[]): TrackerGroup[] {
  return groups.filter(group => matchesSelector(group.entity, selectorValues(ws, group.scope)));
}

/** Whether ownership depends on this kind of group, so a reader has to fetch it. */
export function selectorsUse(workspaces: readonly TrackerSelectors[], tracker: Tracker, scope: TrackerScope): boolean {
  return trackerOwners(workspaces, tracker).some(ws => selectorValues(ws, scope).length > 0);
}

/**
 * Whether a workspace claims this Plane module by name. Membership of such a module has to be read
 * in full: without it, the module's work items would fall to a workspace that does not claim them.
 */
export function planeModuleClaimed(workspaces: readonly TrackerSelectors[], module: TrackerEntity): boolean {
  return trackerOwners(workspaces, 'plane').some(ws => matchesSelector(module, selectorValues(ws, 'planeModules')));
}

/**
 * The workspaces that own one issue. Every workspace that names one of its groups owns it. The first
 * workspace with no selectors for this tracker takes it only when no workspace names it, so a claim by a
 * hidden context is never handed to a visible one. An empty list means no workspace owns it.
 */
export function resolveTrackerOwners<W extends TrackerSelectors>(
  workspaces: readonly W[], tracker: Tracker, groups: readonly TrackerGroup[],
): { owners: W[]; explicit: boolean } {
  const candidates = trackerOwners(workspaces, tracker);
  const explicit = candidates.filter(ws => claimedGroups(ws, groups).length > 0);
  if (explicit.length) return { owners: explicit, explicit: true };
  const fallback = candidates.find(ws => !isScoped(ws, tracker));
  return { owners: fallback ? [fallback] : [], explicit: false };
}

/**
 * The one workspace an Inbox item is filed under, or null when no workspace owns it. Among several
 * claims the most specific group wins, then the order of workspaces.json. A host where no workspace
 * lists this tracker keeps the old rule, since nothing there claims an issue by name.
 */
export function trackerItemWorkspace(
  config: Pick<RuntimeConfig, 'workspaces'>, tracker: Tracker, groups: readonly TrackerGroup[],
): string | null {
  const workspaces: readonly TrackerSelectors[] = config.workspaces;
  if (!trackerOwners(workspaces, tracker).length) return classifyWorkspace(config, tracker, 'tracker');
  const { owners, explicit } = resolveTrackerOwners(workspaces, tracker, groups);
  if (!explicit) return owners[0]?.id ?? null;
  const order = TRACKER_SCOPES[tracker];
  const rank = (ws: TrackerSelectors) => Math.min(...claimedGroups(ws, groups).map(g => order.indexOf(g.scope)));
  return owners.reduce((best, ws) => (rank(ws) < rank(best) ? ws : best)).id;
}

/** Whether any Plane owner could claim an issue in this project, so its issues are worth reading. */
export function planeProjectWanted(workspaces: readonly TrackerSelectors[], project: TrackerEntity): boolean {
  const owners = trackerOwners(workspaces, 'plane');
  if (!owners.length) return true;
  return owners.some(ws => !selectorValues(ws, 'planeProjects').length ||
    selectorValues(ws, 'planeModules').length > 0 ||
    matchesSelector(project, selectorValues(ws, 'planeProjects')));
}

type PlaneRef = string | TrackerEntity;

/** The modules a Plane work item names, in each shape v1 servers send, or undefined when it names none. */
export function planeModuleRefs(row: {
  modules?: PlaneRef[] | null; module_ids?: string[] | null; module?: PlaneRef | PlaneRef[] | null;
}): PlaneRef[] | undefined {
  if (Array.isArray(row.modules)) return row.modules;
  if (Array.isArray(row.module_ids)) return row.module_ids;
  if (Array.isArray(row.module)) return row.module;
  if (row.module) return [row.module];
  if (row.modules === null || row.module_ids === null || row.module === null) return [];
  return undefined;
}

/** The work item a module-issues row points at. Servers send the link row, the item, or its id alone. */
export function planeModuleIssueId(row: {
  id?: unknown; issue?: unknown; issue_id?: unknown;
}): string | null {
  const issue = row.issue && typeof row.issue === 'object' ? (row.issue as { id?: unknown }).id : row.issue;
  for (const value of [issue, row.issue_id, row.id]) {
    if (typeof value === 'string' && value) return value;
  }
  return null;
}

/** What is kept with a stored tracker row so its owner can be worked out again later. */
export function storedGroups(groups: readonly TrackerGroup[]): string {
  return JSON.stringify(groups.map(({ scope, entity }) => ({
    scope, entity: { id: entity.id, name: entity.name, identifier: entity.identifier, key: entity.key },
  })));
}

export function parseStoredGroups(raw: unknown): TrackerGroup[] | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const scopes = new Set<string>([...TRACKER_SCOPES.plane, ...TRACKER_SCOPES.linear]);
    const groups: TrackerGroup[] = [];
    for (const item of parsed) {
      const entity = item?.entity;
      if (!scopes.has(item?.scope) || typeof entity?.id !== 'string' || typeof entity?.name !== 'string') return null;
      groups.push({ scope: item.scope, entity });
    }
    return groups;
  } catch {
    return null;
  }
}
