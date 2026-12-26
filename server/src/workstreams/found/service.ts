import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { msUntilNextMidnight } from '@dusk/shared/when-needed';
import type { Store } from '../../db.js';
import { listContexts } from '../../contexts/service.js';
import type { MachineThreadList } from '../../t3-host/aggregator.js';
import type {
  DismissedWorkstream, FoundWorkstream, FoundWorkstreamDetail, RuntimeConfig, TrackerReading, WorkGroup, WorkGroupChange, WorkGroupDetail,
  WorkBuildChange, WorkBuildsAnswer, WorkPlaceMove, WorkstreamChange, WorkstreamDismiss, WorkstreamsAnswer, WorkstreamsChanged, WorkstreamsFinding, WorkstreamsFoundEvent,
} from '../../types.js';
import { personTimeZone, personToday } from '../../person-time.js';
import type { Finished } from '../finished/finished.js';
import type { SourceSnapshot } from '../service.js';
import { projectsOf } from './progress.js';
import { BuildMatches } from './build-matches.js';
import { Builds, type Scene } from './builds.js';
import { unasked } from './seen.js';
import { brought, broughtThread, dismissed, restored, say, sayOf } from './changes.js';
import { Filer, type Filing } from './filing.js';
import { Finder, type Stand } from './finder.js';
import { claimsHiddenWork } from './hidden.js';
import { joinPlaces, newId, placeKey, type Given, type KeptWorkstream } from './kept.js';
import { endsOf, type Laid } from './lay.js';
import { moveKey } from './modules.js';
import type { FoundList } from './look.js';
import { plainKey } from './names.js';
import { inOrder, needsIn, type ThreadNeed } from './needs.js';
import { People } from './people.js';
import type { Sorter } from './planning.js';
import { placing } from './said.js';
import { holdTasks, picks, type PlaceShare } from './shares.js';
import { atOnce } from './slices.js';
import { detailOf, looseOf, placeIdOf, refsOf, showRows, type Asked } from './shown.js';
import { hasOwnWorkspaces, type WorkSource } from './source.js';
import { nextOf, type Now } from './standing.js';
import { FoundStore, type StoredGroup } from './store.js';

export interface FoundDependencies {
  store: Store;
  config: Pick<RuntimeConfig, 'workspaces'>;
  /** Every connected machine with how far its thread list is. */
  machines: () => readonly MachineThreadList[];
  /** The board's own read of GitHub, Linear and Plane, so that nothing is asked twice. */
  tools: {
    /** What the last read brought, without asking again. */
    held: () => SourceSnapshot;
    /** Reads them again unless the last read still counts. */
    read: () => Promise<unknown>;
  };
  /** What the machines, the tools and the Inbox know of the person's work. */
  source: WorkSource;
  /** What agents have finished for the person. */
  finished?: Finished;
  /** Waits as long as this at most for machines that are about to send their threads. */
  settled?: (ms: number) => Promise<void>;
  /** The plan that the person picked to sort their work. */
  sorter?: Sorter;
  /** Tells every open window that the list changed. */
  announce?: (event: WorkstreamsFoundEvent) => void;
  listening?: () => boolean;
  workChanged?: () => void;
  /** `done` is another number from now on. */
  counted?: () => void;
  /** A group was hidden or shown, which changes what every other screen shows. */
  visibilityChanged?: () => void;
  /** `filing()` answers otherwise from now on. Called once for each new version of it. */
  refiled?: () => void;
  warn?: (err: unknown) => void;
}

/** Something the person asked about that another window, or a later look, took out of the list. */
export class NotListedError extends Error {
  readonly statusCode = 404;
}
const goneWorkstream = () => new NotListedError('This workstream is no longer in the list. Reload to see where it went.');
const gonePlace = () => new NotListedError('This repository or project is no longer in the list. Reload to see where it went.');
const goneThread = () => new NotListedError('This thread is no longer in the list. Reload to see where it went.');
const goneTask = () => new NotListedError('This task is no longer in the list. Reload to see where it went.');
const goneGroup = () => new NotListedError('This group is no longer in the list. Reload to see the groups there are.');
const nothingToUndo = () => new NotListedError('This can no longer be taken back.');

/** Something that can move into a workstream or make a new one. */
export type WorkMoveItem =
  | { kind: 'place'; id: string }
  | { kind: 'thread'; ref: string }
  | { kind: 'task'; id: string };

/** What a workstream held of one moved place, task or thread before it moved elsewhere. */
export interface ItemSlice {
  workstreamId: string;
  brought?: (PlaceShare & { from?: string[] })[];
  ownPlaces?: PlaceShare[];
  broughtThreads?: { ref: string; from?: string[] }[];
  ownThread?: true;
  /** Captured from a workstream merged as a duplicate, whose active merge target still holds the item. */
  merged?: true;
}

/** One moved place, task or thread, to put back without touching anything else. */
export type MovedItemRevert =
  | { kind: 'place'; targetId: string; placeKey: string; taskId?: string; slices: ItemSlice[] }
  | { kind: 'thread'; targetId: string; ref: string; slices: ItemSlice[] };

/** One change of a workstream or group as JSON, to take back after a restart in reverse order. */
export type WorkstreamRevertBody =
  | { kind: 'workstream_name'; id: string; before: string | null; after: string | null }
  | { kind: 'workstream_context'; id: string; before: string | null; after: string | null }
  | { kind: 'workstream_pinned'; id: string; before: boolean; after: boolean }
  | { kind: 'workstream_group'; id: string; before: string | null; after: string }
  | { kind: 'dismiss'; id: string; before: Given | null; at: string }
  | { kind: 'restore'; id: string; before: Given; after: Given | null }
  | { kind: 'move_items'; moves: MovedItemRevert[] }
  | { kind: 'new_workstream'; id: string; moves: MovedItemRevert[]; after: { name: string; group: string; context: string | null; pinned: boolean }; refBaseline?: number }
  | { kind: 'new_group'; id: string; before: { givenName: string | null; context: string | null } | null; after: { givenName: string | null; context: string | null; hidden: boolean }; refBaseline?: number }
  | { kind: 'group_name'; id: string; before: string | null; after: string }
  | { kind: 'group_context'; id: string; before: string | null; after: string | null }
  | { kind: 'group_hidden'; id: string; before: boolean; after: boolean };

/** Per-key version ranges touched by one maintenance change, so unrelated rows can undo independently. */
export type VersionStamp = Record<string, { before: number; after: number }>;

export type WorkstreamRevert = WorkstreamRevertBody & { stamp: VersionStamp; refs?: string[] };

type TrackedSnapshot = {
  kept: readonly KeptWorkstream[];
  groups: readonly StoredGroup[];
  hidden: ReadonlySet<string>;
};

function itemSlicesOf(given: KeptWorkstream['given'] | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!given) return out;
  for (const place of given.brought ?? []) {
    const key = placeKey(place);
    if (place.part?.by === 'chosen' && place.tasks?.length) {
      for (const taskId of place.tasks) out.set(`task:${taskId}`, JSON.stringify({ key, from: place.from ?? [] }));
    } else {
      out.set(`place:${key}`, JSON.stringify({ from: place.from ?? [] }));
    }
  }
  for (const thread of given.broughtThreads ?? []) {
    out.set(`thread:${thread.ref}`, JSON.stringify({ from: thread.from ?? [] }));
  }
  for (const place of given.own?.places ?? []) {
    const key = placeKey(place);
    if (place.part?.by === 'chosen' && place.tasks?.length) {
      for (const taskId of place.tasks) if (!out.has(`task:${taskId}`)) out.set(`task:${taskId}`, `own:${key}`);
    } else if (!out.has(`place:${key}`)) {
      out.set(`place:${key}`, `own:${key}`);
    }
  }
  for (const ref of given.own?.threads ?? []) {
    if (!out.has(`thread:${ref}`)) out.set(`thread:${ref}`, 'own');
  }
  return out;
}

function touchedKeys(before: TrackedSnapshot, after: TrackedSnapshot): { keys: string[]; refs: string[] } {
  const keys = new Set<string>();
  const refs = new Set<string>();
  const beforeWs = new Map(before.kept.map((one) => [one.id, one]));
  const afterWs = new Map(after.kept.map((one) => [one.id, one]));
  for (const id of new Set([...beforeWs.keys(), ...afterWs.keys()])) {
    const b = beforeWs.get(id);
    const a = afterWs.get(id);
    const bg = b?.given;
    const ag = a?.given;
    const bItems = itemSlicesOf(bg);
    const aItems = itemSlicesOf(ag);
    if (!b || !a) {
      keys.add(`ws:${id}:struct`);
      keys.add(`ws:${id}:name`);
      keys.add(`ws:${id}:context`);
      keys.add(`ws:${id}:pinned`);
      keys.add(`ws:${id}:group`);
      const bGroup = bg?.group ?? b?.shown?.groupId ?? b?.group;
      const aGroup = ag?.group ?? a?.shown?.groupId ?? a?.group;
      if (bGroup) refs.add(`group:${bGroup}:refs`);
      if (aGroup) refs.add(`group:${aGroup}:refs`);
      for (const k of [...bItems.keys(), ...aItems.keys()]) keys.add(k);
      if (bg?.dismissed?.of) keys.add(`ws:${bg.dismissed.of}:struct`);
      if (ag?.dismissed?.of) keys.add(`ws:${ag.dismissed.of}:struct`);
      continue;
    }
    if ((bg?.name ?? null) !== (ag?.name ?? null)) keys.add(`ws:${id}:name`);
    if ((bg?.context ?? null) !== (ag?.context ?? null)) keys.add(`ws:${id}:context`);
    if (Boolean(bg?.pinned) !== Boolean(ag?.pinned)) keys.add(`ws:${id}:pinned`);
    if ((bg?.group ?? null) !== (ag?.group ?? null)) {
      keys.add(`ws:${id}:group`);
      const bGroup = bg?.group ?? b.shown?.groupId ?? b.group;
      const aGroup = ag?.group ?? a.shown?.groupId ?? a.group;
      if (bGroup) refs.add(`group:${bGroup}:refs`);
      if (aGroup) refs.add(`group:${aGroup}:refs`);
    }
    if (!isDeepStrictEqual(bg?.dismissed ?? null, ag?.dismissed ?? null)) {
      keys.add(`ws:${id}:struct`);
      if (bg?.dismissed?.of) keys.add(`ws:${bg.dismissed.of}:struct`);
      if (ag?.dismissed?.of) keys.add(`ws:${ag.dismissed.of}:struct`);
      for (const k of [...bItems.keys(), ...aItems.keys()]) keys.add(k);
    }
    for (const k of new Set([...bItems.keys(), ...aItems.keys()])) {
      if (bItems.get(k) !== aItems.get(k)) {
        keys.add(k);
        refs.add(`ws:${id}:refs`);
      }
    }
  }
  const beforeGroups = new Map(before.groups.map((one) => [one.id, one]));
  const afterGroups = new Map(after.groups.map((one) => [one.id, one]));
  for (const id of new Set([...beforeGroups.keys(), ...afterGroups.keys(), ...before.hidden, ...after.hidden])) {
    const b = beforeGroups.get(id);
    const a = afterGroups.get(id);
    if (!b || !a) {
      keys.add(`group:${id}:struct`);
      keys.add(`group:${id}:name`);
      keys.add(`group:${id}:context`);
      keys.add(`group:${id}:hidden`);
    } else {
      if ((b.givenName ?? null) !== (a.givenName ?? null)) keys.add(`group:${id}:name`);
      if ((b.context ?? null) !== (a.context ?? null)) keys.add(`group:${id}:context`);
    }
    if (before.hidden.has(id) !== after.hidden.has(id)) keys.add(`group:${id}:hidden`);
  }
  return { keys: [...keys], refs: [...refs] };
}

function stripPlace(all: readonly (PlaceShare & { from?: string[] })[] | undefined, key: string, taskId?: string): (PlaceShare & { from?: string[] })[] | undefined {
  if (!all?.length) return undefined;
  const rest = all.flatMap((one) => {
    if (placeKey(one) !== key) return [one];
    if (!taskId) return [];
    const left = one.tasks?.filter((id) => id !== taskId) ?? [];
    return left.length ? [{ ...one, tasks: left }] : [];
  });
  return rest.length ? rest : undefined;
}

function mergeBrought(all: readonly (PlaceShare & { from?: string[] })[] | undefined, add: readonly (PlaceShare & { from?: string[] })[] | undefined): (PlaceShare & { from?: string[] })[] | undefined {
  if (!add?.length) return all ? [...all] : undefined;
  const next = [...(all ?? [])];
  for (const item of add) {
    const key = placeKey(item);
    const at = next.findIndex((one) => placeKey(one) === key);
    if (at < 0) next.push(item);
    else if (item.part?.by === 'chosen') {
      const had = next[at];
      next[at] = { ...had, tasks: [...new Set([...(had.tasks ?? []), ...(item.tasks ?? [])])], from: [...new Set([...(had.from ?? []), ...(item.from ?? [])])] };
    } else next[at] = item;
  }
  return next.length ? next : undefined;
}

function hasBroughtPlace(one: KeptWorkstream, key: string, taskId?: string): boolean {
  return (one.given?.brought ?? []).some((place) => placeKey(place) === key && (!taskId || place.tasks?.includes(taskId)));
}

/** Snapshots what each kept workstream held of this place or task before it moved. */
export function snapshotPlace(kept: readonly KeptWorkstream[], key: string, taskId?: string): ItemSlice[] {
  const endOf = endsOf(kept);
  const pick = <T extends PlaceShare>(all: readonly T[] | undefined): T[] => (all ?? []).flatMap((one) => {
    if (placeKey(one) !== key) return [];
    if (!taskId) return [one];
    return one.tasks?.includes(taskId) ? [{ ...one, tasks: [taskId] }] : [];
  });
  return kept.flatMap((one): ItemSlice[] => {
    const broughtPlaces = pick(one.given?.brought);
    const ownPlaces = pick(one.given?.own?.places);
    const merged = one.given?.dismissed?.why === 'duplicate' && !endOf(one).given?.dismissed ? true as const : undefined;
    return broughtPlaces.length || ownPlaces.length
      ? [{ workstreamId: one.id, ...(broughtPlaces.length && { brought: broughtPlaces }), ...(ownPlaces.length && { ownPlaces }), ...(merged && { merged }) }]
      : [];
  });
}

/** Snapshots what each kept workstream held of this thread before it moved. */
export function snapshotThread(kept: readonly KeptWorkstream[], ref: string): ItemSlice[] {
  const endOf = endsOf(kept);
  return kept.flatMap((one): ItemSlice[] => {
    const broughtThreads = (one.given?.broughtThreads ?? []).filter((item) => item.ref === ref);
    const ownThread = one.given?.own?.threads.includes(ref) || false;
    const merged = one.given?.dismissed?.why === 'duplicate' && !endOf(one).given?.dismissed ? true as const : undefined;
    return broughtThreads.length || ownThread
      ? [{ workstreamId: one.id, ...(broughtThreads.length && { broughtThreads }), ...(ownThread && { ownThread: true as const }), ...(merged && { merged }) }]
      : [];
  });
}

function leadsBack(kept: readonly KeptWorkstream[], sourceId: string, targetId: string): boolean {
  const byId = new Map(kept.map((one) => [one.id, one]));
  let at: KeptWorkstream | undefined = byId.get(targetId);
  for (const seen = new Set<string>([sourceId]); at; ) {
    if (seen.has(at.id)) return true;
    seen.add(at.id);
    const nextId = at.given?.dismissed?.of;
    if (!nextId) return false;
    at = byId.get(nextId);
  }
  return false;
}

const groupOfKept = (one: KeptWorkstream) => one.given?.group ?? one.shown?.groupId ?? one.group;

/** Whether `move.slices` restores a Tier-1 `brought` / `broughtThreads` claim (so stale earlier `from` history is skipped). */
const hasBroughtSlice = (move: MovedItemRevert): boolean => move.slices.some((slice) => Boolean(
  slice.brought?.length || slice.broughtThreads?.length,
));

/** Whether `move.slices` restores an exclusive Tier-1 or thread claim that cannot be beaten by workstream `context` on cold start. */
const hasExclusiveSlice = (move: MovedItemRevert): boolean => move.slices.some((slice) => Boolean(
  slice.brought?.length || slice.broughtThreads?.length || slice.ownThread,
));

interface AppliedMove {
  move: MovedItemRevert;
  movedPlace: (PlaceShare & { from?: string[] }) | undefined;
  fromIds: string[];
}

function applyOneMoveRevert(
  kept: readonly KeptWorkstream[],
  move: MovedItemRevert,
  hidden: ReadonlySet<string>,
): { kept: readonly KeptWorkstream[]; applied: AppliedMove } | string {
  const target = kept.find(({ id }) => id === move.targetId);
  if (!target) return 'It was moved elsewhere since.';
  if (target.given?.dismissed) return 'The workstream it moved to was dismissed since.';
  if (hidden.has(groupOfKept(target))) return 'The workstream it moved to is in a hidden group.';
  if (move.kind === 'place') {
    if (!hasBroughtPlace(target, move.placeKey, move.taskId)) return 'It was moved elsewhere since.';
  } else if (!(target.given?.broughtThreads ?? []).some((item) => item.ref === move.ref)) {
    return 'It was moved elsewhere since.';
  }
  const endOf = endsOf(kept);
  for (const slice of move.slices) {
    const source = kept.find(({ id }) => id === slice.workstreamId);
    if (!source) return 'The workstream it came from is no longer in the list.';
    if (source.given?.dismissed) {
      const stillMerged = slice.merged && source.given.dismissed.why === 'duplicate' && !endOf(source).given?.dismissed;
      if (!stillMerged) return 'The workstream it came from is no longer in the list.';
    }
    const destination = source.given?.dismissed ? endOf(source) : source;
    if (hidden.has(groupOfKept(destination))) return 'The workstream it came from is in a hidden group.';
  }
  const movedPlace = move.kind === 'place'
    ? (target.given?.brought ?? []).find((place) => placeKey(place) === move.placeKey && (!move.taskId || place.tasks?.includes(move.taskId)))
    : undefined;
  const fromIds = move.kind === 'place'
    ? (target.given?.brought ?? [])
      .filter((place) => placeKey(place) === move.placeKey && (!move.taskId || place.tasks?.includes(move.taskId)))
      .flatMap((place) => place.from ?? [])
    : (target.given?.broughtThreads ?? []).filter((item) => item.ref === move.ref).flatMap((item) => item.from ?? []);
  const byWorkstream = new Map(move.slices.map((slice) => [slice.workstreamId, slice]));
  const nextKept = kept.map((one) => {
    let next = one;
    if (one.id === move.targetId) {
      if (move.kind === 'place') {
        const leftOwn = next.given?.own ? { ...next.given.own, places: stripPlace(next.given.own.places, move.placeKey, move.taskId) ?? [] } : undefined;
        next = say(next, {
          brought: stripPlace(next.given?.brought, move.placeKey, move.taskId) ?? null,
          ...(leftOwn && { own: leftOwn.threads.length || leftOwn.places.length ? leftOwn : null }),
        });
      } else {
        const rest = (next.given?.broughtThreads ?? []).filter((item) => item.ref !== move.ref);
        const leftOwn = next.given?.own ? { ...next.given.own, threads: next.given.own.threads.filter((key) => key !== move.ref) } : undefined;
        next = say(next, {
          broughtThreads: rest.length ? rest : null,
          ...(leftOwn && { own: leftOwn.threads.length || leftOwn.places.length ? leftOwn : null }),
        });
      }
    }
    const slice = byWorkstream.get(one.id);
    if (!slice) return next;
    const moreBrought = mergeBrought(next.given?.brought, slice.brought);
    const moreThreads = slice.broughtThreads?.length
      ? [...(next.given?.broughtThreads ?? []).filter((item) => !slice.broughtThreads!.some((add) => add.ref === item.ref)), ...slice.broughtThreads]
      : next.given?.broughtThreads;
    const own = slice.ownPlaces?.length || slice.ownThread
      ? {
        threads: slice.ownThread ? [...new Set([...(next.given?.own?.threads ?? []), ...(move.kind === 'thread' ? [move.ref] : [])])] : [...(next.given?.own?.threads ?? [])],
        places: slice.ownPlaces?.length ? joinPlaces([...(next.given?.own?.places ?? []), ...slice.ownPlaces]) : [...(next.given?.own?.places ?? [])],
      }
      : next.given?.own;
    return say(next, {
      ...(moreBrought !== next.given?.brought && { brought: moreBrought ?? null }),
      ...(moreThreads !== next.given?.broughtThreads && { broughtThreads: moreThreads?.length ? moreThreads : null }),
      ...(own !== next.given?.own && { own }),
    });
  });
  return { kept: nextKept, applied: { move, movedPlace, fromIds } };
}

/** Verifies once on the true post-undo `finalKept` that no reverted move lands in a hidden group. */
function checkPostUndoHidden(
  finalKept: readonly KeptWorkstream[],
  preKept: readonly KeptWorkstream[],
  moves: readonly AppliedMove[],
  hidden: ReadonlySet<string>,
  sight: Stand['sight'],
  list: Stand['list'],
  groups: readonly StoredGroup[],
): string | null {
  if (!hidden.size || !moves.length) return null;
  const endOf = endsOf(preKept);
  for (const { move, fromIds } of moves) {
    if (hasBroughtSlice(move)) continue;
    for (const fromId of fromIds) {
      const source = preKept.find(({ id }) => id === fromId);
      if (!source) continue;
      const destination = source.given?.dismissed?.why === 'duplicate' ? endOf(source) : source;
      if (hidden.has(groupOfKept(destination)) || Boolean(destination.given?.dismissed?.group && hidden.has(destination.given.dismissed.group))) {
        return 'The workstream it came from is in a hidden group.';
      }
    }
  }
  if (!sight) {
    const hasHiddenContext = groups.some((group) => hidden.has(group.id) && Boolean(group.context));
    const needsSight = moves.some(({ move, movedPlace }) => !hasExclusiveSlice(move)
      || (hasHiddenContext && move.kind === 'place' && !move.taskId && !movedPlace?.part
        && move.slices.some((slice) => slice.brought?.some((place) => !place.part))));
    return needsSight ? 'Still loading your work list. Try again in a moment.' : null;
  }
  const after = placing(sight, { kept: finalKept, groups });
  const allLaid = [...after.overlay.listed, ...after.overlay.hidden];
  let taskHolders: Map<string, { laid: Laid }[]> | null = null;
  const holdersOfTasks = () => {
    if (!taskHolders) {
      const holders = allLaid.flatMap((laid) => laid.parts.map((part) => ({ ...part, laid })));
      taskHolders = atOnce(holdTasks(sight.work, holders));
    }
    return taskHolders;
  };
  for (const { move, movedPlace } of moves) {
    const exclusive = hasExclusiveSlice(move);
    if (move.kind === 'thread') {
      const landedHead = after.heads.get(move.ref);
      if (landedHead && hidden.has(landedHead)) return 'The group it came from is hidden.';
      const landedRows = allLaid.filter((laid) => after.things.get(laid)!.threads.includes(move.ref));
      if (landedRows.some((laid) => hidden.has(after.groups.get(laid)!))) return 'The workstream it came from is in a hidden group.';
      const landedApart = after.overlay.apart.filter(({ parts }) => parts.some((part) => part.threads.includes(move.ref)));
      if (landedApart.some(({ one, parts }) => (one && (hidden.has(groupOfKept(one)) || Boolean(one.given?.dismissed?.group && hidden.has(one.given.dismissed.group))))
        || parts.some((part) => part.threads.includes(move.ref) && part.group !== null && hidden.has(after.ids.of.get(part.group) ?? '')))) {
        return 'The workstream it came from is in a hidden group.';
      }
      if (!landedHead && !landedRows.length && !landedApart.length && (!exclusive || sight.work.threads.has(move.ref))) {
        const threadPlace = sight.work.threads.get(move.ref)?.place;
        const fallback = (threadPlace ? after.homes.get(threadPlace) : undefined) ?? list?.rest;
        if (fallback && hidden.has(fallback)) return 'The group it came from is hidden.';
      }
    } else if (move.taskId) {
      const task = sight.work.tasks.get(move.taskId);
      const barePlace = task?.place ?? movedPlace?.id ?? move.placeKey;
      const landedRows = task
        ? [...new Set((holdersOfTasks().get(task.id) ?? []).map(({ laid }) => laid))]
        : allLaid.filter((laid) => after.things.get(laid)!.places.some((place) => place.id === barePlace && !place.part));
      if (landedRows.some((laid) => hidden.has(after.groups.get(laid)!))) return 'The workstream it came from is in a hidden group.';
      if (!landedRows.length && (!exclusive || Boolean(task))) {
        const home = after.homes.get(barePlace) ?? list?.rest;
        if (home && hidden.has(home)) return 'The group it came from is hidden.';
      }
    } else {
      const barePlace = movedPlace?.id ?? move.placeKey;
      const exactRows = allLaid.filter((laid) =>
        after.things.get(laid)!.places.some((place) => placeKey(place) === move.placeKey));
      if (exactRows.length) {
        if (exactRows.some((laid) => hidden.has(after.groups.get(laid)!))) return 'The workstream it came from is in a hidden group.';
      } else {
        const wholeRows = movedPlace?.part
          ? allLaid.filter((laid) => after.things.get(laid)!.places.some((place) => place.id === barePlace && !place.part))
          : [];
        if (wholeRows.some((laid) => hidden.has(after.groups.get(laid)!))) return 'The workstream it came from is in a hidden group.';
        if (movedPlace?.part) {
          for (const task of sight.work.tasks.values()) {
            if (task.place !== barePlace || !picks(movedPlace, task)) continue;
            const taskRows = [...new Set((holdersOfTasks().get(task.id) ?? []).map(({ laid }) => laid))];
            if (taskRows.some((laid) => hidden.has(after.groups.get(laid)!))) return 'The workstream it came from is in a hidden group.';
          }
        }
        if (!wholeRows.length && (!exclusive || sight.work.places.has(barePlace))) {
          const home = after.homes.get(barePlace) ?? list?.rest;
          if (home && hidden.has(home)) return 'The group it came from is hidden.';
        }
      }
    }
  }
  return null;
}

/** What the person asked for cannot be done as things are. Nothing of it is kept. */
export class RefusedError extends Error {
  constructor(message: string, readonly statusCode: 400 | 409 = 409) {
    super(message);
  }
}
/** Refuses a text when another one is stored than the person saw. The same one again is fine, as when its first answer got lost. */
function checkContext(stored: string | null, { context, contextWas }: Pick<WorkGroupChange, 'context' | 'contextWas'>): void {
  if (context === undefined || contextWas === undefined || [contextWas, context].includes(stored)) return;
  throw new RefusedError('Another window changed this text while you wrote. Yours was not saved.');
}

/** Two names that a person reads as one. */
const isSame = (one: string, other: string) => plainKey(one) === plainKey(other);
const nobody = new People([]);
const HOUR = 3_600_000;

/** How many workstreams stand as done, as the tab says it. What is in a hidden group waits for nobody. */
function doneIn({ groups, workstreams }: WorkstreamsAnswer): number {
  const hidden = new Set(groups.filter((group) => group.hidden).map(({ id }) => id));
  return workstreams.filter(({ standing, groupId }) => standing === 'done' && !hidden.has(groupId)).length;
}

/** What a press of the person's makes of what is kept. */
interface Change {
  kept?: readonly KeptWorkstream[];
  /** The ID of the workstream that it made, or else of the group. */
  made?: string;
  madeGroup?: string;
  /** They wrote what belongs where. */
  wrote?: boolean;
  /** The finished work that looks good to them. */
  seen?: string;
  movedBuild?: { id: string; was?: WorkBuildChange };
}

/** The last change of the person's, with how all stood before it. */
interface Last {
  /** The call that made it, and what the person had said of all things after that. */
  call: string;
  said: string;
  answer: Pick<WorkstreamsChanged, 'made' | 'undo'>;
  stand: Stand;
  groups: readonly StoredGroup[];
  /** The groups that it hid or showed, and whether each was hidden before. Settings can hide others since. */
  hidden: ReadonlyMap<string, boolean>;
  /** The workstream that it made, or the finished work that looked good. */
  made?: string;
  seen?: string;
  movedBuild?: { id: string; was?: WorkBuildChange };
}

/** A group without what needs the person there. */
type PlainGroup = Omit<WorkGroup, 'askCards' | 'nextNeeded' | 'thenNeeded'>;

/** What is asked and what is put off, as one text. After a start it is the one for nothing, so a first look at nothing is no news. */
const asText = (asks: readonly unknown[], asksPutOff: readonly unknown[], tasksPutOff: readonly unknown[]) => JSON.stringify([asks, asksPutOff, tasksPutOff]);

/** Knows what the person is working on, and keeps what they changed about it. */
export class FoundWorkstreams {
  private readonly saved: FoundStore;
  private readonly finder: Finder;
  private readonly filer: Filer;
  /** The list as open windows last heard of it, to tell them only of a change. */
  private told = '';
  /** The questions that waited when something was new the last time, and what was put off. */
  private asked = asText([], [], []);
  private midnight?: NodeJS.Timeout;
  private tracking: { stamp: VersionStamp; refs: string[] } | null = null;
  private isStopped = false;
  /** How many workstreams have finished work, as they heard it. */
  done = 0;
  private last: Last | null = null;
  /** The builds as they were last asked for, and what they were made of. */
  private made: { of: readonly unknown[]; builds: Builds } | null = null;
  /** How often T3 or GitHub said something new of a pull request. */
  private pullNews = 0;
  private readonly history: Map<string, string>;
  private readonly matches?: BuildMatches;
  private moves?: Map<string, WorkBuildChange>;

  constructor(private readonly deps: FoundDependencies) {
    this.saved = new FoundStore(deps.store);
    this.history = this.saved.landed();
    this.finder = new Finder({
      source: deps.source, saved: this.saved, read: () => deps.tools.read(), settled: deps.settled, sorter: deps.sorter, warn: deps.warn,
      changed: () => this.announce(),
      news: () => {
        deps.finished?.look();
        this.tell();
      },
      // Finished work is kept with what the person did about it, and not with the row.
      shown: () => new Map(this.workstreams([]).map((row) => [row.id, row])), groups: () => this.groups().map(({ id }) => id),
    });
    if (deps.sorter) this.matches = new BuildMatches(deps.store, deps.sorter, () => this.matchPanels(), () => this.tell(true), (err) => deps.warn?.(err));
    this.filer = new Filer(() => deps.config, deps.source.threadNow);
    this.file();
  }

  /** Finds the person's work by itself from now on, and goes on with every change of it. */
  start(): void {
    this.finder.start();
    this.waitForMidnight();
  }

  /** The group of each thread, repository and task, for the Inbox and every other place that shows one. */
  filing(): Filing {
    return this.filer.filing;
  }

  work(): { list: FoundList | null; kept: readonly KeptWorkstream[]; reviews: number; now: () => Now } {
    const { list, kept } = this.finder.now;
    return { list, kept, reviews: this.pullNews, now: () => this.now() };
  }

  answer(): WorkstreamsAnswer {
    const now = this.now();
    const asked = this.askedOf(now);
    return {
      groups: this.withNeeds(this.groups(), asked, now), workstreams: this.workstreams(undefined, now, asked), dismissed: this.dismissed(), finding: this.finding(), tools: this.tools(), unsorted: this.finder.unsorted,
    };
  }

  /** For someone who opens the list: the tools are read again meanwhile, and open windows hear when that is done. */
  look(): WorkstreamsAnswer {
    this.deps.tools.read().catch(() => undefined);
    // While no window was open, nobody said here what the machines sent.
    this.deps.finished?.look();
    this.finder.noticed();
    return this.answer();
  }

  detail(id: string): FoundWorkstreamDetail {
    const row = this.require(id);
    const listed = this.finder.now.rows.find(({ one }) => one.id === id)!;
    const finished = this.deps.finished?.detail(refsOf(listed)) ?? { finished: [], finishedBefore: [] };
    const builds = this.builds();
    const detail = detailOf(builds?.of(listed)?.share ?? listed.share, this.now());
    const page = builds?.page(listed);
    const parts = builds?.parts(listed, page?.builds ?? []);
    for (const task of detail.tasks) task.module = parts?.byTask.get(task.id) ?? null;
    return { ...row, ...finished, ...detail, modules: parts?.modules ?? [], builds: parts?.builds ?? [], older: page?.older ?? null };
  }

  landed(id: string, before: string): WorkBuildsAnswer {
    this.require(id);
    const row = this.finder.now.rows.find(({ one }) => one.id === id)!;
    const builds = this.builds();
    if (!builds) return { builds: [], older: null };
    const page = builds.page(row, before);
    return { ...page, builds: builds.parts(row, page.builds).builds };
  }

  moveBuild(id: string, change: WorkBuildChange, workstream?: string): WorkstreamsChanged {
    return this.apply(['moveBuild', workstream, id, change], () => {
      const builds = this.builds();
      const visible = new Set(this.workstreams().map((one) => one.id));
      const [row, other] = this.finder.now.rows.filter((row) => {
        if ((workstream && row.one.id !== workstream) || !visible.has(row.one.id)) return false;
        const here = builds?.of(row);
        return here?.open.some((one) => one.id === id) || here?.landed.some((one) => one.id === id);
      });
      if (other) throw new RefusedError('Pick the workstream to move this build in.', 400);
      if (!row || !builds) throw new NotListedError('This build is no longer in the list.');
      if ('task' in change && change.task && !row.share?.tasks.some(({ issue }) => issue.id === change.task))
        throw new RefusedError('Pick a task in this workstream.', 400);
      if ('module' in change && change.module && !builds.parts(row, []).modules.some((one) => one.id === change.module))
        throw new RefusedError('Pick a module in this workstream.', 400);
      const key = moveKey(row.one.id, id);
      const was = this.saved.moves().get(key);
      this.saved.putMove(key, change);
      this.moves = undefined;
      this.made = null;
      return { movedBuild: { id: key, was } };
    });
  }

  /** The threads of the workstreams that one of these tasks is in, as `machine:thread`. One that works on two of them is there twice. */
  threadsFor(taskKeys: ReadonlySet<string>): string[] {
    return this.finder.now.rows.flatMap(({ share }) => (share?.tasks.some(({ issue }) => taskKeys.has(issue.issueKey)) ? share.threads.map(({ ref }) => ref) : []));
  }

  /** The threads of one workstream, as `machine:thread`. */
  threadsOf(id: string): string[] {
    return this.finder.now.rows.find(({ one }) => one.id === id)?.share?.threads.map(({ ref }) => ref) ?? [];
  }

  /**
   * The name of the workstream that a thread or a task stands in: threads by `machine:thread`, tasks by `tracker:key`. One in a
   * hidden group has no name here, because a thread or a task of it can stand in a group that shows too.
   */
  names(): { threads: ReadonlyMap<string, string>; tasks: ReadonlyMap<string, string> } {
    const hidden = new Set(this.groups().filter((group) => group.hidden).map(({ id }) => id));
    const names = new Map(this.workstreams().filter(({ groupId }) => !hidden.has(groupId)).map(({ id, name }) => [id, name]));
    const rows = this.finder.now.rows.flatMap(({ one, share }) => {
      const name = names.get(one.id);
      return name && share ? [{ name, share }] : [];
    });
    return {
      threads: new Map(rows.flatMap(({ name, share }) => share.threads.map(({ ref }) => [ref, name] as const))),
      tasks: new Map(rows.flatMap(({ name, share }) => share.tasks.map(({ tracker, issue }) => [`${tracker}:${issue.issueKey}`, name] as const))),
    };
  }

  /** Runs one change and collects the version stamp and container ref keys it touched. */
  track<T>(run: () => T): { value: T; stamp: VersionStamp; refs: string[] } {
    const tracked: { stamp: VersionStamp; refs: string[] } = { stamp: {}, refs: [] };
    this.tracking = tracked;
    try {
      return { value: run(), stamp: tracked.stamp, refs: tracked.refs };
    } finally {
      this.tracking = null;
    }
  }

  /** Current container child-activity counter value for a workstream or group ref key. */
  refCount(key: string): number {
    return this.saved.versionOf(key);
  }

  /** Read-only view of the current list and stored state, for the maintenance agent's hand. */
  inspect() {
    const { kept, rows, list, sight } = this.finder.now;
    const sortedHomes = sight && list
      ? new Map([...sight.sorted.homes].flatMap(([place, key]) => (list.ids.has(key) ? [[place, list.ids.get(key)!] as const] : [])))
      : new Map<string, string>();
    return {
      groups: this.groups(),
      workstreams: this.workstreams(),
      dismissed: this.dismissed(),
      kept,
      rows,
      work: list?.work ?? null,
      heads: list?.heads ?? new Map<string, string>(),
      homes: list?.homes ?? new Map<string, string>(),
      sortedHomes,
      loose: list?.loose ?? new Map<string, ReturnType<typeof looseOf>>(),
      filing: this.filing(),
      storedGroups: this.saved.groups(),
      hiddenGroups: this.saved.hiddenGroups(),
      configured: this.configured(),
    };
  }

  /** What belongs to a group and to none of its workstreams. */
  groupDetail(id: string): WorkGroupDetail {
    const now = this.now();
    const [group] = this.withNeeds(this.groups().filter((one) => one.id === id), this.askedOf(now), now);
    if (!group) throw goneGroup();
    return { ...group, ...detailOf(looseOf(this.finder.now.list, id), now) };
  }

  /** Looks again. It returns at once, and open windows hear how far it is. */
  find(): WorkstreamsChanged {
    this.finder.find();
    return this.changed();
  }

  change(id: string, change: WorkstreamChange): WorkstreamsChanged {
    return this.apply(['change', id, change], () => {
      const row = this.require(id);
      checkContext(row.context, change);
      const { kept } = this.finder.now;
      const { name, pinned, context } = change;
      const { id: group, isNew } = this.groupOf(change) ?? {};
      // Without the name that the person gave, it goes by the one that was found.
      const call = name === null ? kept.find((one) => one.id === id)!.name : name ?? row.name;
      if (name || group) this.checkName(call, group ?? row.groupId, id);
      const more = { ...(name !== undefined ? { name } : {}), ...(group ? { group } : {}), ...(pinned !== undefined ? { pinned: pinned || null } : {}), ...(context !== undefined ? { context } : {}) };
      return { kept: sayOf(kept, id, more as Parameters<typeof sayOf>[2]), madeGroup: isNew ? group : undefined, wrote: context !== undefined && context !== row.context };
    });
  }

  dismiss(id: string, dismissal: WorkstreamDismiss): WorkstreamsChanged {
    return this.apply(['dismiss', id, dismissal], () => this.takeOut(id, dismissal));
  }

  merge(id: string, into: string): WorkstreamsChanged {
    return this.apply(['merge', id, into], () => this.takeOut(this.require(id).id, { why: 'duplicate', of: into }));
  }

  /** One that another window took out a moment ago is gone, as the person wanted. */
  private takeOut(id: string, dismissal: WorkstreamDismiss): Change {
    const row = this.workstreams().find((one) => one.id === id);
    if (!row) return {};
    const { why } = dismissal;
    const of = why === 'duplicate' ? this.target(dismissal.of, [row.groupId]).id : null;
    if (of === id) throw new RefusedError('A workstream cannot go into itself. Pick another one.', 400);
    return { kept: dismissed(this.finder.now.kept, this.finder.now.rows, id, { why, of, group: row.groupId }) };
  }

  /** One that another window brought back a moment ago is in the list, as the person wanted. */
  restore(id: string): WorkstreamsChanged {
    return this.apply(['restore', id], () => {
      const { kept, rows } = this.finder.now;
      const its = this.dismissed().find((one) => one.id === id);
      if (its) return { kept: restored(kept, id, rows.some(({ one }) => one.namedBy === 'person' && one.group === its.groupId && isSame(one.name, its.name))) };
      this.require(id);
      return {};
    });
  }

  move(placeId: string, to: WorkPlaceMove): WorkstreamsChanged {
    return this.apply(['move', placeId, to], () => {
      const { kept, rows } = this.finder.now;
      const holders = rows.flatMap(({ one }) => one.places.filter((share) => placeIdOf(share, one) === placeId).map((place) => ({ place, id: one.id, group: one.group })));
      if (!holders.length) throw gonePlace();
      // Several can share a repository. It leaves all of them.
      const [{ place }, from] = [holders[0], holders.map(({ id }) => id)];
      if ('workstreamId' in to) return { kept: brought(kept, this.target(to.workstreamId, holders.map(({ group }) => group)).id, place, from) };
      const group = this.groupOf(to)!.id;
      this.checkName(to.newName, group);
      const made: KeptWorkstream = {
        id: newId(), name: to.newName, namedBy: 'rule', group, threads: [], places: [], seenAt: new Date().toISOString().slice(0, 10), shown: null, given: { name: to.newName, group, stays: true },
      };
      return { kept: brought([...kept, made], made.id, place, from), made: made.id };
    });
  }

  /** Moves a single thread (in a workstream or loose in a group) into another workstream or a new one. */
  moveThread(ref: string, to: WorkPlaceMove): WorkstreamsChanged {
    return this.apply(['moveThread', ref, to], () => {
      const { kept, rows, list } = this.finder.now;
      const exists = Boolean(list?.work.threads.has(ref) || rows.some(({ one }) => one.threads.includes(ref)));
      if (!exists) throw goneThread();
      const holders = rows.filter(({ one, share }) => one.threads.includes(ref) || share?.threads.some((t) => t.own && t.ref === ref));
      const from = holders.map(({ one }) => one.id);
      const fromGroups = holders.length ? holders.map(({ one }) => one.group) : list?.heads.has(ref) ? [list.heads.get(ref)!] : [];
      if ('workstreamId' in to) return { kept: broughtThread(kept, this.target(to.workstreamId, fromGroups).id, ref, from) };
      const group = this.groupOf(to)!.id;
      this.checkName(to.newName, group);
      const made: KeptWorkstream = {
        id: newId(), name: to.newName, namedBy: 'rule', group, threads: [], places: [], seenAt: new Date().toISOString().slice(0, 10), shown: null, given: { name: to.newName, group, stays: true },
      };
      return { kept: broughtThread([...kept, made], made.id, ref, from), made: made.id };
    });
  }

  /** Moves one or more single tracker tasks into a workstream or a new one. */
  moveTasks(taskIds: readonly string[], to: WorkPlaceMove): WorkstreamsChanged {
    return this.apply(['moveTasks', taskIds, to], () => {
      const { kept, rows, list } = this.finder.now;
      if (!taskIds.length) throw goneTask();
      const resolved = taskIds.map((taskId) => {
        const task = list?.work.tasks.get(taskId);
        if (!task) throw goneTask();
        const holders = rows.filter(({ share }) => share?.tasks.some((t) => t.id === taskId));
        const from = holders.map(({ one }) => one.id);
        const home = list?.homes.get(task.place);
        const fromGroups = holders.length ? holders.map(({ one }) => one.group) : home ? [home] : [];
        return { task, from, fromGroups };
      });
      const allGroups = resolved.flatMap(({ fromGroups }) => fromGroups);
      let next = kept;
      let targetId: string;
      let madeId: string | undefined;
      if ('workstreamId' in to) {
        targetId = this.target(to.workstreamId, allGroups).id;
      } else {
        const group = this.groupOf(to)!.id;
        this.checkName(to.newName, group);
        const made: KeptWorkstream = {
          id: newId(), name: to.newName, namedBy: 'rule', group, threads: [], places: [], seenAt: new Date().toISOString().slice(0, 10), shown: null, given: { name: to.newName, group, stays: true },
        };
        next = [...kept, made];
        targetId = made.id;
        madeId = made.id;
      }
      for (const { task, from } of resolved) {
        next = brought(next, targetId, { id: task.place, part: { by: 'chosen', text: null }, tasks: [task.id] }, from);
      }
      return { kept: next, ...(madeId && { made: madeId }) };
    });
  }

  /** Makes a new workstream with this name in this group, optionally moving places, threads and tasks into it at once. */
  createWorkstream(name: string, to: Pick<WorkstreamChange, 'groupId' | 'newGroup'>, items: readonly WorkMoveItem[] = []): WorkstreamsChanged {
    return this.apply(['createWorkstream', name, to, items, newId()], () => {
      const { kept, rows, list } = this.finder.now;
      const hidden = this.saved.hiddenGroups();
      const steps: (
        | { kind: 'place'; place: PlaceShare; from: string[]; groups: string[] }
        | { kind: 'thread'; ref: string; from: string[]; groups: string[] }
      )[] = [];
      for (const item of items) {
        if (item.kind === 'place') {
          const holders = rows.flatMap(({ one }) => one.places.filter((share) => placeIdOf(share, one) === item.id).map((place) => ({ place, id: one.id, group: one.group })));
          if (!holders.length) throw gonePlace();
          steps.push({ kind: 'place', place: holders[0].place, from: holders.map(({ id }) => id), groups: holders.map(({ group }) => group) });
        } else if (item.kind === 'thread') {
          const exists = Boolean(list?.work.threads.has(item.ref) || rows.some(({ one }) => one.threads.includes(item.ref)));
          if (!exists) throw goneThread();
          const holders = rows.filter(({ one, share }) => one.threads.includes(item.ref) || share?.threads.some((t) => t.own && t.ref === item.ref));
          const groups = holders.length ? holders.map(({ one }) => one.group) : list?.heads.has(item.ref) ? [list.heads.get(item.ref)!] : [];
          steps.push({ kind: 'thread', ref: item.ref, from: holders.map(({ one }) => one.id), groups });
        } else {
          const task = list?.work.tasks.get(item.id);
          if (!task) throw goneTask();
          const holders = rows.filter(({ share }) => share?.tasks.some((t) => t.id === item.id));
          const home = list?.homes.get(task.place);
          const groups = holders.length ? holders.map(({ one }) => one.group) : home ? [home] : [];
          steps.push({ kind: 'place', place: { id: task.place, part: { by: 'chosen', text: null }, tasks: [task.id] }, from: holders.map(({ one }) => one.id), groups });
        }
      }
      const picked = this.groupOf(to);
      const fallback = steps.flatMap(({ groups }) => groups).find((id) => !hidden.has(id));
      const group = picked?.id ?? fallback;
      if (!group) throw new RefusedError('Pick a group for the new workstream.', 400);
      this.checkName(name, group);
      const made: KeptWorkstream = {
        id: newId(), name, namedBy: 'rule', group, threads: [], places: [], seenAt: new Date().toISOString().slice(0, 10), shown: null, given: { name, group, stays: true },
      };
      let next: readonly KeptWorkstream[] = [...kept, made];
      for (const step of steps) {
        next = step.kind === 'place' ? brought(next, made.id, step.place, step.from) : broughtThread(next, made.id, step.ref, step.from);
      }
      return { kept: next, made: made.id, ...(picked?.isNew && { madeGroup: group }) };
    });
  }

  /**
   * Takes back one earlier change of the person's, also after a restart and after unrelated changes.
   * Returns null when undone, or a plain sentence explaining why it stays as it is.
   */
  revert(edit: WorkstreamRevert): string | null {
    const beforeHidden = this.saved.hiddenGroups();
    let wrote = false;
    let problem: string | null = null;
    this.wholly(() => {
      const { kept } = this.finder.now;
      const checkStamp = (): boolean => {
        for (const [key, { after }] of Object.entries(edit.stamp)) {
          if (this.saved.versionOf(key) !== after) {
            problem = 'Other workstream changes happened since, so this stays as it is.';
            return false;
          }
        }
        return true;
      };
      const updateKept = (next: readonly KeptWorkstream[]) => {
        this.finder.change(next);
        this.last = null;
      };
      const checkRestoredContext = (groupId: string, text: string | null | undefined): boolean => {
        if (!text) return true;
        const state = this.inspect();
        if (!state.work) {
          problem = 'Still loading your work list. Try again in a moment.';
          return false;
        }
        if (claimsHiddenWork(state, groupId, text)) {
          problem = 'This text names work in a hidden group.';
          return false;
        }
        return true;
      };
      if (edit.kind === 'workstream_name') {
        const one = kept.find(({ id }) => id === edit.id);
        if (!one || one.given?.dismissed) { problem = 'This workstream is no longer in the list.'; return; }
        if ((one.given?.name ?? null) !== edit.after) { problem = 'It has another name by now.'; return; }
        const call = edit.before ?? one.name;
        const group = one.given?.group ?? one.group;
        if (this.workstreams().some((other) => other.id !== edit.id && other.groupId === group && isSame(other.name, call))) {
          problem = 'Another workstream in this group has that name now.';
          return;
        }
        if (!checkStamp()) return;
        updateKept(sayOf(kept, edit.id, { name: edit.before }));
      } else if (edit.kind === 'workstream_context') {
        const one = kept.find(({ id }) => id === edit.id);
        if (!one || one.given?.dismissed) { problem = 'This workstream is no longer in the list.'; return; }
        if ((one.given?.context ?? null) !== edit.after) { problem = 'Its context changed since, and stays as it is.'; return; }
        const group = one.given?.group ?? one.shown?.groupId ?? one.group;
        if (!checkRestoredContext(group, edit.before)) return;
        if (!checkStamp()) return;
        updateKept(sayOf(kept, edit.id, { context: edit.before }));
        wrote = true;
      } else if (edit.kind === 'workstream_pinned') {
        const one = kept.find(({ id }) => id === edit.id);
        if (!one || one.given?.dismissed) { problem = 'This workstream is no longer in the list.'; return; }
        if (Boolean(one.given?.pinned) !== edit.after) { problem = edit.after ? 'It is unpinned already.' : 'It is pinned already.'; return; }
        if (!checkStamp()) return;
        updateKept(sayOf(kept, edit.id, { pinned: edit.before ? true : null }));
      } else if (edit.kind === 'workstream_group') {
        const one = kept.find(({ id }) => id === edit.id);
        if (!one || one.given?.dismissed) { problem = 'This workstream is no longer in the list.'; return; }
        if ((one.given?.group ?? null) !== edit.after) { problem = 'It was moved elsewhere since.'; return; }
        const targetGroup = edit.before ?? one.group;
        const isHidden = this.saved.hiddenGroups().has(targetGroup);
        const exists = this.groups().some(({ id }) => id === targetGroup)
          || this.saved.groups().some(({ id }) => id === targetGroup)
          || this.configured().some(({ id }) => id === targetGroup);
        if (isHidden || !exists) { problem = 'Its previous group is hidden or no longer there.'; return; }
        const call = one.given?.name ?? one.name;
        if (this.workstreams().some((other) => other.id !== edit.id && other.groupId === targetGroup && isSame(other.name, call))) {
          problem = 'Another workstream in its previous group has this name now.';
          return;
        }
        if (!checkStamp()) return;
        updateKept(sayOf(kept, edit.id, { group: edit.before }));
      } else if (edit.kind === 'dismiss') {
        const one = kept.find(({ id }) => id === edit.id);
        if (!one || one.given?.dismissed?.at !== edit.at) { problem = 'It is back in the list already, or changed since.'; return; }
        const targetGroup = edit.before?.group ?? one.group;
        const call = edit.before?.name ?? one.name;
        const clash = edit.before?.name !== undefined && this.workstreams().some((other) => other.id !== edit.id && other.groupId === targetGroup && isSame(other.name, call));
        const restoredGiven = edit.before ? (clash ? (({ name: _drop, ...rest }) => rest)(edit.before) : { ...edit.before }) : undefined;
        if (!checkRestoredContext(targetGroup, restoredGiven?.context)) return;
        if (!checkStamp()) return;
        const needsStay = !this.finder.now.sight && !one.shown && !restoredGiven?.stays;
        const finalGiven = needsStay ? { ...restoredGiven, stays: true as const } : restoredGiven;
        const next = kept.map((item) => {
          if (item.id !== edit.id) return item;
          const { given: _old, ...base } = item;
          return finalGiven && Object.keys(finalGiven).length ? { ...base, given: finalGiven } : base;
        });
        updateKept(next);
      } else if (edit.kind === 'restore') {
        const one = kept.find(({ id }) => id === edit.id);
        if (!one || one.given?.dismissed) { problem = 'It is already dismissed.'; return; }
        if (!isDeepStrictEqual(one.given ?? null, edit.after)) {
          problem = 'It was changed since, so it stays in the list.';
          return;
        }
        const mergeTarget = edit.before.dismissed?.why === 'duplicate' ? edit.before.dismissed.of : undefined;
        if (mergeTarget) {
          if (!kept.some(({ id }) => id === mergeTarget)) { problem = 'The workstream it was merged into is no longer there.'; return; }
          if (leadsBack(kept, edit.id, mergeTarget)) { problem = 'That workstream was merged into this one since, so this stays in the list.'; return; }
        }
        if (!checkStamp()) return;
        const next = kept.map((item) => (item.id === edit.id ? { ...item, given: edit.before } : item));
        updateKept(next);
      } else if (edit.kind === 'move_items') {
        const hidden = this.saved.hiddenGroups();
        const groups = this.saved.groups();
        let next: readonly KeptWorkstream[] = kept;
        const applied: AppliedMove[] = [];
        for (const move of [...edit.moves].reverse()) {
          const out = applyOneMoveRevert(next, move, hidden);
          if (typeof out === 'string') { problem = out; return; }
          next = out.kept;
          applied.push(out.applied);
        }
        const hiddenProblem = checkPostUndoHidden(next, kept, applied, hidden, this.finder.now.sight, this.finder.now.list, groups);
        if (hiddenProblem) { problem = hiddenProblem; return; }
        if (!checkStamp()) return;
        updateKept(next);
      } else if (edit.kind === 'new_workstream') {
        const made = kept.find(({ id }) => id === edit.id);
        if (!made || made.given?.dismissed) { problem = 'This workstream is no longer in the list.'; return; }
        if (kept.some((one) => one.given?.dismissed?.of === edit.id)) { problem = 'Another workstream was merged into it since, so it stays.'; return; }
        if ((made.given?.name ?? made.name) !== edit.after.name
          || (made.given?.group ?? made.group) !== edit.after.group
          || (made.given?.context ?? null) !== edit.after.context
          || Boolean(made.given?.pinned) !== edit.after.pinned) {
          problem = 'It was changed since, so it stays.';
          return;
        }
        const allowedPlaces = new Set(edit.moves.flatMap((m) => (m.kind === 'place' ? [m.taskId ? `${m.placeKey}:${m.taskId}` : m.placeKey] : [])));
        const allowedThreads = new Set(edit.moves.flatMap((m) => (m.kind === 'thread' ? [m.ref] : [])));
        const extraPlace = (made.given?.brought ?? []).some((place) => {
          const key = placeKey(place);
          return place.part?.by === 'chosen' ? (place.tasks ?? []).some((id) => !allowedPlaces.has(`${key}:${id}`)) : !allowedPlaces.has(key);
        });
        const extraThread = (made.given?.broughtThreads ?? []).some(({ ref }) => !allowedThreads.has(ref));
        if (extraPlace || extraThread) { problem = 'Other things were moved into it since, so it stays.'; return; }
        const hidden = this.saved.hiddenGroups();
        const groups = this.saved.groups();
        let next: readonly KeptWorkstream[] = kept;
        const applied: AppliedMove[] = [];
        for (const move of [...edit.moves].reverse()) {
          const out = applyOneMoveRevert(next, move, hidden);
          if (typeof out === 'string') { problem = out; return; }
          next = out.kept;
          applied.push(out.applied);
        }
        const finalKept = next.filter(({ id }) => id !== edit.id);
        const hiddenProblem = checkPostUndoHidden(finalKept, kept, applied, hidden, this.finder.now.sight, this.finder.now.list, groups);
        if (hiddenProblem) { problem = hiddenProblem; return; }
        if (!checkStamp()) return;
        if (edit.refBaseline !== undefined && this.saved.versionOf(`ws:${edit.id}:refs`) !== edit.refBaseline) {
          problem = 'Other workstream changes happened since, so this stays as it is.';
          return;
        }
        updateKept(finalKept);
      } else if (edit.kind === 'new_group') {
        const used = this.workstreams().some(({ groupId }) => groupId === edit.id)
          || this.dismissed().some(({ groupId }) => groupId === edit.id)
          || kept.some(({ given }) => given?.group === edit.id);
        if (used) { problem = 'Workstreams stand in this group now, so it stays.'; return; }
        const stored = this.saved.groups().find(({ id }) => id === edit.id);
        const isHidden = this.saved.hiddenGroups().has(edit.id);
        if ((stored?.givenName ?? null) !== edit.after.givenName
          || (stored?.context ?? null) !== edit.after.context
          || isHidden !== edit.after.hidden) {
          problem = 'This group was changed since, so it stays.';
          return;
        }
        if (!checkRestoredContext(edit.id, edit.before?.context)) return;
        if (!checkStamp()) return;
        if (edit.refBaseline !== undefined) {
          const structAfter = edit.stamp[`group:${edit.id}:struct`]?.after;
          const refKey = structAfter !== undefined ? `group:${edit.id}:refs:${structAfter}` : `group:${edit.id}:refs`;
          const expected = structAfter !== undefined ? 0 : edit.refBaseline;
          if (this.saved.versionOf(refKey) !== expected) {
            problem = 'Other workstream changes happened since, so this stays as it is.';
            return;
          }
        }
        this.saved.restoreGroup(edit.id, edit.before);
        this.last = null;
      } else if (edit.kind === 'group_name') {
        const stored = this.saved.groups().find(({ id }) => id === edit.id);
        if ((stored?.givenName ?? null) !== edit.after) { problem = 'It has another name by now.'; return; }
        const fallback = stored?.foundName ?? this.configured().find(({ id }) => id === edit.id)?.label ?? '';
        const target = edit.before ?? fallback;
        if (target && this.groups().some((other) => other.id !== edit.id && isSame(other.name, target))) {
          problem = 'Another group has that name now.';
          return;
        }
        if (!checkStamp()) return;
        this.saved.restoreGroup(edit.id, { givenName: edit.before, context: stored?.context ?? null });
        this.last = null;
      } else if (edit.kind === 'group_context') {
        const group = this.groups().find(({ id }) => id === edit.id);
        if (!group) { problem = 'This group is no longer in the list.'; return; }
        if (group.context !== edit.after) { problem = 'Its context changed since, and stays as it is.'; return; }
        if (!checkRestoredContext(edit.id, edit.before)) return;
        if (!checkStamp()) return;
        const isConfigured = this.configured().some(({ id }) => id === edit.id);
        this.saved.describeGroup(edit.id, edit.before, isConfigured);
        this.last = null;
        wrote = true;
      } else if (edit.kind === 'group_hidden') {
        const isHidden = this.saved.hiddenGroups().has(edit.id);
        if (isHidden !== edit.after) { problem = edit.after ? 'It is shown already.' : 'It is hidden already.'; return; }
        if (!checkStamp()) return;
        this.saved.hideGroup(edit.id, edit.before);
        this.last = null;
      }
      this.saved.restoreKeys(edit.stamp);
      if (edit.refs?.length) this.saved.adjustRefs(edit.refs, -1);
    });
    if (problem !== null) return problem;
    this.follow(beforeHidden);
    if (wrote) this.finder.wrote();
    this.announce();
    return null;
  }

  /** Finished work looks good to the person, so it waits no longer. Nobody hears of it. What is over already stays as it is. */
  looksGood(id: string): WorkstreamsChanged {
    return this.apply(['looksGood', id], () => {
      this.deps.finished?.see(id);
      return { seen: id };
    });
  }

  /** Takes the last change back, whichever window made it. What a look learned since stays. */
  undo(token: string): WorkstreamsChanged {
    const { last } = this;
    if (last?.answer.undo !== token) throw nothingToUndo();
    const [hidden, known] = [this.saved.hiddenGroups(), new Set(last.stand.kept.map(({ id }) => id))];
    const beforeUndo = { kept: this.finder.now.kept, groups: this.saved.groups(), hidden: this.saved.hiddenGroups() };
    this.wholly(() => {
      this.saved.putBack(last.groups, last.hidden);
      if (last.movedBuild) {
        this.saved.putMove(last.movedBuild.id, last.movedBuild.was);
        this.moves = undefined;
        this.made = null;
      }
      if (last.seen) this.deps.finished?.unsee(last.seen);
      this.finder.back(last.stand, [...last.stand.kept, ...this.finder.now.kept.filter(({ id }) => !known.has(id) && id !== last.made)]);
      const afterUndo = { kept: this.finder.now.kept, groups: this.saved.groups(), hidden: this.saved.hiddenGroups() };
      const { keys, refs } = touchedKeys(beforeUndo, afterUndo);
      if (keys.length) this.saved.bumpKeys(keys);
      if (refs.length) this.saved.adjustRefs(refs.map((key) => this.resolveRefKey(key)), 1);
    });
    this.last = null;
    // The person can have written there since, and then it is over anyway.
    if (last.seen) this.deps.finished?.look();
    this.follow(hidden);
    return this.changed();
  }

  makeGroup(name: string): WorkstreamsChanged {
    return this.apply(['makeGroup', name], () => {
      if (this.groups().some((one) => isSame(one.name, name))) throw new RefusedError('There is a group with this name already.');
      return { madeGroup: this.newGroup(name) };
    });
  }

  changeGroup(id: string, change: WorkGroupChange): WorkstreamsChanged {
    return this.apply(['changeGroup', id, change], () => {
      const [groups, configured] = [this.groups(), this.configured()];
      const group = groups.find((one) => one.id === id);
      if (!group) throw goneGroup();
      checkContext(group.context, change);
      const { name, hidden, context } = change;
      const isConfigured = configured.some((one) => one.id === id);
      if (name !== undefined) {
        if (groups.some((one) => one.id !== id && isSame(one.name, name))) throw new RefusedError('Another group has this name.');
        // "Personal" of a fresh copy is not in the list as long as nothing is in it, and comes back by itself.
        if (configured.some((one) => !groups.some((other) => other.id === one.id) && isSame(one.label, name))) throw new RefusedError('An empty group that is not in the list has this name. Pick another one.');
        this.saved.nameGroup(id, name, isConfigured);
      }
      if (context !== undefined) this.saved.describeGroup(id, context, isConfigured);
      if (hidden !== undefined) this.saved.hideGroup(id, hidden);
      return { wrote: context !== undefined && context !== group.context };
    });
  }

  /** Tells the open windows that something outside changed the list, such as a group hidden in Settings. */
  announce(): void {
    this.file(this.deps.refiled);
    this.tell(true);
  }

  /** To call when another plan may sort than before, or none any more. */
  sorterChanged(): void {
    this.finder.sorterChanged();
  }

  /**
   * To call on any news from the machines, the Inbox or the tools. Open windows hear of it when it changed the list, and
   * in any case when a tool `isOver`: it has been read, and one of them may still say that it is being read.
   */
  noticed(isOver = false): void {
    if (isOver) this.told = '';
    this.finder.noticed();
    // News comes in bursts and waits a moment. An answer of the person's does not: its row and its number change with the card.
    if (this.isStopped || this.askedNow() === this.asked) return;
    this.tell();
  }

  /** To call when T3 or GitHub said something new of a pull request. */
  pullsMoved(): void {
    this.pullNews++;
    this.finder.noticed();
  }

  /** To call before the store closes. A read of the tools may still end after it. */
  stop(): void {
    this.isStopped = true;
    clearTimeout(this.midnight);
    this.matches?.stop();
    this.finder.stop();
    this.deps.finished?.stop();
  }

  /** Makes a change of the person's, and keeps how all stood before it until the next one. A refused one makes nothing. */
  private apply(press: readonly unknown[], change: () => Change): WorkstreamsChanged {
    const [call, was] = [JSON.stringify(press), this.said()];
    // The answer got lost on its way, so the page sent the same once more.
    if (this.last?.call === call && this.last.said === was) return { ...this.answer(), ...this.last.answer };
    const before = { stand: this.finder.now, groups: this.saved.groups(), hidden: this.saved.hiddenGroups() };
    const { made, madeGroup, wrote, seen, movedBuild, said } = this.wholly(() => {
      const { kept = before.stand.kept, ...more } = change();
      this.finder.change(kept);
      const nextSaid = this.said();
      if (nextSaid !== was) {
        const after = { kept: this.finder.now.kept, groups: this.saved.groups(), hidden: this.saved.hiddenGroups() };
        const { keys, refs } = touchedKeys({ kept: before.stand.kept, groups: before.groups, hidden: before.hidden }, after);
        if (more.madeGroup) {
          keys.push(`group:${more.madeGroup}:struct`, `group:${more.madeGroup}:context`, `group:${more.madeGroup}:hidden`);
        }
        if (keys.length) {
          const stamped = this.saved.bumpKeys(keys);
          if (this.tracking) {
            for (const [key, range] of Object.entries(stamped)) {
              if (key in this.tracking.stamp) this.tracking.stamp[key].after = range.after;
              else this.tracking.stamp[key] = { ...range };
            }
          }
        }
        if (refs.length) {
          const resolved = refs.map((key) => this.resolveRefKey(key));
          this.saved.adjustRefs(resolved, 1);
          if (this.tracking) this.tracking.refs.push(...resolved);
        }
      }
      return { ...more, said: nextSaid };
    });
    // One that changes nothing leaves it to the last one to be taken back.
    if (said === was) return this.answer();
    const hidden = this.saved.hiddenGroups();
    const flipped = [...new Set([...before.hidden, ...hidden])].filter((one) => before.hidden.has(one) !== hidden.has(one));
    const id = made ?? madeGroup;
    const answer = { ...(id ? { made: id } : {}), undo: randomUUID() };
    this.last = { call, said, answer, ...before, hidden: new Map(flipped.map((one) => [one, before.hidden.has(one)])), made, seen, movedBuild };
    this.follow(before.hidden);
    if (wrote) this.finder.wrote();
    return { ...this.changed(), ...answer };
  }

  /** Namespaces group child-activity counters by the group's current structural epoch. */
  private resolveRefKey(key: string): string {
    if (!key.startsWith('group:') || !key.endsWith(':refs')) return key;
    const groupId = key.slice('group:'.length, -':refs'.length);
    return `group:${groupId}:refs:${this.saved.versionOf(`group:${groupId}:struct`)}`;
  }

  /** All that the person said, to tell whether a press changed anything of it. A look can put the rows in another order. */
  private said(): string {
    const kept = this.finder.now.kept.flatMap(({ id, given }) => (given ? [[id, given] as const] : [])).sort(([a], [b]) => a.localeCompare(b));
    const groups = this.saved.groups().flatMap(({ id, givenName, context }) => (givenName ?? context) !== null ? [[id, givenName, context]] : []);
    return JSON.stringify([kept, groups, [...this.saved.moves()], [...this.saved.hiddenGroups()].sort(), this.deps.finished?.seen()]);
  }

  /** Does all of a change or nothing of it. What could not be written down is not on the screen either. */
  private wholly<T>(change: () => T): T {
    const { now } = this.finder;
    try {
      return this.deps.store.transaction(change);
    } catch (err) {
      this.finder.now = now;
      this.moves = undefined;
      this.made = null;
      throw err;
    }
  }

  /** What every other screen shows goes by the hidden groups, and nothing that has no place of its own stands in one of them. */
  private follow(before: ReadonlySet<string>): void {
    const hidden = this.saved.hiddenGroups();
    if (hidden.size === before.size && [...hidden].every((id) => before.has(id))) return;
    this.deps.visibilityChanged?.();
    this.finder.noticed();
  }

  /** The group that a change names. One that is not there yet is made. */
  private groupOf({ groupId, newGroup }: Pick<WorkstreamChange, 'groupId' | 'newGroup'>): { id: string; isNew?: true } | null {
    const groups = this.groups();
    if (groupId !== undefined) {
      const group = groups.find(({ id }) => id === groupId);
      if (!group) throw goneGroup();
      if (group.hidden) throw new RefusedError('This group is hidden. Show it again first.');
      return { id: groupId };
    }
    if (newGroup === undefined) return null;
    const same = groups.filter(({ name }) => isSame(name, newGroup));
    const there = same.find(({ hidden }) => !hidden);
    if (there) return { id: there.id };
    if (same.length) throw new RefusedError('A hidden group has this name. Show it again first.');
    return { id: this.newGroup(newGroup), isNew: true };
  }

  /** Adds a group with a name that none in the list has. One that left the list comes back, or there would be two of it once work is found there again. */
  private newGroup(name: string): string {
    const there = new Set(this.groups().map(({ id }) => id));
    // "Work" of a fresh copy that gave way to the found groups, or a found one that nothing was in any more.
    const left = [
      ...this.configured().map(({ id, label }) => ({ id, label, isConfigured: true })),
      ...this.saved.groups().filter(({ configured }) => !configured).map(({ id, foundName }) => ({ id, label: foundName ?? '', isConfigured: false })),
    ].find(({ id, label }) => !there.has(id) && isSame(label, name));
    if (!left) return this.saved.makeGroup(name);
    this.saved.nameGroup(left.id, left.label, left.isConfigured);
    return left.id;
  }

  private checkName(name: string, groupId: string, besides?: string): void {
    if (this.workstreams().some((one) => one.id !== besides && one.groupId === groupId && isSame(one.name, name))) throw new RefusedError('Another workstream in this group has this name.');
  }

  /** All that is asked and put off, as one text, to tell whether any of it is new. An ask can move to another day and stay open. */
  private askedNow(): string {
    const { source } = this.deps;
    return asText(source.asks(), source.asksPutOff(), [...source.tasksPutOff()]);
  }

  /** A new day can need the person in another row, whether anything else happens or not. */
  private waitForMidnight(): void {
    clearTimeout(this.midnight);
    if (this.isStopped) return;
    this.midnight = setTimeout(() => {
      this.tell();
      this.waitForMidnight();
    }, msUntilNextMidnight(Date.now(), personTimeZone() ?? undefined)).unref();
  }

  private tell(always = false): void {
    this.matches?.noticed();
    this.deps.workChanged?.();
    if (!this.isStopped) this.asked = this.askedNow();
    const answer = this.answer();
    // An answer or review may have changed without changing a stage count.
    const said = JSON.stringify([answer, this.pullNews, this.deps.source.stamp()]);
    if (said === this.told && !always) return;
    this.told = said;
    if (this.deps.listening?.() !== false) this.deps.announce?.({ state: answer.finding.state });
    const done = doneIn(answer);
    if (done === this.done) return;
    this.done = done;
    this.deps.counted?.();
  }

  private file(done?: () => void): void {
    const { rows, list, dismissed, went } = this.finder.now;
    if (this.filer.file({ rows, list, dismissed, went, groups: this.groups() })) done?.();
  }

  private now(): Now {
    const { list } = this.finder.now;
    return {
      requested: (id) => this.made?.builds.requested(id),
      me: list?.facts.me ?? { names: [], logins: [] }, people: list?.people ?? nobody, now: Date.now(), today: personToday(), zone: personTimeZone() ?? undefined,
      putOff: this.deps.source.tasksPutOff(),
    };
  }

  private askedOf(now: Now): Asked {
    const { source } = this.deps;
    return { open: inOrder(source.asks(), ({ need }) => need, now), later: source.asksPutOff() };
  }

  private configured() {
    return listContexts(this.deps.config.workspaces);
  }

  /**
   * The groups of the settings file first, in its order, then those that were found or made. What the person named, hid or wrote
   * about stays, and a found one that nothing is in goes. "Work" and "Personal" of a fresh copy give way to the first found ones.
   */
  private groups(): PlainGroup[] {
    const { loose } = this.finder.now;
    const stored = this.saved.groups();
    const hidden = this.saved.hiddenGroups();
    const known = new Map(stored.map((group) => [group.id, group]));
    const isTouched = (id: string) => hidden.has(id) || known.get(id)?.givenName != null || known.get(id)?.context != null;
    const found = stored.filter(({ id, configured }) => !configured && (loose.has(id) || isTouched(id)))
      .map(({ id, givenName, foundName }) => ({ id, name: givenName ?? foundName ?? '' }));
    const gives = !hasOwnWorkspaces(this.deps.config) && found.some(({ id }) => loose.has(id));
    const configured = this.configured().filter(({ id }) => !gives || loose.has(id) || isTouched(id)).map(({ id, label }) => ({ id, name: known.get(id)?.givenName ?? label }));
    return (gives ? [...found, ...configured] : [...configured, ...found]).map(({ id, name }) => ({
      id, name, hidden: hidden.has(id), context: known.get(id)?.context ?? null, loose: loose.get(id) ?? { tasks: 0, pullRequests: 0 },
    }));
  }

  /** Says of each group when the person is needed next for what is in it and in none of its workstreams. */
  private withNeeds(groups: PlainGroup[], { open, later }: Asked, now: Now): WorkGroup[] {
    const { rows, list } = this.finder.now;
    const held = new Set(rows.flatMap(refsOf));
    const groupOf = ({ ref, groupId }: ThreadNeed) => {
      const at = ref.indexOf(':');
      return this.filing().groupOf(ref.slice(0, at), ref.slice(at + 1))?.groupId ?? groupId ?? '';
    };
    // Whoever is asked in the Inbox is asked here too, so each of them counts in one of the groups.
    const byGroup = <T extends ThreadNeed>(all: readonly T[]) =>
      Map.groupBy(this.inGroups(all.filter(({ ref }) => !held.has(ref)).map((one) => ({ ...one, groupId: groupOf(one) }))), ({ groupId }) => groupId);
    const [asks, putOff] = [byGroup(open), byGroup(later)];
    return groups.map((group) => {
      const own = asks.get(group.id) ?? [];
      return { ...group, askCards: own.map(({ card }) => card), ...nextOf(needsIn(looseOf(list, group.id), [...own, ...putOff.get(group.id) ?? []], now), now) };
    });
  }

  private tools(): TrackerReading {
    const { workstreams: _rows, ...reading } = this.deps.tools.held();
    return reading;
  }

  private workstreams(finished = this.deps.finished?.standing(), now = this.now(), asked = this.askedOf(now)): FoundWorkstream[] {
    const { rows, list } = this.finder.now;
    return this.inGroups(showRows(rows, list, asked, now, finished, this.builds(now, asked.open)));
  }

  private matchPanels() {
    const { list, rows } = this.finder.now;
    const builds = this.builds();
    if (!list || !builds) return [];
    const version = this.pullNews;
    const hidden = this.saved.hiddenGroups();
    // Both sets use configured context IDs, including when several workspaces share one.
    const excluded = new Set([...hidden, ...list.work.apart]);
    const shared = new Set<string>();
    const owner = new Map<string, string>();
    for (const { one } of rows) for (const { id } of one.places) {
      if (owner.has(id) && owner.get(id) !== one.group) shared.add(id);
      owner.set(id, one.group);
    }
    const byId = new Map(rows.map((row) => [row.one.id, row]));
    return [...this.answer().workstreams].sort((a, b) => (b.movedAt ?? '').localeCompare(a.movedAt ?? '')).map(({ id, groupId: group }) => {
      const row = byId.get(id);
      let known: ReturnType<Builds['names']> | undefined;
      return { id, group, names: () => {
        if (!row || row.one.group !== group || this.finder.now.list !== list || version !== this.pullNews || excluded.has(group)) return null;
        if (!isDeepStrictEqual(hidden, this.saved.hiddenGroups())) return null;
        return known ??= builds.names(row, (place) => {
          if (shared.has(place) || excluded.has(list.homes.get(place) ?? '')) return false;
          const filed = this.filing().groupOfPlace({ kind: 'place', id: place });
          return !filed || filed === group;
        });
      } };
    });
  }

  private builds(now = this.now(), asks = this.deps.source.asks()): Builds | null {
    const { list } = this.finder.now;
    if (!list) return null;
    const { source } = this.deps;
    const lists = source.machines();
    const projects = projectsOf(list, source.whole);
    const of = [list, lists, projects, this.pullNews, now.today, Math.floor(now.now / HOUR), JSON.stringify(asks)];
    if (!this.made || this.made.of.some((one, i) => one !== of[i])) this.made = { of, builds: new Builds({
      list, projects, matches: this.matches, moves: this.moves ??= this.saved.moves(), machines: this.everywhere(lists), pulls: source.pulls, asks, now,
      history: this.history, remember: (id, row) => this.saved.remember(id, row),
    }) };
    return this.made.builds;
  }

  /** All machines: one that sent nothing since the start is as it was last known. */
  private everywhere(lists: Scene['machines']): Scene['machines'] {
    const there = new Set(lists.map(({ environmentId }) => environmentId));
    return [...lists, ...this.finder.now.list!.facts.machines.filter(({ environmentId }) => !there.has(environmentId)).map(unasked)];
  }

  private dismissed(): DismissedWorkstream[] {
    const { kept } = this.finder.now;
    const all = new Map(kept.flatMap(({ id, name, given }) => (given?.dismissed ? [[id, { id, name: given.name ?? name, ...given.dismissed }] as const] : [])));
    /** What a duplicate is in now, when that one went into another one after it. */
    const endOf = (of: string | null, seen = new Set<string>()): string | null => {
      const next = seen.has(of ?? '') ? null : all.get(of ?? '')?.of;
      return next ? endOf(next, seen.add(of!)) : of;
    };
    return this.inGroups([...all.values()].map(({ id, name, group, why, of, at }) => ({ id, name, groupId: group, why, of: endOf(of), at }))).sort((a, b) => b.at.localeCompare(a.at));
  }

  /** The settings file can lack a group by now that one was in. In a hidden one that it was never in nobody would find it. */
  private inGroups<T extends { groupId: string }>(all: readonly T[]): T[] {
    const groups = this.groups();
    const there = new Set(groups.map(({ id }) => id));
    const first = groups.find(({ hidden }) => !hidden) ?? groups[0];
    return all.map((one) => (there.has(one.groupId) ? one : { ...one, groupId: first?.id ?? one.groupId }));
  }

  private finding(): WorkstreamsFinding {
    // One that went away after it sent its threads still says how they are.
    const missing = this.deps.machines()
      .filter(({ state, arrived }) => state !== 'read' && state !== 'off' && !arrived).map(({ label }) => label);
    return { ...this.finder.finding, unread: this.finder.now.list === null, missing };
  }

  private require(id: string): FoundWorkstream {
    const row = this.workstreams().find((one) => one.id === id);
    if (!row) throw goneWorkstream();
    return row;
  }

  /** The one that something goes into. Nothing moves into a hidden group, but what is there already can be put together. */
  private target(id: string, from: readonly string[]): FoundWorkstream {
    const into = this.require(id);
    if (from.some((group) => group !== into.groupId) && this.groups().some((group) => group.id === into.groupId && group.hidden)) {
      throw new RefusedError('That workstream is in a hidden group. Show the group again first.');
    }
    return into;
  }

  private changed(): WorkstreamsChanged {
    this.announce();
    return this.answer();
  }
}
