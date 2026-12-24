import { asRecord, ServiceError } from './http.js';
import {
  goesOn, IssueCollector, names, needList, needRecord,
  type AskTool, type IssueGroup, type SignedInIssue, type SignedInIssues, type SignedInPerson,
} from './reading.js';
import { cleanDay, cleanId, cleanMoment, cleanText } from './text.js';

/** Plane, read with a sign-in. A session belongs to the one workspace the person picked on Plane's page. */

const PAGE = 100;
/** The person's own work items are read whole up to 1,000, as with a key. */
const MOST_OWN_PAGES = 10;
/** Of everyone's open work items, the ones that changed last. */
const TEAM_PAGES = 3;
const OPEN = 'stateGroup IN openStates()';
const FIELDS = 'id,name,sequence_id,priority,target_date,updated_at,state,project,assignees,labels';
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
  return {
    id, key, title, due, updatedAt, project,
    url: `${APP}/${encodeURIComponent(facts.workspace)}/projects/${encodeURIComponent(projectId)}/issues/${encodeURIComponent(id)}`,
    stateName: cleanText(state?.name, 80) ?? 'Open',
    stateType: cleanText(state?.group, 40) ?? 'started',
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
