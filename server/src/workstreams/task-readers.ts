import { isEntity, isText } from '../collectors/tracker-answers.js';
import { TrackerAccessChangedError } from '../collectors/tracker-credentials.js';
import { MOST_MOVED, MOST_TASKS, ServiceError, type SignedInTask, type TaskLists, type TaskPlace } from '../connectors/sign-in/index.js';
import { cleanMoment } from '../connectors/sign-in/text.js';
import { list } from '../linked-accounts/ask.js';
import type { Tracker } from '../types.js';
import {
  isLinearIssue, isOpen, LINEAR_FIELDS, linearPage, linearRow, signedInRow, TrackerReadError,
  type Connection, type LinearIssue, type linearAsk, type PlaneProjectTasks, type PlaneTask,
} from './sources.js';
import { AccountGoneError, SectionRefusedError, type PlacedTask, type TaskReader } from './whole.js';

/*
 * How every task of a project is read, in each of the four ways that Linear and Plane can be connected. The places are
 * those of the rows on the board: a project or a team in Linear, a project or a module in Plane.
 */

/** Failures that are about the one project asked for, and not the account or a service that is down. */
const OF_ONE_PROJECT = new Set([
  'tool_failed', 'forbidden', 'unexpected',
  'linear_query_failed', 'linear_malformed', 'pagination_stalled',
  'plane_route_missing', 'plane_malformed', 'plane_page_limit', 'plane_list_moved', 'plane_modules_unavailable',
]);

/** A failure as the board knows it too, or that another account is connected by now. */
function failure(error: unknown): unknown {
  if (error instanceof TrackerAccessChangedError || (error instanceof ServiceError && error.problem === 'gone')) return new AccountGoneError();
  return error instanceof ServiceError ? new TrackerReadError('The signed-in tracker could not be read', error.problem, undefined, error.waitMs) : error;
}

/** Whether only what was asked for did not come. A service that is down, silent or rate-limiting rests once for all projects. */
function isOfOneProject(error: unknown): boolean {
  if (error instanceof SectionRefusedError) return true;
  if (!(error instanceof TrackerReadError) || error.retryAfterMs) return false;
  if (error.status !== undefined) return error.status === 400 || error.status === 403 || error.status === 404;
  return OF_ONE_PROJECT.has(error.code);
}

/** The same reader, and what fails says what it is about. */
const sayingWhy = (reader: TaskReader): TaskReader => ({
  sectionOf: reader.sectionOf,
  all: (section) => reader.all(section).catch((error: unknown) => {
    const known = failure(error);
    throw isOfOneProject(known) ? new SectionRefusedError() : known;
  }),
  changes: (since) => reader.changes(since).catch((error: unknown) => { throw failure(error); }),
});

/** A task can be archived that nobody finished, or that has no state any more. That is no work any more, and none that was done. */
const isLeftOut = ({ archived, task }: PlacedTask) => archived && isOpen(task.stateGroup);

type TaskRow = LinearIssue & { archivedAt?: unknown; trashed?: unknown };
/** What it says of a task is kept as the board has it. `labels` are the first ones only, and nothing is asked for the rest. */
const TASKS = `
  query Tasks($first: Int, $after: String, $orderBy: PaginationOrderBy, $filter: IssueFilter) {
    issues(first: $first, after: $after, orderBy: $orderBy, filter: $filter, includeArchived: true) {
      nodes {
        ${LINEAR_FIELDS}
        archivedAt trashed
        team { id key name }
        project { id name }
        labels(first: 15) { nodes { id name } }
      }
      pageInfo { hasNextPage endCursor }
    }
  }`;
const PAGE = 100;

/** Linear with a key. `open` has the IDs of all open issues, when the board has every one. */
export function linearTasks(ask: ReturnType<typeof linearAsk>, open: ReadonlySet<string> | undefined): TaskReader {
  const page = async (variables: Record<string, unknown>) => linearPage((await ask<{ issues?: Connection<TaskRow> }>(TASKS, variables)).issues);
  /** All rows of a list, or null when they are more than `most`, or when one does not even say which it is. */
  async function rowsOf(orderBy: string, filter: Record<string, unknown>, most: number): Promise<TaskRow[] | null> {
    const rows = new Map<string, TaskRow>();
    for (let after: string | null = null; ;) {
      const { nodes, more, next } = await page({ first: PAGE, after, orderBy, filter });
      const before = rows.size;
      if (!nodes.every((row) => isText(row?.id))) return null;
      for (const row of nodes) rows.set(row.id, row);
      if (!more) return [...rows.values()];
      if (rows.size >= most) return null;
      if (!next || rows.size === before) throw new TrackerReadError('Pagination did not advance', 'pagination_stalled');
      after = next;
    }
  }
  /** Where a task is. Null when Linear could not say it. */
  const placeOf = ({ project, team }: TaskRow): string | null => {
    if (project != null) return isEntity(project) ? `linear:linearProjects:${project.id}` : null;
    return isEntity(team) ? `linear:linearTeams:${team.id}` : null;
  };
  const placed = (row: TaskRow): PlacedTask | null => {
    const place = placeOf(row);
    const labels = list(row.labels?.nodes).filter(isEntity).map(({ name }) => name);
    return place && isLinearIssue(row) ? { task: linearRow(row, labels), places: [place], section: place, archived: Boolean(row.archivedAt) } : null;
  };
  const isDeleted = ({ trashed }: TaskRow) => trashed === true;

  return sayingWhy({
    sectionOf: (place) => (/^linear:linear(?:Projects|Teams):./.test(place) ? place : null),
    async all(section) {
      const [, scope, id] = /^linear:(\w+):(.+)$/.exec(section)!;
      const filter = scope === 'linearProjects' ? { project: { id: { eq: id } } } : { team: { id: { eq: id } }, project: { null: true } };
      const rows = (await rowsOf('createdAt', filter, MOST_TASKS))?.filter((row) => !isDeleted(row));
      const tasks = rows?.flatMap((row) => placed(row) ?? []);
      return tasks?.length === rows?.length && tasks?.every((one) => one.section === section) ? tasks.filter((one) => !isLeftOut(one)) : null;
    },
    async changes(since) {
      if (!since) return { tasks: [], gone: [], odd: [], newest: cleanMoment((await page({ first: 1, orderBy: 'updatedAt' })).nodes[0]?.updatedAt) };
      const rows = await rowsOf('updatedAt', { updatedAt: { gte: since } }, MOST_MOVED);
      if (!rows) return null;
      const here = rows.filter((row) => !isDeleted(row));
      const tasks = here.flatMap((row) => placed(row) ?? []);
      return {
        tasks: tasks.filter((one) => !isLeftOut(one)),
        gone: [...rows.filter(isDeleted), ...tasks.filter(isLeftOut).map(({ task }) => task)].map(({ id }) => id),
        odd: here.filter((row) => !placed(row)).map(placeOf),
        newest: cleanMoment(rows[0]?.updatedAt), open,
      };
    },
  });
}

/**
 * Plane with a key. The board has every task of a project that is not archived anyway, so only the archived ones are
 * asked for. `projects` are those that came whole in the board's last read.
 */
export function planeTasks(projects: ReadonlyMap<string, PlaneProjectTasks>): TaskReader {
  /** A module is a place of its own. Its project has only what is in none. */
  const placed = (section: string, archived: boolean) => ({ issue, modules }: PlaneTask): PlacedTask => ({
    task: issue, section, archived, places: modules.length ? modules.map(({ id }) => `plane:planeModules:${id}`) : [`plane:planeProjects:${section}`],
  });
  return sayingWhy({
    sectionOf(place) {
      const [, scope, id] = /^plane:(planeProjects|planeModules):(.+)$/.exec(place) ?? [];
      return (scope === 'planeProjects' ? id : [...projects].find(([, { modules }]) => modules.has(id))?.[0]) ?? null;
    },
    async all(section) {
      const project = projects.get(section);
      if (!project) throw new SectionRefusedError();
      const { live } = project;
      const archived = live && live.length <= MOST_TASKS ? await project.archived() : null;
      const tasks = live && archived && [...live.map(placed(section, false)), ...archived.map(placed(section, true)).filter((one) => !isLeftOut(one))];
      return tasks && tasks.length <= MOST_TASKS ? tasks : null;
    },
    async changes() {
      return {
        tasks: [...projects].flatMap(([id, { live }]) => live?.map(placed(id, false)) ?? []), gone: [],
        odd: [...projects].filter(([, { live }]) => !live).map(([id]) => id),
        // They all come each time, so it does not matter since when.
        newest: new Date(0).toISOString(),
        counts: (section) => projects.get(section)?.live?.length,
      };
    },
  });
}

/** Either tracker with a browser sign-in. The board has no modules of Plane then, so a project's place has all of its tasks. */
export function signedInTasks(tracker: Tracker, lists: TaskLists): TaskReader {
  const nameOf = (place: TaskPlace) => ('project' in place ? `${tracker}:${tracker}Projects:${place.project}` : `linear:linearTeams:${place.team}`);
  const placed = (one: SignedInTask): PlacedTask => {
    const place = nameOf(one.project ? { project: one.project.id } : { team: one.team!.id });
    return { task: signedInRow(tracker, one), places: [place], section: place, archived: one.archived };
  };
  const placeOf = (section: string): TaskPlace | null => {
    const [, scope, id] = /^(?:linear|plane):(linearProjects|linearTeams|planeProjects):(.+)$/.exec(section) ?? [];
    return id === undefined ? null : scope === 'linearTeams' ? { team: id } : { project: id };
  };
  return sayingWhy({
    sectionOf: (place) => (placeOf(place) ? place : null),
    async all(section) {
      return (await lists.all(placeOf(section)!))?.map(placed).filter((one) => !isLeftOut(one)) ?? null;
    },
    async changes(since) {
      const moved = await lists.moved(since);
      if (!moved) return null;
      const { gone, odd, newest, counts } = moved;
      const tasks = moved.tasks.map(placed);
      return {
        tasks: tasks.filter((one) => !isLeftOut(one)), gone: [...gone, ...tasks.filter(isLeftOut).map(({ task }) => task.id)],
        odd: odd.map((place) => place && nameOf(place)), newest,
        counts: counts && ((section) => counts.get((placeOf(section) as { project: string }).project) ?? 0),
      };
    },
  });
}
