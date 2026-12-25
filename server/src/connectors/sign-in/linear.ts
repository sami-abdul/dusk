import { asRecord, ServiceError } from './http.js';
import {
  goesOn, IssueCollector, isNoSuchTool, MOST_MOVED, MOST_TASKS, namedPart, names, needList, needRecord, steadily,
  type AskTool, type IssueGroup, type SignedInIssue, type SignedInIssues, type SignedInPerson, type SignedInTask, type TaskLists, type TaskPlace,
} from './reading.js';
import { itemLink, type SignInService } from './services.js';
import { cleanDay, cleanId, cleanMoment, cleanText } from './text.js';

/**
 * Linear, read with a sign-in. A session gets one of two sets of tools: the newer one asks with
 * filters, the older one by state. Dusk asks the newer way first and falls back.
 */

const OPEN_STATES = ['triage', 'backlog', 'unstarted', 'started'];
/** The newer tools give at most 50 a page. The person's own issues are read whole up to 1,000, as with a key. */
const NEW_PAGE = 50;
const OLD_PAGE = 250;
const MOST_OWN = 1_000;
/** Of everyone's issues, the ones that changed last, as with a key. */
const TEAM_ISSUES = 100;

const SELECT = {
  id: true, identifier: true, title: true, url: true, updatedAt: true, dueDate: true, priority: true, status: true, statusType: true,
  assignee: { select: { id: true, name: true } },
  project: { select: { id: true, name: true } },
  team: { select: { id: true, key: true, name: true } },
  labels: { select: { name: true } },
};
/** The same with what an issue is part of, and its days. */
const SELECT_ALL = {
  ...SELECT, createdAt: true, startedAt: true, completedAt: true,
  parentIssue: { select: { id: true } }, projectMilestone: { select: { id: true, name: true } },
};

export async function linearPerson(ask: AskTool): Promise<SignedInPerson> {
  let user: Record<string, unknown>;
  let place: unknown;
  try {
    user = needRecord(needRecord(await ask('GetCurrentUser', { select: { id: true, name: true, displayName: true, organization: true } })).user);
    place = asRecord(user.organization)?.name;
  } catch (error) {
    if (!isNoSuchTool(error)) throw error;
    const answer = needRecord(await ask('get_user', { query: 'me' }));
    user = asRecord(answer.user) ?? answer;
    const workspace = await ask('get_workspace', {}).catch(() => null);
    place = (asRecord(asRecord(workspace)?.workspace) ?? asRecord(workspace))?.name;
  }
  const id = cleanId(user.id);
  if (!id) throw new ServiceError('unexpected');
  return { id, name: cleanText(user.name, 80) ?? cleanText(user.displayName, 80) ?? 'You', place: cleanText(place, 80), facts: {} };
}

const PRIORITIES = ['none', 'urgent', 'high', 'medium', 'low'] as const;

/** A priority as a number, as a name, or as both together. */
function priority(raw: unknown): SignedInIssue['priority'] {
  const record = asRecord(raw);
  const value = record ? record.value ?? record.name : raw;
  if (typeof value === 'number') return PRIORITIES[value] ?? 'none';
  const name = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return PRIORITIES.find((known) => known === name) ?? 'none';
}

function group(raw: unknown, id: unknown, key?: string): IssueGroup | null {
  const record = asRecord(raw);
  const name = cleanText(record?.name ?? raw, 200);
  if (!name) return null;
  const groupKey = cleanText(record?.key, 40) ?? key;
  return { id: cleanId(record?.id ?? id) ?? name, name, ...(groupKey ? { key: groupKey } : {}) };
}

/** An issue's ID. The older tools keep it in `uuid`, and the key in `id`. */
const issueId = (row: Record<string, unknown> | null) => cleanId(row?.uuid ?? row?.id);
const issueKey = (row: Record<string, unknown> | null) => cleanId(row?.identifier ?? row?.id);

/** One issue from either set of tools. `asked` is the kind of state that list was asked for, when it was asked for one. */
function readIssue(row: Record<string, unknown>, id: string, service: SignInService, me: string, mine: boolean, asked: string | null): SignedInIssue | null {
  const key = cleanText(row.identifier ?? (row.uuid ? row.id : null), 40);
  const title = cleanText(row.title);
  const stateName = cleanText(row.status, 80);
  const stateType = cleanText(row.statusType, 40) ?? asked;
  const updatedAt = cleanMoment(row.updatedAt);
  const due = cleanDay(row.dueDate);
  if (!key || !title || !stateName || !stateType || !updatedAt || due === undefined) return null;
  const assignee = asRecord(row.assignee);
  const assigneeId = cleanId(assignee?.id ?? row.assigneeId);
  const assigneeName = cleanText(assignee?.name ?? row.assignee, 80);
  return {
    id, key, title, stateName, stateType, updatedAt, due, assigneeName,
    url: itemLink(row.url, service),
    stateColor: null,
    priority: priority(row.priority),
    mine: mine || assigneeId === me,
    assigned: mine || Boolean(assigneeId ?? assigneeName),
    labels: names(row.labels),
    team: group(row.team, row.teamId, /^([A-Za-z0-9]+)-\d+$/.exec(key)?.[1]),
    project: group(row.project, row.projectId),
    parent: cleanId(asRecord(row.parentIssue)?.id),
    milestone: namedPart(row.projectMilestone),
    createdAt: cleanMoment(row.createdAt), startedAt: cleanMoment(row.startedAt),
    doneAt: stateType === 'completed' ? cleanMoment(row.completedAt) : null,
  };
}

export async function linearIssues(ask: AskTool, service: SignInService, me: string): Promise<SignedInIssues> {
  const found = new IssueCollector();
  const add = (raw: unknown, mine: boolean, asked: string | null = null) => {
    const row = asRecord(raw);
    const id = issueId(row);
    found.add(id, issueKey(row), row && id ? readIssue(row, id, service, me, mine, asked) : null, mine);
  };

  let select: Record<string, unknown> = SELECT_ALL;
  /** Linear turns a request down that names a field it does not know. The issues themselves matter more than those. */
  const listIssues = async (args: Record<string, unknown>) => {
    try {
      return await ask('ListIssues', { ...args, select });
    } catch (error) {
      if (select === SELECT || !(error instanceof ServiceError) || error.problem !== 'tool_failed') throw error;
      select = SELECT;
      return ask('ListIssues', { ...args, select });
    }
  };
  const newer = async (mine: boolean, most: number) => {
    const filter = { statusType: { $is: OPEN_STATES }, ...(mine ? { assignee: { $is: 'current' } } : {}) };
    for (let read = 0; ;) {
      // Each page starts on the last row of the one before. When no known row is there again, the list
      // moved meanwhile and an issue may have slipped between the two pages.
      const skip = Math.max(0, read - 1);
      const answer = needRecord(await listIssues({ view: { type: 'All' }, filter, orderBy: 'updatedAt', orderDirection: 'DESC', limit: NEW_PAGE, skip }));
      const rows = needList(answer.issues);
      const first = asRecord(rows[0]);
      const [id, key] = [issueId(first), issueKey(first)];
      if (mine && skip > 0 && !found.has(id, key)) found.cutShort = true;
      // Without a name that row is still the last one of the page before, so it is not counted twice.
      rows.slice(skip > 0 && !id && !key ? 1 : 0).forEach((row) => add(row, mine));
      const before = read;
      read = skip + rows.length;
      const page = asRecord(answer.page);
      const total = [page?.totalCount, answer.totalCount].find((one) => typeof one === 'number');
      const said = typeof page?.hasMore === 'boolean' ? page.hasMore : total === undefined ? null : read < total;
      if (!(said ?? read > before)) return;
      if (read + 1 >= most) {
        if (mine && said) throw new ServiceError('too_many');
        if (mine) found.cutShort = true;
        return;
      }
      if (read <= before) throw new ServiceError('unexpected');
    }
  };

  const older = async (mine: boolean, most: number) => {
    let read = 0;
    for (const state of OPEN_STATES) {
      let cursor: string | null = null;
      do {
        const answer: Record<string, unknown> = needRecord(await ask('list_issues', {
          ...(mine ? { assignee: 'me' } : {}), state, limit: mine ? OLD_PAGE : TEAM_ISSUES / 2, orderBy: 'updatedAt', ...(cursor ? { cursor } : {}),
        }));
        const rows = needList(answer.issues);
        rows.forEach((row) => add(row, mine, state));
        read += rows.length;
        const next: string | null = typeof answer.cursor === 'string' ? answer.cursor : null;
        if (!mine || !goesOn(answer.hasNextPage, rows.length, OLD_PAGE, next)) break;
        if (read >= most || !next || next === cursor || rows.length === 0) {
          if (answer.hasNextPage === true) throw new ServiceError(read >= most ? 'too_many' : 'unexpected');
          // It may have been the last page after all, so what came is good.
          found.cutShort = true;
          break;
        }
        cursor = next;
      } while (cursor);
    }
  };

  let list = newer;
  try {
    await newer(true, MOST_OWN);
  } catch (error) {
    if (!isNoSuchTool(error)) throw error;
    list = older;
    await older(true, MOST_OWN);
  }
  found.endList();
  await list(false, TEAM_ISSUES);
  found.endList();
  return found.done();
}

/**
 * Every issue of a project, the done and the archived ones too. Only the newer tools say for sure that those are among
 * them. For a session with the older ones nothing can be counted.
 */
export function linearTasks(ask: AskTool, service: SignInService): TaskLists {
  type Row = Record<string, unknown>;
  /** Whether Linear's ListIssues accepts `trashed` in `select`. Turns false if Linear refuses that field alone. */
  let withTrashed = true;
  const listWithSelect = async (args: Row, select: Row) => {
    try {
      return await ask('ListIssues', { view: { type: 'All' }, select, ...args });
    } catch (error) {
      if (!select.trashed || !(error instanceof ServiceError) || error.problem !== 'tool_failed') throw error;
      const { trashed: _trashed, ...plain } = select;
      const fallback = await ask('ListIssues', { view: { type: 'All' }, select: plain, ...args });
      withTrashed = false;
      return fallback;
    }
  };
  const rowsOf = (
    args: Row, most: number,
    { isEnough = () => false, select, giveUp = false }: { isEnough?: (row: Row) => boolean; select?: Row; giveUp?: boolean } = {},
  ) => steadily(async (moved) => {
    const rows = new Map<string, Row>();
    for (let read = 0; ;) {
      // Each page starts on the last row of the one before, as with the open ones.
      const skip = Math.max(0, read - 1);
      const wanted = select ?? (withTrashed ? { ...SELECT_ALL, archivedAt: true, trashed: true } : { ...SELECT_ALL, archivedAt: true });
      const answer = needRecord(await listWithSelect({ limit: NEW_PAGE, skip, ...args }, wanted));
      const page = needList(answer.issues).map(asRecord);
      // Not even the last known row is there any more, so the list got shorter.
      if (skip > 0 && !page.length) return moved();
      const before = rows.size;
      for (const [at, row] of page.entries()) {
        const id = issueId(row);
        if (!row || !id) return null;
        if (at === 0 && skip > 0 && !rows.has(id)) return moved();
        rows.set(id, row);
      }
      if (page.some((row) => isEnough(row!))) break;
      const said = asRecord(answer.page)?.hasMore;
      if (!(typeof said === 'boolean' ? said : rows.size > before)) break;
      if (rows.size >= most) return null;
      if (rows.size === before) throw new ServiceError('unexpected');
      read = skip + page.length;
    }
    return [...rows.values()];
  }, giveUp ? () => null : undefined);
  const task = (row: Row): SignedInTask | null => {
    const issue = readIssue(row, issueId(row)!, service, '', false, null);
    return issue && (issue.project ?? issue.team) ? { ...issue, archived: Boolean(row.archivedAt) } : null;
  };
  const isIn = (place: TaskPlace, { project, team }: SignedInIssue) => ('project' in place ? project?.id === place.project : !project && team?.id === place.team);

  return {
    async all(place) {
      const filter = 'project' in place ? { project: { $is: place.project } } : { team: { $is: place.team }, project: { $is: 'missing' } };
      const rows = await rowsOf({ filter, archiveMode: 'all', orderBy: 'createdAt', orderDirection: 'ASC' }, MOST_TASKS);
      if (!rows) return null;
      // When Linear did not say `trashed` on each row, read this place's trash IDs so deleted issues are never counted as archived.
      let trashedIds: Set<string> | null = null;
      if (rows.length && (!withTrashed || rows.some((row) => typeof row.trashed !== 'boolean'))) {
        const trash = await rowsOf({ filter, archiveMode: 'trashed', orderBy: 'createdAt', orderDirection: 'ASC' }, MOST_TASKS, { select: { id: true } });
        if (!trash) return null;
        trashedIds = new Set(trash.flatMap((row) => issueId(row) ?? []));
      }
      const kept = rows.filter((row) => row.trashed !== true && !trashedIds?.has(issueId(row) ?? ''));
      const tasks = kept.flatMap((row) => task(row) ?? []);
      return tasks.length === kept.length && tasks.length <= MOST_TASKS && tasks.every((one) => isIn(place, one)) ? tasks : null;
    },
    async moved(since) {
      const newestFirst = { orderBy: 'updatedAt', orderDirection: 'DESC' };
      const momentOf = (row: Row | undefined) => cleanMoment(row?.updatedAt);
      if (!since) {
        const [row] = needList(needRecord(await ask('ListIssues', { view: { type: 'All' }, select: { id: true, updatedAt: true }, archiveMode: 'all', limit: 1, skip: 0, ...newestFirst })).issues);
        return { tasks: [], gone: [], odd: [], newest: momentOf(asRecord(row) ?? undefined) };
      }
      const rows = await rowsOf({ archiveMode: 'all', ...newestFirst }, MOST_MOVED, { isEnough: (row) => (momentOf(row) ?? since) < since, giveUp: true });
      if (!rows) return null;
      // Page through the trash back to `since` (at least the first page) so deleted issues are dropped even when many were deleted.
      const trash = await rowsOf({ archiveMode: 'trashed', ...newestFirst }, MOST_MOVED, {
        select: { id: true, updatedAt: true }, isEnough: (row) => (momentOf(row) ?? since) < since, giveUp: true,
      });
      if (!trash) return null;
      const trashedIds = new Set(trash.flatMap((row) => issueId(row) ?? []));
      const recent = rows.filter((row) => (momentOf(row) ?? since) >= since);
      const deleted = recent.filter((row) => row.trashed === true);
      const here = recent.filter((row) => row.trashed !== true && !trashedIds.has(issueId(row) ?? ''));
      const odd = here.filter((row) => !task(row)).map((row): TaskPlace | null => {
        const [project, team] = [group(row.project, row.projectId), group(row.team, row.teamId)];
        return project ? { project: project.id } : team ? { team: team.id } : null;
      });
      return {
        tasks: here.flatMap((row) => task(row) ?? []), odd, newest: momentOf(rows[0]),
        gone: [...new Set([...trashedIds, ...deleted.flatMap((row) => issueId(row) ?? [])])],
      };
    },
  };
}
