import { WORK_CONTEXT_MAX, WORK_NAME_MAX } from '@dusk/shared/types';
import { cutText } from '../../long-texts.js';
import { standsIn } from '../../person-words.js';
import { withoutLinksAndKeys } from '../../services/automation-llm.js';
import type { FoundWorkstream, InboxCard, MaintenanceDoor, MaintenanceThing, TrackerItem, WorkGroup, WorkPlace } from '../../types.js';
import type { Hand, Mark, Named, Outcome, Wanted } from '../../maintenance/hand.js';
import type { Work } from './facts.js';
import { placeKey } from './kept.js';
import { areAlike, plainKey } from './names.js';
import { placeIdOf } from './shown.js';
import {
  snapshotPlace, snapshotThread, type FoundWorkstreams, type MovedItemRevert, type WorkMoveItem, type WorkstreamRevert,
} from './service.js';

/** So many of each list are shown to the plan. The rest is counted. */
const AT_MOST = { workstreams: 150, dismissed: 40, places: 12, threads: 20, tasks: 30, pulls: 12 };
const SETTINGS_GROUPS: MaintenanceDoor = { kind: 'settings', id: 'groups' };

export interface WorkstreamsHandDeps {
  found: FoundWorkstreams;
  /** Looks up a visible card by ID, for moving a card to another workstream. */
  card: (id: string) => InboxCard | undefined;
  /** The `machine:thread` ref of a card's thread, or null when it has none. */
  threadRefOf: (card: InboxCard) => string | null;
  /** The visible tracker tasks on a card. */
  tasksOn: (card: InboxCard) => readonly TrackerItem[];
  /** Records Recent activity. */
  note: (action: string, summary: string, detail: string | null, targetType: 'workstream' | 'group', targetId: string) => void;
}

type State = ReturnType<FoundWorkstreams['inspect']>;
type Undo = WorkstreamRevert;

const isSame = (one: string, other: string) => plainKey(one) === plainKey(other);
const short = (text: string, most = 140) => cutText(withoutLinksAndKeys(text).replace(/\s+/g, ' ').trim(), most);
const refused = (name: string | undefined, why: string): Outcome => ({ text: 'Not changed', ...(name && { name }), refused: why });
const workDoor = (id: string): MaintenanceDoor => ({ kind: 'workstream', id });
const groupDoor = (id: string): MaintenanceDoor => ({ kind: 'group', id });

function whyRefused(error: unknown): string | null {
  const { statusCode } = error as { statusCode?: number };
  return statusCode && statusCode < 500 ? (error as Error).message : null;
}

function tryOne(name: string | undefined, run: () => Outcome): Outcome {
  try {
    return run();
  } catch (error) {
    const why = whyRefused(error);
    if (why) return refused(name, why);
    throw error;
  }
}

function checkName(raw: string): { ok: true; name: string } | { ok: false; why: string } {
  const name = raw.replace(/\s+/g, ' ').trim();
  if (!name) return { ok: false, why: 'Say what to call it.' };
  if (name.length > WORK_NAME_MAX) return { ok: false, why: `Keep the name under ${WORK_NAME_MAX} characters.` };
  return { ok: true, name };
}

function checkContext(raw: string): { ok: true; context: string | null } | { ok: false; why: string } {
  const context = raw.trim();
  if (context.length > WORK_CONTEXT_MAX) return { ok: false, why: `Keep the context under ${WORK_CONTEXT_MAX} characters.` };
  return { ok: true, context: context || null };
}

function resolveTaskId(work: Work, item: TrackerItem): string | null {
  const direct = work.tasks.get(item.id) ?? work.tasks.get(`${item.source}:${item.id}`);
  if (direct) return direct.id;
  const key = item.issueKey.toUpperCase();
  const matched = [...work.tasks.values()].find((task) => task.tracker === item.source && task.issue.issueKey.toUpperCase() === key);
  return matched?.id ?? null;
}

/** Workstreams and groups, as the maintenance agent shows and changes them. */
export class WorkstreamsHand implements Hand {
  readonly can = {
    rename_workstream: 'renames one workstream in "ids" to "text".',
    describe_workstream: 'sets the context (what it is about and what belongs to it) of workstreams "ids" to "text". Leave "text" empty to clear it.',
    move_workstream: 'moves workstreams "ids" to the group "to".',
    pin_workstream: 'pins workstreams "ids" to the top of their group.',
    unpin_workstream: 'unpins workstreams "ids".',
    merge_workstreams: 'merges workstreams "ids" as duplicates into the workstream "to".',
    dismiss_workstream: 'dismisses workstreams "ids". "text" is "out_of_date" or "wrong" (or "duplicate" with "to", like "merge_workstreams").',
    restore_workstream: 'brings back dismissed workstreams "ids" from "dismissed_workstreams".',
    move_into_workstream: 'moves places (repositories or projects), threads, single tasks, or cards "ids" into the workstream "to".',
    new_workstream: 'makes a new workstream called "text" in the group "to" (optional when "ids" says where they stand), optionally moving places, threads, tasks or cards "ids" into it.',
    new_group: 'makes a new group called "text".',
    rename_group: 'renames one group in "ids" to "text".',
    describe_group: 'sets the context of groups "ids" to "text". Leave "text" empty to clear it.',
    hide_group: 'hides groups "ids".',
    show_group: 'shows a hidden group again. Hidden groups are never listed here, so set "text" to the group name the person wrote; if they did not name one, leave "changes" empty and open Settings "groups".',
  };

  constructor(private readonly deps: WorkstreamsHandDeps) {}

  shows(mark: Mark, about: MaintenanceThing | null): Record<string, unknown[]> {
    const state = this.deps.found.inspect();
    const { visibleGroups, visibleWorkstreams, visibleDismissed, groupName } = this.visible(state);
    const left = visibleWorkstreams.length - AT_MOST.workstreams;
    const shownWorkstreams = visibleWorkstreams.slice(0, AT_MOST.workstreams).map((w) => ({
      id: mark({ kind: 'workstream', id: w.id, name: w.name }),
      name: short(w.name, 80),
      group: short(groupName.get(w.groupId) ?? '', 80),
      ...(w.pinned && { pinned: true }),
      ...(w.context && { context: short(w.context, 200) }),
      ...(w.places.length && {
        places: w.places.slice(0, AT_MOST.places).map((p) => ({
          id: mark({ kind: 'place', id: p.id, within: w.id, name: p.name }),
          kind: p.kind,
          name: short(p.name, 80),
          ...(p.part && { part: p.part.text ?? p.part.by }),
        })),
      }),
    }));
    const openWorkstream = about?.kind === 'workstream' ? visibleWorkstreams.find(({ id }) => id === about.id) : undefined;
    const openGroup = about?.kind === 'group' ? visibleGroups.find(({ id }) => id === about.id) : undefined;
    const openPlaceOwner = about?.kind === 'place'
      ? (about.within ? visibleWorkstreams.find(({ id }) => id === about.within) : visibleWorkstreams.find(({ places }) => places.some(({ id }) => id === about.id)))
      : undefined;
    const openPlace = openPlaceOwner && about?.kind === 'place' ? openPlaceOwner.places.find(({ id }) => id === about.id) : undefined;
    return {
      groups: visibleGroups.map((g) => ({
        id: mark({ kind: 'group', id: g.id, name: g.name }),
        name: short(g.name, 80),
        ...(g.context && { context: short(g.context, 300) }),
      })),
      workstreams: [
        ...shownWorkstreams,
        ...(left > 0 ? [{ more_that_are_not_shown: left }] : []),
      ],
      ...(visibleDismissed.length && {
        dismissed_workstreams: visibleDismissed.slice(0, AT_MOST.dismissed).map((d) => ({
          id: mark({ kind: 'dismissed', id: d.id, name: d.name }),
          name: short(d.name, 80),
          group: short(groupName.get(d.groupId) ?? '', 80),
          why: d.why,
        })),
      }),
      ...(openWorkstream && {
        open_workstream: [{
          id: mark({ kind: 'workstream', id: openWorkstream.id, name: openWorkstream.name }),
          ...this.workstreamDetail(state, openWorkstream, groupName, mark),
        }],
      }),
      ...(openGroup && {
        open_group: [{
          id: mark({ kind: 'group', id: openGroup.id, name: openGroup.name }),
          ...this.groupDetail(state, openGroup, visibleWorkstreams, mark),
        }],
      }),
      ...(openPlace && openPlaceOwner && {
        open_place: [{
          id: mark({ kind: 'place', id: openPlace.id, within: openPlaceOwner.id, name: openPlace.name }),
          ...this.placeDetail(state, openPlaceOwner, openPlace, groupName, mark),
        }],
      }),
    };
  }

  more(thing: Named, mark: Mark): unknown {
    const state = this.deps.found.inspect();
    const { visibleGroups, visibleWorkstreams, visibleDismissed, groupName } = this.visible(state);
    if (thing.kind === 'workstream') {
      const w = visibleWorkstreams.find(({ id }) => id === thing.id);
      return w ? this.workstreamDetail(state, w, groupName, mark) : null;
    }
    if (thing.kind === 'group') {
      const g = visibleGroups.find(({ id }) => id === thing.id);
      return g ? this.groupDetail(state, g, visibleWorkstreams, mark) : null;
    }
    if (thing.kind === 'place') {
      const w = thing.within
        ? visibleWorkstreams.find(({ id }) => id === thing.within)
        : visibleWorkstreams.find(({ places }) => places.some(({ id }) => id === thing.id));
      const p = w?.places.find(({ id }) => id === thing.id);
      return w && p ? this.placeDetail(state, w, p, groupName, mark) : null;
    }
    if (thing.kind === 'dismissed') {
      const d = visibleDismissed.find(({ id }) => id === thing.id);
      if (!d) return null;
      const into = d.of ? visibleWorkstreams.find(({ id }) => id === d.of)?.name : null;
      return { name: short(d.name, 80), group: short(groupName.get(d.groupId) ?? '', 80), why: d.why, at: d.at, ...(into && { of: short(into, 80) }) };
    }
    return null;
  }

  carryOut(wanted: Wanted): Outcome[] {
    const { do: what } = wanted;
    if (what === 'new_group') return [this.newGroup(wanted)];
    if (what === 'new_workstream') return [this.newWorkstream(wanted)];
    if (what === 'show_group') return [this.showGroup(wanted)];
    if (!wanted.things.length) return [refused(undefined, 'The plan did not say which one.')];
    if (what === 'rename_workstream') return this.renameWorkstream(wanted);
    if (what === 'describe_workstream') return wanted.things.map((thing) => this.describeWorkstream(thing, wanted));
    if (what === 'move_workstream') return wanted.things.map((thing) => this.moveWorkstream(thing, wanted));
    if (what === 'pin_workstream' || what === 'unpin_workstream') return wanted.things.map((thing) => this.pinWorkstream(thing, what === 'pin_workstream', wanted));
    if (what === 'merge_workstreams') return wanted.things.map((thing) => this.mergeWorkstream(thing, wanted));
    if (what === 'dismiss_workstream') return wanted.things.map((thing) => this.dismissWorkstream(thing, wanted));
    if (what === 'restore_workstream') return wanted.things.map((thing) => this.restoreWorkstream(thing, wanted));
    if (what === 'move_into_workstream') return wanted.things.map((thing) => this.moveIntoWorkstream(thing, wanted));
    if (what === 'rename_group') return this.renameGroup(wanted);
    if (what === 'describe_group') return wanted.things.map((thing) => this.describeGroup(thing, wanted));
    if (what === 'hide_group') return wanted.things.map((thing) => this.hideGroup(thing, wanted));
    return [refused(undefined, 'The app has no such thing to do.')];
  }

  takeBack(undo: unknown): string | null {
    return this.deps.found.revert(undo as Undo);
  }

  // ---- Visible view & details ----

  private visible(state: State) {
    const visibleGroups = state.groups.filter((g) => !g.hidden);
    const visibleGroupIds = new Set(visibleGroups.map(({ id }) => id));
    const groupName = new Map(visibleGroups.map(({ id, name }) => [id, name]));
    const visibleWorkstreams = state.workstreams.filter((w) => visibleGroupIds.has(w.groupId));
    const visibleDismissed = state.dismissed.filter((d) => visibleGroupIds.has(d.groupId));
    return { visibleGroups, visibleGroupIds, groupName, visibleWorkstreams, visibleDismissed };
  }

  private workstreamDetail(state: State, w: FoundWorkstream, groupName: ReadonlyMap<string, string>, mark: Mark) {
    const row = state.rows.find(({ one }) => one.id === w.id);
    const share = row?.share ?? null;
    const ownThreads = (share?.threads ?? []).filter((t) => t.own).sort((a, b) => b.movedAt - a.movedAt);
    const threads = (ownThreads.length ? ownThreads : (share?.threads ?? []).slice().sort((a, b) => b.movedAt - a.movedAt)).slice(0, AT_MOST.threads);
    const tasks = (share?.tasks ?? []).filter((t) => t.open).slice(0, AT_MOST.tasks);
    const pulls = (share?.pulls ?? []).slice(0, AT_MOST.pulls);
    return {
      name: short(w.name, 80),
      group: short(groupName.get(w.groupId) ?? '', 80),
      group_id: mark({ kind: 'group', id: w.groupId, name: groupName.get(w.groupId) ?? '' }),
      ...(w.pinned && { pinned: true }),
      ...(w.context && { context: short(w.context, 800) }),
      places: w.places.map((p) => ({
        id: mark({ kind: 'place', id: p.id, within: w.id, name: p.name }),
        kind: p.kind,
        name: short(p.name, 80),
        ...(p.part && { part: p.part.text ?? p.part.by }),
        ...(p.shared && { shared: true }),
      })),
      ...(threads.length && {
        threads: threads.map((t) => ({
          id: mark({ kind: 'thread', id: t.ref, within: w.id, name: t.title }),
          title: short(t.title, 120),
          ...(t.settled && { closed: true }),
        })),
      }),
      ...(tasks.length && {
        tasks: tasks.map((t) => ({
          id: mark({ kind: 'task', id: t.id, within: w.id, name: `${t.issue.issueKey} ${t.issue.title}` }),
          key: t.issue.issueKey,
          title: short(t.issue.title, 120),
          tracker: t.tracker,
        })),
      }),
      ...(pulls.length && {
        pull_requests: pulls.map((p) => ({ number: p.shown.number, title: short(p.shown.title, 120) })),
      }),
    };
  }

  private groupDetail(state: State, g: WorkGroup, visibleWorkstreams: readonly FoundWorkstream[], mark: Mark) {
    const looseThreads = [...state.heads]
      .filter(([, groupId]) => groupId === g.id)
      .flatMap(([ref]) => {
        const thread = state.work?.threads.get(ref);
        return thread && !thread.settled ? [thread] : [];
      })
      .sort((a, b) => b.movedAt - a.movedAt)
      .slice(0, AT_MOST.threads);
    const looseShare = state.loose.get(g.id);
    const looseTasks = (looseShare?.tasks ?? []).filter((t) => t.open).slice(0, AT_MOST.tasks);
    return {
      name: short(g.name, 80),
      ...(g.context && { context: short(g.context, 800) }),
      workstreams: visibleWorkstreams.filter((w) => w.groupId === g.id).map((w) => ({
        id: mark({ kind: 'workstream', id: w.id, name: w.name }),
        name: short(w.name, 80),
      })),
      ...(looseThreads.length && {
        loose_threads: looseThreads.map((t) => ({
          id: mark({ kind: 'thread', id: t.ref, name: t.title }),
          title: short(t.title, 120),
        })),
      }),
      ...(looseTasks.length && {
        loose_tasks: looseTasks.map((t) => ({
          id: mark({ kind: 'task', id: t.id, name: `${t.issue.issueKey} ${t.issue.title}` }),
          key: t.issue.issueKey,
          title: short(t.issue.title, 120),
          tracker: t.tracker,
        })),
      }),
    };
  }

  private placeDetail(state: State, w: FoundWorkstream, p: WorkPlace, groupName: ReadonlyMap<string, string>, mark: Mark) {
    const row = state.rows.find(({ one }) => one.id === w.id);
    const share = row?.one.places.find((one) => placeIdOf(one, row.one) === p.id);
    const placeId = share?.id;
    const threads = (row?.share?.threads ?? []).filter((t) => t.own && t.place === placeId).slice(0, AT_MOST.threads);
    const tasks = (row?.share?.tasks ?? []).filter((t) => t.open && t.place === placeId).slice(0, AT_MOST.tasks);
    return {
      name: short(p.name, 80),
      kind: p.kind,
      ...(p.part && { part: p.part.text ?? p.part.by }),
      ...(p.shared && { shared: true }),
      workstream: short(w.name, 80),
      workstream_id: mark({ kind: 'workstream', id: w.id, name: w.name }),
      group: short(groupName.get(w.groupId) ?? '', 80),
      ...(threads.length && {
        threads: threads.map((t) => ({
          id: mark({ kind: 'thread', id: t.ref, within: w.id, name: t.title }),
          title: short(t.title, 120),
        })),
      }),
      ...(tasks.length && {
        tasks: tasks.map((t) => ({
          id: mark({ kind: 'task', id: t.id, within: w.id, name: `${t.issue.issueKey} ${t.issue.title}` }),
          key: t.issue.issueKey,
          title: short(t.issue.title, 120),
        })),
      }),
    };
  }

  // ---- Workstream actions ----

  private renameWorkstream({ things, text, words }: Wanted): Outcome[] {
    if (things.length > 1) return things.map((thing) => refused(thing.name, 'Rename one workstream at a time.'));
    const [thing] = things;
    return [tryOne(thing.name, () => {
      if (thing.kind !== 'workstream') return refused(thing.name, 'This can only be done with a workstream.');
      const checked = checkName(text);
      if (!checked.ok) return refused(thing.name, checked.why);
      const state = this.deps.found.inspect();
      const row = this.visible(state).visibleWorkstreams.find(({ id }) => id === thing.id);
      if (!row) return refused(thing.name, 'This workstream is no longer in the list.');
      if (row.name === checked.name) return refused(thing.name, 'It already has this name.');
      const before = state.kept.find(({ id }) => id === row.id)?.given?.name ?? null;
      this.deps.found.change(row.id, { name: checked.name });
      this.deps.note('workstream_rename', `You asked to rename ${row.name} to ${checked.name}`, words.slice(0, 240), 'workstream', row.id);
      return {
        text: `Renamed to ${checked.name}`, name: row.name, to: workDoor(row.id),
        undo: { kind: 'workstream_name', id: row.id, before, after: checked.name } satisfies Undo,
      };
    })];
  }

  private describeWorkstream(thing: Named, { text, words }: Wanted): Outcome {
    return tryOne(thing.name, () => {
      if (thing.kind !== 'workstream') return refused(thing.name, 'This can only be done with a workstream.');
      const checked = checkContext(text);
      if (!checked.ok) return refused(thing.name, checked.why);
      const state = this.deps.found.inspect();
      const row = this.visible(state).visibleWorkstreams.find(({ id }) => id === thing.id);
      if (!row) return refused(thing.name, 'This workstream is no longer in the list.');
      if (row.context === checked.context) return refused(thing.name, checked.context ? 'It already has this context.' : 'It has no context to clear.');
      const before = row.context;
      this.deps.found.change(row.id, { context: checked.context });
      this.deps.note('workstream_context', checked.context ? `You asked to describe ${row.name}` : `You asked to clear the context of ${row.name}`, words.slice(0, 240), 'workstream', row.id);
      return {
        text: checked.context ? 'Updated context' : 'Cleared context', name: row.name, to: workDoor(row.id),
        undo: { kind: 'workstream_context', id: row.id, before, after: checked.context } satisfies Undo,
      };
    });
  }

  private moveWorkstream(thing: Named, { to, words }: Wanted): Outcome {
    return tryOne(thing.name, () => {
      if (thing.kind !== 'workstream') return refused(thing.name, 'This can only be done with a workstream.');
      if (!to || to.kind !== 'group') return refused(thing.name, 'Pick a group to move it to.');
      const state = this.deps.found.inspect();
      const { visibleGroups, visibleWorkstreams } = this.visible(state);
      const row = visibleWorkstreams.find(({ id }) => id === thing.id);
      if (!row) return refused(thing.name, 'This workstream is no longer in the list.');
      const group = visibleGroups.find(({ id }) => id === to.id);
      if (!group) return refused(thing.name, 'That group is hidden or no longer in the list.');
      if (row.groupId === group.id) return refused(thing.name, `It is in ${group.name} already.`);
      const before = state.kept.find(({ id }) => id === row.id)?.given?.group ?? null;
      this.deps.found.change(row.id, { groupId: group.id });
      this.deps.note('workstream_move', `You asked to move ${row.name} to ${group.name}`, words.slice(0, 240), 'workstream', row.id);
      return {
        text: `Moved to ${group.name}`, name: row.name, to: workDoor(row.id),
        undo: { kind: 'workstream_group', id: row.id, before, after: group.id } satisfies Undo,
      };
    });
  }

  private pinWorkstream(thing: Named, pinned: boolean, { words }: Wanted): Outcome {
    return tryOne(thing.name, () => {
      if (thing.kind !== 'workstream') return refused(thing.name, 'This can only be done with a workstream.');
      const state = this.deps.found.inspect();
      const row = this.visible(state).visibleWorkstreams.find(({ id }) => id === thing.id);
      if (!row) return refused(thing.name, 'This workstream is no longer in the list.');
      if (row.pinned === pinned) return refused(thing.name, pinned ? 'It is pinned already.' : 'It is not pinned.');
      this.deps.found.change(row.id, { pinned });
      this.deps.note('workstream_pin', `You asked to ${pinned ? 'pin' : 'unpin'} ${row.name}`, words.slice(0, 240), 'workstream', row.id);
      return {
        text: pinned ? 'Pinned' : 'Unpinned', name: row.name, to: workDoor(row.id),
        undo: { kind: 'workstream_pinned', id: row.id, before: row.pinned, after: pinned } satisfies Undo,
      };
    });
  }

  private mergeWorkstream(thing: Named, { to, words }: Wanted): Outcome {
    return tryOne(thing.name, () => {
      if (thing.kind !== 'workstream') return refused(thing.name, 'Only a workstream can be merged.');
      if (!to || to.kind !== 'workstream') return refused(thing.name, 'Pick a workstream to merge it into.');
      const state = this.deps.found.inspect();
      const { visibleWorkstreams } = this.visible(state);
      const row = visibleWorkstreams.find(({ id }) => id === thing.id);
      if (!row) return refused(thing.name, 'This workstream is no longer in the list.');
      const target = visibleWorkstreams.find(({ id }) => id === to.id);
      if (!target) return refused(thing.name, 'The target workstream is no longer in the list.');
      if (row.id === target.id) return refused(thing.name, 'A workstream cannot go into itself.');
      const before = structuredClone(state.kept.find(({ id }) => id === row.id)?.given ?? null);
      this.deps.found.merge(row.id, target.id);
      const at = this.deps.found.inspect().kept.find(({ id }) => id === row.id)?.given?.dismissed?.at;
      this.deps.note('workstream_merge', `You asked to merge ${row.name} into ${target.name}`, words.slice(0, 240), 'workstream', target.id);
      return {
        text: `Merged into ${target.name}`, name: row.name, to: workDoor(target.id),
        ...(at && { undo: { kind: 'dismiss', id: row.id, before, at } satisfies Undo }),
      };
    });
  }

  private dismissWorkstream(thing: Named, wanted: Wanted): Outcome {
    const why = wanted.text.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (why === 'duplicate') return this.mergeWorkstream(thing, wanted);
    return tryOne(thing.name, () => {
      if (thing.kind !== 'workstream') return refused(thing.name, 'Only a workstream can be dismissed.');
      if (why !== 'out_of_date' && why !== 'wrong') return refused(thing.name, 'Say whether it is out of date, wrong, or a duplicate.');
      const state = this.deps.found.inspect();
      const row = this.visible(state).visibleWorkstreams.find(({ id }) => id === thing.id);
      if (!row) return refused(thing.name, 'This workstream is no longer in the list.');
      const before = structuredClone(state.kept.find(({ id }) => id === row.id)?.given ?? null);
      this.deps.found.dismiss(row.id, { why });
      const at = this.deps.found.inspect().kept.find(({ id }) => id === row.id)?.given?.dismissed?.at;
      const label = why === 'out_of_date' ? 'out of date' : 'wrong';
      this.deps.note('workstream_dismiss', `You asked to dismiss ${row.name} as ${label}`, wanted.words.slice(0, 240), 'workstream', row.id);
      return {
        text: `Dismissed as ${label}`, name: row.name,
        ...(at && { undo: { kind: 'dismiss', id: row.id, before, at } satisfies Undo }),
      };
    });
  }

  private restoreWorkstream(thing: Named, { words }: Wanted): Outcome {
    return tryOne(thing.name, () => {
      if (thing.kind !== 'dismissed' && thing.kind !== 'workstream') return refused(thing.name, 'This can only bring back a dismissed workstream.');
      const state = this.deps.found.inspect();
      const dismissed = this.visible(state).visibleDismissed.find(({ id }) => id === thing.id);
      if (!dismissed) return refused(thing.name, 'This workstream is not in the dismissed list.');
      const before = structuredClone(state.kept.find(({ id }) => id === dismissed.id)?.given);
      if (!before?.dismissed) return refused(thing.name, 'This workstream is not dismissed.');
      this.deps.found.restore(dismissed.id);
      this.deps.note('workstream_restore', `You asked to bring back ${dismissed.name}`, words.slice(0, 240), 'workstream', dismissed.id);
      return {
        text: 'Brought back', name: dismissed.name, to: workDoor(dismissed.id),
        undo: { kind: 'restore', id: dismissed.id, before } satisfies Undo,
      };
    });
  }

  // ---- Moving places, threads, tasks, cards and creating workstreams ----

  private moveIntoWorkstream(thing: Named, { to, words }: Wanted): Outcome {
    return tryOne(thing.name, () => {
      if (!to || to.kind !== 'workstream') return refused(thing.name, 'Pick a workstream to move it into.');
      const state = this.deps.found.inspect();
      const { visibleWorkstreams } = this.visible(state);
      const target = visibleWorkstreams.find(({ id }) => id === to.id);
      if (!target) return refused(thing.name, 'The target workstream is no longer in the list.');
      const resolved = this.resolveMovable(state, thing, target.id);
      if ('why' in resolved) return refused(thing.name, resolved.why);
      const { label, items, moves } = resolved;
      const taskIds = items.filter((item): item is Extract<WorkMoveItem, { kind: 'task' }> => item.kind === 'task').map(({ id }) => id);
      for (const item of items) {
        if (item.kind === 'place') this.deps.found.move(item.id, { workstreamId: target.id });
        else if (item.kind === 'thread') this.deps.found.moveThread(item.ref, { workstreamId: target.id });
      }
      if (taskIds.length) this.deps.found.moveTasks(taskIds, { workstreamId: target.id });
      this.deps.note('workstream_move_item', `You asked to move ${label} to ${target.name}`, words.slice(0, 240), 'workstream', target.id);
      return {
        text: `Moved to ${target.name}`, name: label, to: workDoor(target.id),
        undo: { kind: 'move_items', moves } satisfies Undo,
      };
    });
  }

  private newWorkstream({ things, to, text, words }: Wanted): Outcome {
    return tryOne(text.trim() || undefined, () => {
      const checked = checkName(text);
      if (!checked.ok) return refused(undefined, checked.why);
      if (to && to.kind !== 'group') return refused(checked.name, 'Pick a group for the new workstream.');
      const state = this.deps.found.inspect();
      const { visibleGroups } = this.visible(state);
      if (to && !visibleGroups.some(({ id }) => id === to.id)) return refused(checked.name, 'That group is hidden or no longer in the list.');
      if (to && state.workstreams.some((w) => w.groupId === to.id && isSame(w.name, checked.name))) {
        return refused(checked.name, 'Another workstream in this group has this name.');
      }
      const items: WorkMoveItem[] = [];
      const seenItems = new Set<string>();
      const rawMoves: MovedItemRevert[] = [];
      const seenMoves = new Set<string>();
      for (const thing of things) {
        const resolved = this.resolveMovable(state, thing, null);
        if ('why' in resolved) return refused(checked.name, resolved.why);
        for (const item of resolved.items) {
          const itemKey = item.kind === 'thread' ? `thread:${item.ref}` : `${item.kind}:${item.id}`;
          if (seenItems.has(itemKey)) continue;
          seenItems.add(itemKey);
          items.push(item);
        }
        for (const move of resolved.moves) {
          const moveKey = move.kind === 'place' ? `place:${move.placeKey}:${move.taskId ?? ''}` : `thread:${move.ref}`;
          if (seenMoves.has(moveKey)) continue;
          seenMoves.add(moveKey);
          rawMoves.push(move);
        }
      }
      const changed = this.deps.found.createWorkstream(checked.name, to ? { groupId: to.id } : {}, items);
      const madeId = changed.made!;
      const moves: MovedItemRevert[] = rawMoves.map((move) => ({ ...move, targetId: madeId }));
      this.deps.note('workstream_create', `You asked to create workstream ${checked.name}`, words.slice(0, 240), 'workstream', madeId);
      return {
        text: 'Created workstream', name: checked.name, to: workDoor(madeId),
        undo: { kind: 'new_workstream', id: madeId, moves } satisfies Undo,
        made: { kind: 'workstream', id: madeId, name: checked.name },
      };
    });
  }

  /**
   * Resolves a place, thread, task or card to the concrete workstream move item(s) and pre-move undo slices.
   * `targetId` is non-null when moving into an existing workstream, so no-ops are refused.
   */
  private resolveMovable(state: State, thing: Named, targetId: string | null): { label: string; items: WorkMoveItem[]; moves: MovedItemRevert[] } | { why: string } {
    const { visibleGroupIds, visibleWorkstreams } = this.visible(state);
    const visibleIds = new Set(visibleWorkstreams.map(({ id }) => id));
    const target = targetId ?? '';
    if (thing.kind === 'place') {
      const holders = state.rows.flatMap(({ one }) => one.places.filter((share) => placeIdOf(share, one) === thing.id).map((place) => ({ place, one })));
      if (!holders.length) return { why: 'This repository or project is no longer in the list.' };
      if (!holders.some(({ one }) => visibleIds.has(one.id) && (!thing.within || one.id === thing.within))) return { why: 'This repository or project is no longer visible.' };
      if (targetId && holders.every(({ one }) => one.id === targetId)) return { why: 'It is in that workstream already.' };
      const { place } = holders[0];
      const key = placeKey(place);
      const moves: MovedItemRevert[] = place.part?.by === 'chosen' && place.tasks?.length
        ? place.tasks.map((taskId) => ({ kind: 'place', targetId: target, placeKey: key, taskId, slices: snapshotPlace(state.kept, key, taskId) }))
        : [{ kind: 'place', targetId: target, placeKey: key, slices: snapshotPlace(state.kept, key) }];
      return { label: thing.name, items: [{ kind: 'place', id: thing.id }], moves };
    }
    if (thing.kind === 'thread') {
      const exists = Boolean(state.work?.threads.has(thing.id) || state.rows.some(({ one }) => one.threads.includes(thing.id)));
      if (!exists) return { why: 'This thread is no longer in the list.' };
      const holders = state.rows.filter(({ one, share }) => one.threads.includes(thing.id) || share?.threads.some((t) => t.own && t.ref === thing.id));
      const looseGroup = state.heads.get(thing.id);
      const isVisible = holders.length ? holders.some(({ one }) => visibleIds.has(one.id)) : looseGroup ? visibleGroupIds.has(looseGroup) : true;
      if (!isVisible) return { why: 'This thread is in a hidden group.' };
      if (targetId && holders.length && holders.every(({ one }) => one.id === targetId)) return { why: 'It is in that workstream already.' };
      return {
        label: thing.name,
        items: [{ kind: 'thread', ref: thing.id }],
        moves: [{ kind: 'thread', targetId: target, ref: thing.id, slices: snapshotThread(state.kept, thing.id) }],
      };
    }
    if (thing.kind === 'task') {
      const task = state.work?.tasks.get(thing.id);
      if (!task) return { why: 'This task is no longer in the list.' };
      const holders = state.rows.filter(({ share }) => share?.tasks.some((t) => t.id === task.id));
      const hiddenLoose = !holders.length && [...state.loose].some(([gId, s]) => !visibleGroupIds.has(gId) && s.tasks.some((t) => t.id === task.id));
      const isVisible = holders.length ? holders.some(({ one }) => visibleIds.has(one.id)) : !hiddenLoose;
      if (!isVisible) return { why: 'This task is in a hidden group.' };
      if (targetId && holders.length && holders.every(({ one }) => one.id === targetId)) return { why: 'It is in that workstream already.' };
      const key = placeKey({ id: task.place, part: { by: 'chosen', text: null } });
      return {
        label: thing.name,
        items: [{ kind: 'task', id: task.id }],
        moves: [{ kind: 'place', targetId: target, placeKey: key, taskId: task.id, slices: snapshotPlace(state.kept, key, task.id) }],
      };
    }
    if (thing.kind === 'card') {
      const card = this.deps.card(thing.id);
      if (!card) return { why: 'This card is no longer there.' };
      const ref = this.deps.threadRefOf(card);
      if (ref && (state.work?.threads.has(ref) || state.rows.some(({ one }) => one.threads.includes(ref)))) {
        const holders = state.rows.filter(({ one, share }) => one.threads.includes(ref) || share?.threads.some((t) => t.own && t.ref === ref));
        if (targetId && holders.length && holders.every(({ one }) => one.id === targetId)) return { why: 'It is in that workstream already.' };
        return {
          label: card.title,
          items: [{ kind: 'thread', ref }],
          moves: [{ kind: 'thread', targetId: target, ref, slices: snapshotThread(state.kept, ref) }],
        };
      }
      const taskIds = state.work
        ? [...new Set(this.deps.tasksOn(card).map((item) => resolveTaskId(state.work!, item)).filter((id): id is string => id !== null))]
        : [];
      if (taskIds.length) {
        const moving = targetId
          ? taskIds.filter((id) => !state.rows.find(({ one }) => one.id === targetId)?.share?.tasks.some((t) => t.id === id))
          : taskIds;
        if (!moving.length) return { why: 'It is in that workstream already.' };
        const moves: MovedItemRevert[] = moving.map((id) => {
          const task = state.work!.tasks.get(id)!;
          const key = placeKey({ id: task.place, part: { by: 'chosen', text: null } });
          return { kind: 'place', targetId: target, placeKey: key, taskId: id, slices: snapshotPlace(state.kept, key, id) };
        });
        return { label: card.title, items: moving.map((id) => ({ kind: 'task', id })), moves };
      }
      return { why: 'This card has no thread or task that can move between workstreams.' };
    }
    return { why: 'Only a place, a thread, a task or a card can move into a workstream.' };
  }

  // ---- Group actions ----

  private newGroup({ text, words }: Wanted): Outcome {
    return tryOne(text.trim() || undefined, () => {
      const checked = checkName(text);
      if (!checked.ok) return refused(undefined, checked.why);
      const state = this.deps.found.inspect();
      if (state.groups.some((g) => isSame(g.name, checked.name))) return refused(checked.name, 'There is a group with this name already.');
      const there = new Set(state.groups.map(({ id }) => id));
      const existing = [
        ...state.configured.map(({ id, label }) => ({ id, label })),
        ...state.storedGroups.filter(({ configured }) => !configured).map(({ id, foundName }) => ({ id, label: foundName ?? '' })),
      ].find(({ id, label }) => !there.has(id) && isSame(label, checked.name));
      const priorStored = existing ? state.storedGroups.find(({ id }) => id === existing.id) ?? null : null;
      const before = existing ? { givenName: priorStored?.givenName ?? null, context: priorStored?.context ?? null } : null;
      const changed = this.deps.found.makeGroup(checked.name);
      const madeId = changed.made!;
      this.deps.note('group_create', `You asked to create group ${checked.name}`, words.slice(0, 240), 'group', madeId);
      return {
        text: 'Created group', name: checked.name, to: groupDoor(madeId),
        undo: { kind: 'new_group', id: madeId, before } satisfies Undo,
        made: { kind: 'group', id: madeId, name: checked.name },
      };
    });
  }

  private renameGroup({ things, text, words }: Wanted): Outcome[] {
    if (things.length > 1) return things.map((thing) => refused(thing.name, 'Rename one group at a time.'));
    const [thing] = things;
    return [tryOne(thing.name, () => {
      if (thing.kind !== 'group') return refused(thing.name, 'This can only be done with a group.');
      const checked = checkName(text);
      if (!checked.ok) return refused(thing.name, checked.why);
      const state = this.deps.found.inspect();
      const group = this.visible(state).visibleGroups.find(({ id }) => id === thing.id);
      if (!group) return refused(thing.name, 'This group is hidden or no longer in the list.');
      if (group.name === checked.name) return refused(thing.name, 'It already has this name.');
      const before = state.storedGroups.find(({ id }) => id === group.id)?.givenName ?? null;
      this.deps.found.changeGroup(group.id, { name: checked.name });
      this.deps.note('group_rename', `You asked to rename group ${group.name} to ${checked.name}`, words.slice(0, 240), 'group', group.id);
      return {
        text: `Renamed group to ${checked.name}`, name: group.name, to: groupDoor(group.id),
        undo: { kind: 'group_name', id: group.id, before, after: checked.name } satisfies Undo,
      };
    })];
  }

  private describeGroup(thing: Named, { text, words }: Wanted): Outcome {
    return tryOne(thing.name, () => {
      if (thing.kind !== 'group') return refused(thing.name, 'This can only be done with a group.');
      const checked = checkContext(text);
      if (!checked.ok) return refused(thing.name, checked.why);
      const state = this.deps.found.inspect();
      const group = this.visible(state).visibleGroups.find(({ id }) => id === thing.id);
      if (!group) return refused(thing.name, 'This group is hidden or no longer in the list.');
      if (group.context === checked.context) return refused(thing.name, checked.context ? 'It already has this context.' : 'It has no context to clear.');
      const before = group.context;
      this.deps.found.changeGroup(group.id, { context: checked.context });
      this.deps.note('group_context', checked.context ? `You asked to describe group ${group.name}` : `You asked to clear the context of group ${group.name}`, words.slice(0, 240), 'group', group.id);
      return {
        text: checked.context ? 'Updated group context' : 'Cleared group context', name: group.name, to: groupDoor(group.id),
        undo: { kind: 'group_context', id: group.id, before, after: checked.context } satisfies Undo,
      };
    });
  }

  private hideGroup(thing: Named, { words }: Wanted): Outcome {
    return tryOne(thing.name, () => {
      if (thing.kind !== 'group') return refused(thing.name, 'This can only be done with a group.');
      const state = this.deps.found.inspect();
      const group = this.visible(state).visibleGroups.find(({ id }) => id === thing.id);
      if (!group) return refused(thing.name, 'This group is hidden already or no longer in the list.');
      this.deps.found.changeGroup(group.id, { hidden: true });
      this.deps.note('group_hide', `You asked to hide group ${group.name}`, words.slice(0, 240), 'group', group.id);
      return {
        text: 'Hidden group', name: group.name, to: SETTINGS_GROUPS,
        undo: { kind: 'group_hidden', id: group.id, before: false, after: true } satisfies Undo,
      };
    });
  }

  private showGroup({ text, words }: Wanted): Outcome {
    return tryOne(text.trim() || undefined, () => {
      const name = text.replace(/\s+/g, ' ').trim();
      if (!name) return refused(undefined, 'Say which hidden group to show.');
      if (!standsIn(name, words)) return refused(name, 'You did not name that group.');
      const state = this.deps.found.inspect();
      const hidden = state.groups.filter((g) => g.hidden);
      const exact = hidden.filter((g) => isSame(g.name, name));
      const matched = exact.length ? exact : hidden.filter((g) => areAlike(g.name, name));
      if (!matched.length) return refused(name, 'No hidden group has that name.');
      if (matched.length > 1) return refused(name, 'More than one hidden group matches that name.');
      const [group] = matched;
      this.deps.found.changeGroup(group.id, { hidden: false });
      this.deps.note('group_show', `You asked to show group ${group.name}`, words.slice(0, 240), 'group', group.id);
      return {
        text: 'Shown group again', name: group.name, to: groupDoor(group.id),
        undo: { kind: 'group_hidden', id: group.id, before: true, after: false } satisfies Undo,
      };
    });
  }
}
