import { MAINTENANCE_CHANGES_MAX } from '@dusk/shared';
import { workGroupMakeSchema, workstreamChangeSchema } from '@dusk/shared/schemas';
import { cutText } from '../../long-texts.js';
import { withoutLinksAndKeys } from '../../services/automation-llm.js';
import type { FoundWorkstream, InboxCard, MaintenanceDoor, MaintenanceThing, TrackerItem, WorkGroup, WorkPlace } from '../../types.js';
import type { Hand, Mark, Named, Outcome, Wanted } from '../../maintenance/hand.js';
import type { Work } from './facts.js';
import { placeKey } from './kept.js';
import { mentions } from './mentions.js';
import { nameKey, plainKey } from './names.js';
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
  const parsed = workGroupMakeSchema.safeParse({ name: raw });
  return parsed.success
    ? { ok: true, name: parsed.data.name }
    : { ok: false, why: parsed.error.issues[0]?.message ?? 'Say what to call it.' };
}

function checkContext(raw: string): { ok: true; context: string | null } | { ok: false; why: string } {
  const parsed = workstreamChangeSchema.safeParse({ context: raw, contextWas: null });
  return parsed.success
    ? { ok: true, context: parsed.data.context ?? null }
    : { ok: false, why: parsed.error.issues[0]?.message ?? 'Keep the context shorter.' };
}

const INVISIBLE = /[\u00AD\u200B\u200E\u200F\u2060-\u2064\uFEFF]|(?<!\p{Script=Han})[\u{E0100}-\u{E01EF}]|(?<!\u{1F3F4}[\u{E0061}-\u{E007A}]{0,6})[\u{E0000}-\u{E007F}]/gu;

function normalizePhrase(text: string): string {
  return text
    .replace(INVISIBLE, '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u2010-\u2015\u2212]/gu, '-')
    .replace(/[\u2018\u2019\u201B\u02BC]/gu, "'")
    .replace(/[\u201C\u201D]/gu, '"')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Whether `phrase` stands in `words` as a distinct phrase (not inside a longer word, slug or path). */
function mentionsPhrase(phrase: string, words: string): boolean {
  const needle = normalizePhrase(phrase);
  const hay = normalizePhrase(words);
  if (!needle || !/[\p{L}\p{N}]/u.test(needle)) return false;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const left = /^[\p{L}\p{N}]/u.test(needle) ? '(?<![\\p{L}\\p{N}_/-])' : '(?<=^|[\\s"\'“”‘’(\\[{,:;!?])';
  const right = /[\p{L}\p{N}]$/u.test(needle) ? '(?![\\p{L}\\p{N}_/-])' : '(?=$|[\\s"\'“”‘’)\\]},:;!?])';
  return new RegExp(`${left}${escaped}${right}`, 'u').test(hay);
}

function isWorkstreamHidden(state: State, workstreamId: string): boolean {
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
    if (hiddenGroups.has(cur.given?.group ?? cur.group)) return true;
    if (cur.given?.dismissed?.group && hiddenGroups.has(cur.given.dismissed.group)) return true;
  }
  return false;
}

function isPlaceHidden(state: State, placeId: string): boolean {
  const { hiddenGroups } = state;
  if (!hiddenGroups.size) return false;
  if (hiddenGroups.has(state.homes.get(placeId) ?? '')) return true;
  if (state.rows.some(({ one }) => hiddenGroups.has(one.group) && one.places.some((p) => p.id === placeId || placeIdOf(p, one) === placeId))) return true;
  if (state.kept.some((one) => !one.given?.dismissed && hiddenGroups.has(one.given?.group ?? one.group)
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

function isThreadHidden(state: State, ref: string): boolean {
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
  if (state.kept.some((one) => !one.given?.dismissed && hiddenGroups.has(one.given?.group ?? one.group)
    && (one.threads.includes(ref) || Boolean(one.given?.own?.threads.includes(ref)) || Boolean(one.given?.broughtThreads?.some((b) => b.ref === ref))))) return true;
  return false;
}

function isTaskHidden(state: State, taskId: string): boolean {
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

/** Whether saving `text` as context in `targetGroupId` would claim a place or task from a hidden group. */
function claimsHiddenWork(state: State, targetGroupId: string, text: string | null): boolean {
  if (!text || !state.work || !state.hiddenGroups.size) return false;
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
      id: mark({ kind: 'workstream', id: w.id, name: w.name, contextWas: w.context }),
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
        id: mark({ kind: 'group', id: g.id, name: g.name, contextWas: g.context }),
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
          id: mark({ kind: 'workstream', id: openWorkstream.id, name: openWorkstream.name, contextWas: openWorkstream.context }),
          ...this.workstreamDetail(state, openWorkstream, groupName, mark),
        }],
      }),
      ...(openGroup && {
        open_group: [{
          id: mark({ kind: 'group', id: openGroup.id, name: openGroup.name, contextWas: openGroup.context }),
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
    if (what === 'move_into_workstream') return this.moveIntoWorkstreams(wanted);
    if (what === 'rename_group') return this.renameGroup(wanted);
    if (what === 'describe_group') return wanted.things.map((thing) => this.describeGroup(thing, wanted));
    if (what === 'hide_group') return wanted.things.map((thing) => this.hideGroup(thing, wanted));
    return [refused(undefined, 'The app has no such thing to do.')];
  }

  takeBack(undo: unknown): string | null {
    return this.deps.found.revert(undo as Undo);
  }

  count(step: { do: string; things: readonly Named[]; to: Named | string | null }): number {
    if (step.do !== 'move_into_workstream' && step.do !== 'new_workstream') return Math.max(1, step.things.length);
    const state = this.deps.found.inspect();
    const targetId = step.do === 'move_into_workstream' && step.to && typeof step.to !== 'string' && step.to.kind === 'workstream'
      ? step.to.id
      : null;
    let total = 0;
    const seen = step.do === 'new_workstream' ? new Set<string>() : null;
    for (const thing of step.things) {
      const resolved = this.resolveMovable(state, thing, targetId);
      if ('why' in resolved) {
        total += 1;
        continue;
      }
      if (seen) {
        for (const item of resolved.items) {
          const key = item.kind === 'thread' ? `thread:${item.ref}` : `${item.kind}:${item.id}`;
          if (!seen.has(key)) {
            seen.add(key);
            total += 1;
          }
        }
      } else {
        total += Math.max(1, resolved.items.length);
      }
    }
    return Math.max(1, total);
  }

  isHidden(thing: { kind: string; id: string; within?: string }): boolean {
    const state = this.deps.found.inspect();
    const { hiddenGroups } = state;
    if (!hiddenGroups.size) return false;
    if (thing.kind === 'group') return hiddenGroups.has(thing.id) || state.groups.some((g) => g.id === thing.id && g.hidden);
    if (thing.kind === 'workstream' || thing.kind === 'dismissed') return isWorkstreamHidden(state, thing.id);
    if (thing.kind === 'place') return Boolean((thing.within && isWorkstreamHidden(state, thing.within)) || isPlaceHidden(state, thing.id));
    if (thing.kind === 'thread') return Boolean((thing.within && isWorkstreamHidden(state, thing.within)) || isThreadHidden(state, thing.id));
    if (thing.kind === 'task') return Boolean((thing.within && isWorkstreamHidden(state, thing.within)) || isTaskHidden(state, thing.id));
    if (thing.kind === 'card') {
      const card = this.deps.card(thing.id);
      if (!card) return false;
      const ref = this.deps.threadRefOf(card);
      if (ref && isThreadHidden(state, ref)) return true;
      if (state.work) {
        const ids = this.deps.tasksOn(card).map((item) => resolveTaskId(state.work!, item)).filter((id): id is string => id !== null);
        if (ids.some((id) => isTaskHidden(state, id))) return true;
      }
      return false;
    }
    return false;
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
    const visibleThreads = (share?.threads ?? []).filter((t) => !isThreadHidden(state, t.ref));
    const ownThreads = visibleThreads.filter((t) => t.own).sort((a, b) => b.movedAt - a.movedAt);
    const threads = (ownThreads.length ? ownThreads : visibleThreads.slice().sort((a, b) => b.movedAt - a.movedAt)).slice(0, AT_MOST.threads);
    const tasks = (share?.tasks ?? []).filter((t) => t.open && !isTaskHidden(state, t.id)).slice(0, AT_MOST.tasks);
    const pulls = (share?.pulls ?? []).slice(0, AT_MOST.pulls);
    const groupContext = state.groups.find((g) => g.id === w.groupId)?.context ?? null;
    return {
      name: short(w.name, 80),
      group: short(groupName.get(w.groupId) ?? '', 80),
      group_id: mark({ kind: 'group', id: w.groupId, name: groupName.get(w.groupId) ?? '', contextWas: groupContext }),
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

  private groupDetail(state: State, g: Pick<WorkGroup, 'id' | 'name' | 'context'>, visibleWorkstreams: readonly FoundWorkstream[], mark: Mark) {
    const looseThreads = [...state.heads]
      .filter(([ref, groupId]) => groupId === g.id && !isThreadHidden(state, ref))
      .flatMap(([ref]) => {
        const thread = state.work?.threads.get(ref);
        return thread && !thread.settled ? [thread] : [];
      })
      .sort((a, b) => b.movedAt - a.movedAt)
      .slice(0, AT_MOST.threads);
    const looseShare = state.loose.get(g.id);
    const looseTasks = (looseShare?.tasks ?? []).filter((t) => t.open && !isTaskHidden(state, t.id)).slice(0, AT_MOST.tasks);
    return {
      name: short(g.name, 80),
      ...(g.context && { context: short(g.context, 800) }),
      workstreams: visibleWorkstreams.filter((w) => w.groupId === g.id).map((w) => ({
        id: mark({ kind: 'workstream', id: w.id, name: w.name, contextWas: w.context }),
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
    const threads = (row?.share?.threads ?? []).filter((t) => t.own && t.place === placeId && !isThreadHidden(state, t.ref)).slice(0, AT_MOST.threads);
    const tasks = (row?.share?.tasks ?? []).filter((t) => t.open && t.place === placeId && !isTaskHidden(state, t.id)).slice(0, AT_MOST.tasks);
    return {
      name: short(p.name, 80),
      kind: p.kind,
      ...(p.part && { part: p.part.text ?? p.part.by }),
      ...(p.shared && { shared: true }),
      workstream: short(w.name, 80),
      workstream_id: mark({ kind: 'workstream', id: w.id, name: w.name, contextWas: w.context }),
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
      if (claimsHiddenWork(state, row.groupId, checked.context)) return refused(row.name, 'This text names work in a hidden group.');
      if (row.context === checked.context) return refused(thing.name, checked.context ? 'It already has this context.' : 'It has no context to clear.');
      const before = row.context;
      this.deps.found.change(row.id, { context: checked.context, ...(thing.contextWas !== undefined && { contextWas: thing.contextWas }) });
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
      const after = structuredClone(this.deps.found.inspect().kept.find(({ id }) => id === dismissed.id)?.given ?? null);
      this.deps.note('workstream_restore', `You asked to bring back ${dismissed.name}`, words.slice(0, 240), 'workstream', dismissed.id);
      return {
        text: 'Brought back', name: dismissed.name, to: workDoor(dismissed.id),
        undo: { kind: 'restore', id: dismissed.id, before, after } satisfies Undo,
      };
    });
  }

  // ---- Moving places, threads, tasks, cards and creating workstreams ----

  private moveIntoWorkstreams(wanted: Wanted): Outcome[] {
    const { things, to } = wanted;
    const limit = wanted.limit ?? MAINTENANCE_CHANGES_MAX;
    if (!to || to.kind !== 'workstream') return things.map((thing) => refused(thing.name, 'Pick a workstream to move it into.'));
    const state = this.deps.found.inspect();
    const target = this.visible(state).visibleWorkstreams.find(({ id }) => id === to.id);
    if (!target) return things.map((thing) => refused(thing.name, 'The target workstream is no longer in the list.'));
    let total = 0;
    for (const thing of things) {
      const resolved = this.resolveMovable(state, thing, target.id);
      if (!('why' in resolved)) total += resolved.items.length;
    }
    if (total > limit) {
      return things.map((thing) => refused(thing.name, `That would move ${total} items at once, which is more than allowed without asking again.`));
    }
    return things.map((thing) => this.moveIntoWorkstream(thing, wanted));
  }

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

  private newWorkstream({ things, to, text, words, limit }: Wanted): Outcome {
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
      const max = limit ?? MAINTENANCE_CHANGES_MAX;
      if (items.length > max) {
        return refused(checked.name, `That would move ${items.length} items at once, which is more than allowed without asking again.`);
      }
      const changed = this.deps.found.createWorkstream(checked.name, to ? { groupId: to.id } : {}, items);
      const madeId = changed.made!;
      const made = this.deps.found.inspect().kept.find(({ id }) => id === madeId)!;
      const after = {
        name: made.given?.name ?? made.name,
        group: made.given?.group ?? made.group,
        context: made.given?.context ?? null,
        pinned: Boolean(made.given?.pinned),
      };
      const moves: MovedItemRevert[] = rawMoves.map((move) => ({ ...move, targetId: madeId }));
      this.deps.note('workstream_create', `You asked to create workstream ${checked.name}`, words.slice(0, 240), 'workstream', madeId);
      return {
        text: 'Created workstream', name: checked.name, to: workDoor(madeId),
        undo: { kind: 'new_workstream', id: madeId, moves, after } satisfies Undo,
        made: { kind: 'workstream', id: madeId, name: checked.name, contextWas: null },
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
      if (holders.some(({ one }) => !visibleIds.has(one.id)) || (!holders[0].place.part && isPlaceHidden(state, holders[0].place.id))) {
        return { why: 'This repository or project is in a hidden group.' };
      }
      if (holders[0].place.part?.by === 'chosen' && holders[0].place.tasks?.some((id) => isTaskHidden(state, id))) {
        return { why: 'This repository or project is in a hidden group.' };
      }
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
      const isVisible = !isThreadHidden(state, thing.id)
        && (holders.length ? holders.every(({ one }) => visibleIds.has(one.id)) : looseGroup ? visibleGroupIds.has(looseGroup) : true);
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
      const isVisible = !isTaskHidden(state, task.id) && (holders.length ? holders.every(({ one }) => visibleIds.has(one.id)) : !hiddenLoose);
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
        if (isThreadHidden(state, ref) || holders.some(({ one }) => !visibleIds.has(one.id))) return { why: 'This thread is in a hidden group.' };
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
        if (taskIds.some((id) => isTaskHidden(state, id))) return { why: 'This card has a task in a hidden group.' };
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
      const nextState = this.deps.found.inspect();
      const stored = nextState.storedGroups.find(({ id }) => id === madeId);
      const after = {
        givenName: stored?.givenName ?? null,
        context: stored?.context ?? null,
        hidden: nextState.hiddenGroups.has(madeId),
      };
      this.deps.note('group_create', `You asked to create group ${checked.name}`, words.slice(0, 240), 'group', madeId);
      return {
        text: 'Created group', name: checked.name, to: groupDoor(madeId),
        undo: { kind: 'new_group', id: madeId, before, after } satisfies Undo,
        made: { kind: 'group', id: madeId, name: checked.name, contextWas: null },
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
      if (claimsHiddenWork(state, group.id, checked.context)) return refused(group.name, 'This text names work in a hidden group.');
      if (group.context === checked.context) return refused(thing.name, checked.context ? 'It already has this context.' : 'It has no context to clear.');
      const before = group.context;
      this.deps.found.changeGroup(group.id, { context: checked.context, ...(thing.contextWas !== undefined && { contextWas: thing.contextWas }) });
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
      const checked = checkName(text);
      if (!checked.ok) return refused(undefined, 'Say which hidden group to show.');
      const { name } = checked;
      if (!mentionsPhrase(name, words)) return refused(name, 'You did not name that group.');
      const state = this.deps.found.inspect();
      const hidden = state.groups.filter((g) => g.hidden);
      const matched = hidden.filter((g) => isSame(g.name, name) && mentionsPhrase(g.name, words));
      if (!matched.length) return refused(name, 'No hidden group has that name.');
      if (matched.length > 1) return refused(name, 'More than one hidden group matches that name.');
      const [group] = matched;
      if (hidden.some((other) => other.id !== group.id && mentionsPhrase(other.name, words) && mentionsPhrase(group.name, other.name))) {
        return refused(name, 'More than one hidden group matches that name.');
      }
      this.deps.found.changeGroup(group.id, { hidden: false });
      this.deps.note('group_show', `You asked to show group ${group.name}`, words.slice(0, 240), 'group', group.id);
      return {
        text: 'Shown group again', name: group.name, to: groupDoor(group.id),
        undo: { kind: 'group_hidden', id: group.id, before: true, after: false } satisfies Undo,
      };
    });
  }
}
