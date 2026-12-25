import type { DismissedWorkstream, FoundWorkstream, WorkGroup } from '../../types.js';
import type { Pull, Work } from './facts.js';
import type { Filing } from './filing.js';
import type { KeptWorkstream } from './kept.js';
import type { Listed } from './look.js';
import { mentions } from './mentions.js';
import { nameKey } from './names.js';
import type { Share } from './shares.js';
import { placeIdOf } from './shown.js';
import type { StoredGroup } from './store.js';

/** Minimal read-only snapshot needed to check hidden-group visibility boundaries. */
export interface VisibilityState {
  groups: readonly Pick<WorkGroup, 'id' | 'name' | 'hidden' | 'context'>[];
  workstreams: readonly FoundWorkstream[];
  dismissed: readonly DismissedWorkstream[];
  kept: readonly KeptWorkstream[];
  rows: readonly Listed[];
  work: Work | null;
  heads: ReadonlyMap<string, string>;
  homes: ReadonlyMap<string, string>;
  sortedHomes: ReadonlyMap<string, string>;
  loose: ReadonlyMap<string, Share>;
  filing: Filing;
  storedGroups: readonly StoredGroup[];
  hiddenGroups: ReadonlySet<string>;
  configured: readonly { id: string; label: string }[];
}

export function isWorkstreamHidden(state: VisibilityState, workstreamId: string): boolean {
  const { hiddenGroups } = state;
  if (!hiddenGroups.size) return false;
  const row = state.rows.find(({ one }) => one.id === workstreamId);
  if (row && hiddenGroups.has(row.one.group)) return true;
  const listed = state.workstreams.find(({ id }) => id === workstreamId);
  if (listed && hiddenGroups.has(listed.groupId)) return true;
  const dismissed = state.dismissed.find(({ id }) => id === workstreamId);
  if (dismissed && hiddenGroups.has(dismissed.groupId)) return true;
  const byId = new Map(state.kept.map((one) => [one.id, one]));
  const seen = new Set<string>();
  for (let cur = byId.get(workstreamId); cur && !seen.has(cur.id); cur = cur.given?.dismissed?.of ? byId.get(cur.given.dismissed.of) : undefined) {
    seen.add(cur.id);
    if (hiddenGroups.has(cur.given?.group ?? cur.shown?.groupId ?? cur.group)) return true;
    if (cur.given?.dismissed?.group && hiddenGroups.has(cur.given.dismissed.group)) return true;
  }
  return false;
}

export function isPlaceHidden(state: VisibilityState, placeId: string): boolean {
  const { hiddenGroups } = state;
  if (!hiddenGroups.size) return false;
  if (hiddenGroups.has(state.homes.get(placeId) ?? '')) return true;
  if (state.rows.some(({ one }) => hiddenGroups.has(one.group) && one.places.some((p) => p.id === placeId || placeIdOf(p, one) === placeId))) return true;
  if (state.kept.some((one) => !one.given?.dismissed && hiddenGroups.has(one.given?.group ?? one.shown?.groupId ?? one.group)
    && [...one.places, ...(one.given?.brought ?? []), ...(one.given?.own?.places ?? [])].some((p) => p.id === placeId))) return true;
  const place = state.work?.places.get(placeId);
  if (place?.picked && hiddenGroups.has(place.picked)) return true;
  if (place?.kind === 'repository') {
    const key = place.id.startsWith('repo:') ? place.id.slice('repo:'.length) : place.name;
    const filed = state.filing.groupOfPlace({ kind: 'repository', key });
    if (filed && hiddenGroups.has(filed)) return true;
  }
  return false;
}

export function isThreadHidden(state: VisibilityState, ref: string): boolean {
  const { hiddenGroups } = state;
  if (!hiddenGroups.size) return false;
  if (hiddenGroups.has(state.heads.get(ref) ?? '')) return true;
  const colon = ref.indexOf(':');
  if (colon > 0) {
    const filed = state.filing.groupOf(ref.slice(0, colon), ref.slice(colon + 1));
    if (filed && hiddenGroups.has(filed.groupId)) return true;
  }
  if (state.rows.some(({ one, share }) => hiddenGroups.has(one.group)
    && (one.threads.includes(ref) || Boolean(share?.threads.some((t) => t.ref === ref))))) return true;
  if (state.kept.some((one) => !one.given?.dismissed && hiddenGroups.has(one.given?.group ?? one.shown?.groupId ?? one.group)
    && (one.threads.includes(ref) || Boolean(one.given?.own?.threads.includes(ref)) || Boolean(one.given?.broughtThreads?.some((b) => b.ref === ref))))) return true;
  return false;
}

export function isTaskHidden(state: VisibilityState, taskId: string): boolean {
  const { hiddenGroups } = state;
  if (!hiddenGroups.size) return false;
  if (state.rows.some(({ one, share }) => hiddenGroups.has(one.group) && Boolean(share?.tasks.some((t) => t.id === taskId)))) return true;
  if ([...state.loose].some(([gId, s]) => hiddenGroups.has(gId) && s.tasks.some((t) => t.id === taskId))) return true;
  const task = state.work?.tasks.get(taskId);
  if (!task) return false;
  const filed = state.filing.groupOfPlace({ kind: 'task', tracker: task.tracker, key: task.issue.issueKey });
  if (filed && hiddenGroups.has(filed)) return true;
  const visibleHolder = state.rows.some(({ one, share }) => !hiddenGroups.has(one.group) && Boolean(share?.tasks.some((t) => t.id === taskId)));
  if (!visibleHolder && isPlaceHidden(state, task.place)) return true;
  return false;
}

export function isPullHidden(state: VisibilityState, pull: Pull): boolean {
  const { hiddenGroups } = state;
  if (!hiddenGroups.size) return false;
  if (state.rows.some(({ one, share }) => hiddenGroups.has(one.group) && Boolean(share?.pulls.some((other) => other.id === pull.id)))) return true;
  if ([...state.loose].some(([gId, s]) => hiddenGroups.has(gId) && s.pulls.some((other) => other.id === pull.id))) return true;
  if ([...pull.threads].some((ref) => isThreadHidden(state, ref))) return true;
  if ([...pull.tasks].some((taskId) => isTaskHidden(state, taskId))) return true;
  if (hiddenGroups.has(state.homes.get(pull.place) ?? '')) return true;
  if (!pull.threads.size && !pull.tasks.size && isPlaceHidden(state, pull.place)) return true;
  return false;
}

/** Whether saving or restoring `text` as context in `targetGroupId` would claim a place or task from a hidden group. */
export function claimsHiddenWork(state: VisibilityState, targetGroupId: string, text: string | null): boolean {
  if (!text || !state.hiddenGroups.size) return false;
  if (!state.work) return true;
  const calls = new Set([
    ...state.groups.map(({ name }) => name),
    ...state.storedGroups.flatMap(({ givenName, foundName }) => [givenName ?? '', foundName ?? '']),
    ...state.configured.map(({ label }) => label),
  ].filter(Boolean).map(nameKey));
  const read = mentions(state.work, (name) => calls.has(nameKey(name)));
  const isNear = (placeId: string) => state.homes.get(placeId) === targetGroupId || state.sortedHomes.get(placeId) === targetGroupId;
  const found = read(text, isNear);
  return found.places.some((id) => isPlaceHidden(state, id))
    || found.tasks.some((task) => isTaskHidden(state, task.id) || isPlaceHidden(state, task.place));
}
