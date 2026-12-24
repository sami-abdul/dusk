import { asRecord, ServiceError } from './http.js';
import {
  goesOn, IssueCollector, isNoSuchTool, names, needList, needRecord,
  type AskTool, type IssueGroup, type SignedInIssue, type SignedInIssues, type SignedInPerson,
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
  };
}

export async function linearIssues(ask: AskTool, service: SignInService, me: string): Promise<SignedInIssues> {
  const found = new IssueCollector();
  const add = (raw: unknown, mine: boolean, asked: string | null = null) => {
    const row = asRecord(raw);
    const id = issueId(row);
    found.add(id, issueKey(row), row && id ? readIssue(row, id, service, me, mine, asked) : null, mine);
  };

  const newer = async (mine: boolean, most: number) => {
    const filter = { statusType: { $is: OPEN_STATES }, ...(mine ? { assignee: { $is: 'current' } } : {}) };
    for (let read = 0; ;) {
      // Each page starts on the last row of the one before. When no known row is there again, the list
      // moved meanwhile and an issue may have slipped between the two pages.
      const skip = Math.max(0, read - 1);
      const answer = needRecord(await ask('ListIssues', {
        view: { type: 'All' }, filter, orderBy: 'updatedAt', orderDirection: 'DESC', limit: NEW_PAGE, skip, select: SELECT,
      }));
      const rows = needList(answer.issues);
      const first = asRecord(rows[0]);
      const again = skip > 0 ? issueId(first) ?? issueKey(first) : null;
      if (mine && skip > 0 && !found.has(again)) found.incomplete = true;
      // Without a name that row is still the last one of the page before, so it is not counted twice.
      rows.slice(skip > 0 && !again ? 1 : 0).forEach((row) => add(row, mine));
      const before = read;
      read = skip + rows.length;
      const page = asRecord(answer.page);
      const total = [page?.totalCount, answer.totalCount].find((one) => typeof one === 'number');
      const said = typeof page?.hasMore === 'boolean' ? page.hasMore : total === undefined ? null : read < total;
      if (!(said ?? read > before)) return;
      if (read + 1 >= most) {
        if (mine && said) throw new ServiceError('too_many');
        if (mine) found.incomplete = true;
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
          found.incomplete = true;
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
