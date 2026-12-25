import { asRecord, ServiceError } from './http.js';
import {
  goesOn, IssueCollector, MOST_MOVED, MOST_TASKS, namedPart, names, needList, needRecord, steadily, unlessRefused,
  type AskTool, type IssueGroup, type NamedPart, type SignedInIssue, type SignedInIssues, type SignedInPerson, type SignedInTask, type TaskLists, type TaskPlace,
} from './reading.js';
import { cleanDay, cleanId, cleanMoment, cleanText } from './text.js';

/** Plane, read with a sign-in. A session belongs to the one workspace the person picked on Plane's page. */

const PAGE = 100;
/** The person's own work items are read whole up to 1,000, as with a key. */
const MOST_OWN_PAGES = 10;
/** Of everyone's open work items, the ones that changed last. */
const TEAM_PAGES = 3;
const OPEN = 'stateGroup IN openStates()';
const FIELDS = 'id,name,sequence_id,priority,target_date,updated_at,state,project,assignees,labels,parent,created_at,completed_at';
const EXPAND = 'state,project,assignees,labels';
const APP = 'https://app.plane.so';

export async function planePerson(ask: AskTool): Promise<SignedInPerson> {
  const me = needRecord(await ask('member', { action: 'me' }));
  const workspace = needRecord(await ask('workspace', { action: 'retrieve' }));
  const id = cleanId(me.id);
  const slug = cleanId(workspace.slug);
  if (!id || !slug) throw new ServiceError('unexpected');
  const shown = cleanText(me.display_name, 80);
  const full = cleanText([me.first_name, me.last_name].filter((part) => typeof part === 'string').join(' '), 80);
  return {
    id,
    name: full ?? shown ?? 'You',
    place: cleanText(workspace.name, 80) ?? slug,
    facts: { workspace: slug, ...(shown ?? full ? { me: (shown ?? full)! } : {}) },
  };
}

const PRIORITIES = ['urgent', 'high', 'medium', 'low'] as const;

function personName(raw: unknown): string | null {
  const person = asRecord(raw);
  return cleanText(person?.display_name, 80) ?? cleanText([person?.first_name, person?.last_name].filter((part) => typeof part === 'string').join(' '), 80);
}

/** A work item's key, such as WEB-12, when its project and its number came. */
function itemKey(row: Record<string, unknown> | null): string | null {
  const identifier = cleanText(asRecord(row?.project)?.identifier, 40);
  const number = cleanId(row?.sequence_id);
  return identifier && number ? `${identifier}-${number}` : null;
}

function readItem(row: Record<string, unknown>, id: string, facts: Record<string, string>, me: string, mine: boolean): SignedInIssue | null {
  const projectRow = asRecord(row.project);
  const projectId = cleanId(projectRow?.id);
  const projectName = cleanText(projectRow?.name, 200);
  const identifier = cleanText(projectRow?.identifier, 40);
  const key = itemKey(row);
  const title = cleanText(row.name);
  const updatedAt = cleanMoment(row.updated_at);
  const due = cleanDay(row.target_date);
  if (!projectId || !projectName || !identifier || !key || !title || !updatedAt || due === undefined || !facts.workspace) return null;
  const state = asRecord(row.state);
  const people = Array.isArray(row.assignees) ? row.assignees : [];
  // Each is an ID, or the person when Plane fills them in.
  const isMe = (raw: unknown) => (asRecord(raw)?.id ?? raw) === me;
  const isMine = mine || people.some(isMe);
  const assignees = people.map((raw) => personName(raw) ?? (isMe(raw) ? facts.me ?? null : null)).filter((name): name is string => name !== null);
  const project: IssueGroup = { id: projectId, name: projectName, identifier };
  const stateType = cleanText(state?.group, 40) ?? 'started';
  return {
    id, key, title, due, updatedAt, project, stateType,
    parent: cleanId(asRecord(row.parent)?.id ?? row.parent),
    // Plane does not say when work began, only when somebody planned to begin.
    createdAt: cleanMoment(row.created_at), startedAt: null,
    doneAt: stateType === 'completed' ? cleanMoment(row.completed_at) : null,
    url: `${APP}/${encodeURIComponent(facts.workspace)}/projects/${encodeURIComponent(projectId)}/issues/${encodeURIComponent(id)}`,
    stateName: cleanText(state?.name, 80) ?? 'Open',
    stateColor: cleanText(state?.color, 40),
    priority: PRIORITIES.find((known) => known === row.priority) ?? 'none',
    mine: isMine,
    assigned: isMine || people.length > 0,
    assigneeName: assignees.length ? assignees.join(', ') : isMine ? facts.me ?? null : null,
    labels: names(row.labels),
    team: null,
  };
}

export async function planeIssues(ask: AskTool, me: string, facts: Record<string, string>): Promise<SignedInIssues> {
  const found = new IssueCollector();
  const list = async (mine: boolean, pages: number) => {
    let cursor: string | null = null;
    let read = 0;
    let total: unknown;
    for (let page = 1; ; page++) {
      const answer: Record<string, unknown> = needRecord(await ask('workitem', {
        action: 'list', pql: mine ? `assignee = currentUser() AND ${OPEN}` : OPEN,
        per_page: PAGE, order_by: '-updated_at', fields: FIELDS, expand: EXPAND, ...(cursor ? { cursor } : {}),
      }));
      const rows = needList(answer.results);
      for (const raw of rows) {
        const row = asRecord(raw);
        const id = cleanId(row?.id);
        const group = asRecord(row?.state)?.group;
        // Asked for open ones only. One that is finished is left out, as with a key.
        if (group === 'completed' || group === 'cancelled') continue;
        found.add(id, itemKey(row), row && id ? readItem(row, id, facts, me, mine) : null, mine);
      }
      // Pages are cut by position. When the count changed between two of them, one may have slipped through.
      if (mine && page > 1 && answer.total_count !== total) found.cutShort = true;
      read += rows.length;
      total = answer.total_count;
      const next: string | null = typeof answer.next_cursor === 'string' ? answer.next_cursor : null;
      // The count shows that some are left also when nothing else says so.
      const isShort = typeof answer.next_page_results !== 'boolean' && typeof total === 'number' && read < total;
      if (!isShort && !goesOn(answer.next_page_results, rows.length, PAGE, next)) return;
      if (page >= pages) {
        if (mine && answer.next_page_results === true) throw new ServiceError('too_many');
        if (mine) found.cutShort = true;
        return;
      }
      if (!next || next === cursor || rows.length === 0) {
        if (answer.next_page_results === true) throw new ServiceError('unexpected');
        // It may have been the last page after all, so what came is good.
        if (mine) found.cutShort = true;
        return;
      }
      cursor = next;
    }
  };
  await list(true, MOST_OWN_PAGES);
  found.endList();
  await list(false, TEAM_PAGES);
  found.endList();
  return found.done();
}

/** Every work item of a project, the done and the archived ones too. */
export function planeTasks(ask: AskTool, facts: Record<string, string>): TaskLists {
  type Row = Record<string, unknown>;
  const rowsOf = (
    tool: string, args: Row,
    { most = MOST_TASKS, size = PAGE, isEnough = () => false, giveUp = false }: { most?: number; size?: number; isEnough?: (row: Row) => boolean; giveUp?: boolean } = {},
  ) => steadily(async (moved) => {
    const rows = new Map<string, Row>();
    let cursor: string | null = null;
    let total: unknown;
    for (let page = 1; ; page++) {
      const answer: Row = needRecord(await ask(tool, { per_page: size, ...args, ...(cursor ? { cursor } : {}) }));
      const came = needList(answer.results);
      // Pages are cut by position, as with the open ones.
      if (page > 1 && answer.total_count !== total) return moved();
      total = answer.total_count;
      const before = rows.size;
      for (const raw of came) {
        const row = asRecord(raw);
        const id = cleanId(row?.id);
        if (!row || !id) return null;
        rows.set(id, row);
      }
      if (came.some((raw) => isEnough(asRecord(raw)!))) return [...rows.values()];
      const next: string | null = typeof answer.next_cursor === 'string' ? answer.next_cursor : null;
      const isShort = typeof total === 'number' && rows.size < total;
      if (!goesOn(answer.next_page_results, came.length, size, next)) return isShort ? moved() : [...rows.values()];
      if (rows.size >= most) return null;
      if (!next || next === cursor || rows.size === before) throw new ServiceError('unexpected');
      cursor = next;
    }
  }, giveUp ? () => null : undefined);
  const task = (row: Row, archived: boolean): SignedInTask | null => {
    // Plane says so when an item has no state any more. One whose state came odd may be done.
    if (row.state !== null && !cleanText(asRecord(row.state)?.group)) return null;
    const issue = readItem(row, cleanId(row.id)!, facts, '', false);
    return issue && { ...issue, archived };
  };
  const listed = { fields: FIELDS, expand: EXPAND };
  /** The module of each item of a project. An item does not say it itself, and a module does not name its archived ones. */
  const modulesOf = async (project: string, archivedCount: number): Promise<Map<string, NamedPart> | null> => {
    const modules = await rowsOf('module', { action: 'list', project_id: project });
    if (!modules?.length) return modules && new Map();
    const only = { project_id: project, fields: 'id' };
    const archived = (pql: string) => rowsOf('workitem', { action: 'list_archived', pql, ...only });
    let someArchived: Row[] | null = archivedCount > 0 ? await archived('module IS NOT NULL') : [];
    // A server that ignores `pql` on `list_archived` sends every archived item for both IS NOT NULL and IS NULL.
    if (someArchived && archivedCount > 0 && someArchived.length === archivedCount) {
      const noneArchived = await archived('module IS NULL');
      if (!noneArchived || noneArchived.length > 0) someArchived = [];
    }
    const someIds = new Set((someArchived ?? []).map(({ id }) => String(id)));
    const of = new Map<string, NamedPart>();
    for (const row of modules) {
      const module = namedPart(row);
      const items = module && (row.total_issues === 0 ? [] : await rowsOf('module', { action: 'list_workitems', module_id: module.id, ...only }));
      const old = module && someArchived?.length ? await archived(`module = "${module.id}"`) : someArchived;
      if (!module || !items || !old) return null;
      const matchingOld = old.every(({ id }) => someIds.has(String(id))) ? old : [];
      for (const { id } of [...items, ...matchingOld]) if (!of.has(String(id))) of.set(String(id), module);
    }
    return of;
  };
  /** How many items each project has now. Without that a deleted one is only missed at the next whole read. */
  const countsOf = async (): Promise<Map<string, number> | undefined> => {
    const counted = await unlessRefused(ask('workitem', { action: 'count', group_by: 'project_id' }));
    const groups = asRecord(asRecord(counted)?.grouped_counts);
    return groups ? new Map(Object.entries(groups).flatMap(([id, group]) => {
      const count = asRecord(group)?.count;
      return typeof count === 'number' ? [[id, count] as const] : [];
    })) : undefined;
  };

  return {
    async all(place) {
      if (!('project' in place)) return null;
      const tasks: SignedInTask[] = [];
      for (const [action, archived] of [['list', false], ['list_archived', true]] as const) {
        const rows = await rowsOf('workitem', { action, project_id: place.project, order_by: 'created_at', ...listed });
        for (const row of rows ?? [null]) {
          const one = row && task(row, archived);
          if (one?.project?.id !== place.project) return null;
          tasks.push(one!);
        }
      }
      if (tasks.length > MOST_TASKS) return null;
      // They only sort what is counted, so a project that does not give them is counted all the same.
      const modules = await unlessRefused(modulesOf(place.project, tasks.filter(({ archived }) => archived).length).catch((error: unknown) => {
        if (error instanceof ServiceError && error.problem === 'forbidden') return new Map<string, NamedPart>();
        throw error;
      }));
      // When they only did not come this time, the module is left out, and what was known of it stays.
      return tasks.map((one) => ({ ...one, milestone: modules ? modules.get(one.id) ?? null : undefined }));
    },
    async moved(since) {
      const newestFirst = { action: 'list', order_by: '-updated_at', ...listed };
      const momentOf = (row: Row | null) => cleanMoment(row?.updated_at);
      if (!since) {
        const [row] = needList(needRecord(await ask('workitem', { ...newestFirst, per_page: 1 })).results);
        return { tasks: [], gone: [], odd: [], newest: momentOf(asRecord(row)), counts: await countsOf() };
      }
      const rows = await rowsOf('workitem', newestFirst, { most: MOST_MOVED, size: PAGE, isEnough: (row) => (momentOf(row) ?? since) < since, giveUp: true });
      if (!rows) return null;
      const recent = rows.filter((row) => (momentOf(row) ?? since) >= since);
      const odd = recent.filter((row) => !task(row, false)).map((row): TaskPlace | null => {
        const project = cleanId(asRecord(row.project)?.id ?? row.project);
        return project ? { project } : null;
      });
      return { tasks: recent.flatMap((row) => task(row, false) ?? []), odd, gone: [], newest: momentOf(rows[0] ?? null), counts: await countsOf() };
    },
  };
}
