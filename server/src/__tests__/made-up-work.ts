import { pullBuild } from '@dusk/shared/types';
import { isOperatorRootThread, STARTING_WORKSPACES } from '../config.js';
import type { KnownPull, PullAsked, PullReview, PullSource } from '../pulls/types.js';
import { readWorkProject, readWorkThread, type WorkProject, type WorkThread } from '../t3-host/work-list.js';
import type { RuntimeConfig, StateGroup, TrackerPullRequest, WorkspaceDefinition, WorkstreamNeed } from '../types.js';
import type { BoardRow, WorkFacts } from '../workstreams/found/facts.js';
import type { Away, WorkSource } from '../workstreams/found/source.js';
import type { OpenAsk } from '../workstreams/found/standing.js';

/** Made-up lists for the tests, in the shapes that T3 and the trackers send. */

export const NOW = Date.parse('2026-12-24T09:00:00.000Z');
const ago = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

type PullLine = [repository: string, number: number, title: string, branch?: string, more?: { source?: string; moved?: number; toReview?: boolean }];
interface ThreadLine {
  id?: string;
  /** `agent` or `system` for one that the person did not start. */
  by?: string;
  source?: string;
  /** Days since it was made, since the person last wrote in it, and since it last moved. */
  made?: number;
  said?: number;
  moved?: number;
  pinned?: boolean;
  settled?: boolean;
  group?: string;
  branch?: string;
  issues?: string[];
  pulls?: PullLine[];
  /** Pull requests that were merged when the thread last moved. */
  merged?: PullLine[];
  /** The thread that it is a subagent of, and the one at the top of them all. */
  under?: string;
  root?: string;
  /** The thread on any machine that handed it its task, as `Studio:t1`. */
  from?: string;
  /** A schedule wrote in it, and not the person. */
  byClock?: boolean;
  /** An agent works in it now. */
  running?: boolean;
}

let count = 0;
/** A thread as T3 sends it. */
export function thread(project: string, title: string, line: ThreadLine = {}): WorkThread {
  const id = line.id ?? `t${++count}`;
  const { by = 'user', source = by === 'user' ? 'web' : 'mcp', made = 10, moved = 0, said = moved, under, root = under ?? id, from } = line;
  return readWorkThread({
    id, title, projectId: project, createdBy: by, creationSource: source, branch: line.branch ?? null,
    lineage: { parentThreadId: under ?? null, relationshipToParent: under ? 'subagent' : null, rootThreadId: root },
    delegatedFrom: from ? { environmentId: from.split(':')[0], threadId: from.split(':')[1], title: '' } : undefined,
    pullRequests: [...line.pulls ?? [], ...line.merged ?? []].map(([repository, number, name, branch, more], i) => ({
      host: 'github.com', repository, number, url: `https://github.com/${repository}/pull/${number}`, source: more?.source, reviewTarget: more?.toReview,
      snapshot: {
        title: name, headBranch: branch ?? null, ...(more?.moved === undefined ? {} : { updatedAt: ago(more.moved) }),
        ...(i < (line.pulls?.length ?? 0) ? { state: 'open' } : { state: 'merged', mergedAt: ago(more?.moved ?? moved) }),
      },
    })),
    issues: line.issues?.map((key) => ({ key, displayKey: key, title: key })),
    group: line.group ? { id: line.group, name: line.group } : null, pinnedAt: line.pinned ? ago(made) : null, status: line.running ? 'running' : 'idle', activeRunId: line.running ? 'run-1' : null,
    settledAt: line.settled ? ago(moved) : null, archivedAt: null, deletedAt: null,
    createdAt: ago(made), latestRunCompletedAt: ago(moved), latestUserMessageAt: ago(said),
    latestUserAuthoredMessageAt: !line.byClock && (by === 'user' || line.said !== undefined) ? ago(said) : null,
  })!;
}

/** A T3 project. `repository` is `owner/name`, and `named` says that the person gave it its title. */
export const project = (id: string, title: string, repository?: string, named = false): WorkProject => readWorkProject({
  id, title, hasCustomTitle: named, workspaceRoot: '/', repositoryIdentity: repository ? { canonicalKey: `github.com/${repository}` } : null,
})!;

export const machine = (label: string, projects: WorkProject[], threads: WorkThread[]) => ({ environmentId: label, label, projects, threads });

type IssueLine = [key: string, title: string, more?: { state?: StateGroup; called?: string; by?: string | null; moved?: number; due?: string; priority?: string; pulls?: TrackerPullRequest[] }];

export const pull = (repository: string, number: number, title: string, forMe = false): TrackerPullRequest => ({
  repository, number, title, url: `https://github.com/${repository}/pull/${number}`, reviewers: [],
  pills: [forMe ? { kind: 'review_by_you', label: 'PR open · Review by you' } : { kind: 'open', label: 'PR open' }],
});

/** What T3 and GitHub know of a pull request. What is not given, nobody said. */
export const known = (repository: string, number: number, title: string, more: Partial<KnownPull> = {}): KnownPull => {
  const url = `https://github.com/${repository}/pull/${number}`;
  return {
    id: pullBuild(url), movedTo: null, url, repository, number, title, branch: null, state: 'open', draft: null, author: null, checks: null, conflict: null, decision: null,
    movedAt: null, mergedAt: null, closedAt: null, asked: null, reviews: null, rounds: null, openedAt: null, readyAt: null, ...more,
  };
};
export const asked = (name: string, since: string | null = null, login: string | null = null): PullAsked => ({ login, name, kind: 'person', since });
export const review = (name: string, said: PullReview['said'], at: string | null = null, more: Partial<PullReview> = {}): PullReview => ({ login: null, name, kind: 'person', said, at, url: null, ...more });
/** Answers for these, and for no other one. */
export const pullSource = (all: readonly KnownPull[]): PullSource => {
  const byId = new Map(all.map((one) => [one.id, one]));
  return { known: (ids) => new Map([...ids].flatMap((id) => (byId.has(id) ? [[id, byId.get(id)!] as const] : []))) };
};

/** A project of a tracker with its tasks. `over` is the team, initiative or project it stands under. */
export const row = (at: `${'linear' | 'plane'}:${string}`, title: string, over: string | null, issues: IssueLine[], workspace = 'work'): BoardRow => ({
  id: `${workspace}:${at}:${title.toLowerCase().replace(/\W+/g, '-')}`, workspaceId: workspace, workspaceLabel: workspace, contextId: workspace,
  tracker: at.split(':')[0] as 'linear' | 'plane', title, parent: over, unmatchedPrs: [],
  issues: issues.map(([issueKey, name, more]) => ({
    id: issueKey, issueKey, title: name, url: `https://example.com/${issueKey}`, stateName: more?.called ?? more?.state ?? 'started', stateGroup: more?.state ?? 'started', stateColor: null,
    priority: more?.priority ?? 'normal', assigneeName: more?.by ?? null, labels: [], updatedAt: ago(more?.moved ?? 2), dueDate: more?.due ?? null, pullRequests: more?.pulls ?? [],
  })),
});

/** Pull requests that no task names. */
export const reviews = (pulls: TrackerPullRequest[], workspace = 'work'): BoardRow => ({
  id: `${workspace}:github:repositories`, workspaceId: workspace, workspaceLabel: workspace, contextId: workspace,
  tracker: 'github', title: 'Repository reviews', parent: null, issues: [], unmatchedPrs: pulls,
});

const config = { excludeThreadTitlePatterns: ['^private'], metaThreadTitlePatterns: ['^Morning brief$'] } as unknown as RuntimeConfig;
export const facts = (given: Partial<WorkFacts>): WorkFacts => ({
  workspaces: STARTING_WORKSPACES, ownWorkspaces: false, me: { names: ['Dana Reyes'], logins: ['danareyes'] }, machines: [], board: [], mine: new Set(),
  started: (one) => isOperatorRootThread(config, one), leftOut: (title) => /^private|^Morning brief$/i.test(title), hidden: new Set(), now: NOW, ...given,
});

export const many = <T>(count: number, make: (letter: string, i: number) => T) => Array.from({ length: count }, (_, i) => make(String.fromCharCode(97 + i), i));

/** Works for two clients on two machines, with Linear, Plane and GitHub, and keeps private things in one folder. */
export const busy = () => facts({
  machines: [
    machine('Studio', [
      project('pa', 'patient-app', 'northwind/patient-app'), project('pf', 'platform', 'northwind/platform'), project('web', 'www', 'contoso/www'),
      project('sw', 'shop-web', 'contoso/shop-web'), project('sa', 'shop-api', 'contoso/shop-api'), project('home', 'Personal'),
    ], [
      thread('pa', 'HQ: Northwind Patient app', { id: 'patient', pinned: true, made: 40 }),
      ...many(12, (letter, i) => thread('pa', `Fix booking test ${letter}`, { by: 'agent', under: 'patient', moved: i })),
      thread('pf', 'Northwind: Billing', { id: 'billing', made: 20, issues: ['NW-31'], pulls: [['northwind/platform', 88, 'NW-31 Retry failed invoices', 'feat/nw-31-retry']] }),
      thread('pf', 'Northwind: Staff portal', { made: 15 }),
      thread('pf', 'Northwind: Reports & Exports', { made: 9 }),
      ...many(8, (letter, i) => thread('pf', `Invoice table, part ${letter}`, { by: 'agent', from: 'Studio:billing', moved: i })),
      thread('web', 'Contoso / Website relaunch', { made: 30, moved: 1 }),
      thread('sw', 'Contoso / Shop', { id: 'shop', made: 25, moved: 2 }),
      ...many(6, (letter, i) => thread('sa', `Checkout step ${letter}`, { by: 'agent', from: 'Studio:shop', moved: i })),
      ...many(14, (letter, i) => thread('sa', `Look at log line ${letter}`, { by: 'agent', moved: i })),
      thread('home', '🧾 Taxes 2026', { made: 12 }), thread('home', 'Lisbon trip', { made: 6 }), thread('home', 'Wohnungssuche', { made: 50 }),
      thread('home', 'Compare health insurance offers', { made: 8 }), thread('home', 'Marathon training', { made: 90 }), thread('home', 'Birthday party', { made: 3 }),
      thread('home', 'test', { made: 1 }), thread('home', 'Why is my printer offline?', { made: 9 }),
      ...many(5, (_, i) => thread('home', `Look at the plants 0${i + 4}:00`, { made: i, byClock: true })), ...many(4, () => thread('home', 'Standup', { made: 1, byClock: true })),
    ]),
    machine('Laptop', [project('ios', 'patient-app-ios', 'northwind/patient-app-ios'), project('none', 'No project')], [
      thread('ios', 'Patient app / iOS', { made: 14 }), thread('none', 'Hello', { made: 3 }),
    ]),
  ],
  board: [
    row('linear:linearProjects', 'Platform', 'Northwind', [
      ['NW-31', 'Billing: retry failed invoices', { by: 'Dana Reyes', pulls: [pull('northwind/platform', 88, 'NW-31 Retry failed invoices')] }], ['NW-32', 'Billing: send reminders'],
      ['NW-33', 'Staff portal: single sign-on'], ['NW-34', 'Let the staff portal show shifts'], ['NW-35', 'Reports: weekly PDF'], ['NW-36', 'Exports: file for the accountant'],
      ['NW-37', 'Move the servers'],
    ]),
    row('linear:linearProjects', 'Data cleanup', 'Northwind', [['NW-5', 'Remove doubled patients', { by: 'Dana Reyes', moved: 21 }]]),
    row('linear:linearProjects', 'Old CRM import', 'Northwind', [['NW-2', 'Import the contacts', { state: 'completed', by: 'Dana Reyes', moved: 40 }]]),
    row('plane:planeProjects', 'Shop', null, [['SHOP-1', 'Product photos', { by: 'Dana Reyes' }]]),
    row('plane:planeProjects', 'Shop – Checkout', null, [['CHK-1', 'Apple Pay']]),
    row('plane:planeProjects', 'Shop – Returns', null, [['RET-1', 'Labels by mail']]),
    row('plane:planeModules', 'Website relaunch', 'Website relaunch', [['WEB-1', 'New start page']]),
    row('plane:planeProjects', 'Website relaunch', null, [['WEB-2', 'Move the blog']]),
    reviews([pull('northwind/platform', 90, 'Bump the build tools'), pull('contoso/www', 7, 'Correct the footer', true)]),
  ],
});

/** Two clients whose work is spread over two machines and three tools, so that none of these alone tells what is what. */
export const scattered = () => facts({
  machines: [
    machine('Studio', [
      project('site', 'site', 'contoso/site'), project('desk', 'desk', 'northwind/desk'), project('ops', 'ops', 'northwind/ops'), project('misc', 'misc'),
      project('dots', 'dotfiles', 'danareyes/dotfiles'), project('recipes', 'recipes', 'danareyes/recipes'),
    ], [
      thread('dots', 'Sort the aliases', { made: 7 }), thread('recipes', 'Scale by guests', { made: 11 }),
      thread('site', 'Contoso: Shop', { id: 'shop', made: 30, issues: ['CT-1'] }), thread('site', 'Contoso: Newsletter', { made: 12, branch: 'news/header' }),
      thread('desk', 'Northwind: Rota', { made: 20 }), thread('desk', 'Northwind: Stock', { made: 9 }),
      // Only agents work here.
      thread('ops', 'Rotate the logs', { by: 'agent', moved: 1, pulls: [['northwind/ops', 12, 'Rotate the logs']] }), thread('ops', 'Look at the disk', { by: 'agent', moved: 2 }),
      thread('misc', 'Lisbon trip', { made: 4 }),
    ]),
    machine('Laptop', [project('site', 'site', 'contoso/site'), project('desk', 'desk', 'northwind/desk'), project('ops', 'ops', 'northwind/ops'), project('blog', 'blog', 'contoso/blog')], [
      thread('site', 'Contoso: Blog', { made: 25, branch: 'blog/tags' }), thread('site', 'Fix the cart', { id: 'cart', made: 1, issues: ['CT-2'] }),
      thread('desk', 'Northwind: Menu', { made: 6 }), thread('blog', 'Contoso: Podcast', { made: 40, moved: 9 }),
      ...many(4, (letter, i) => thread('site', `Cart step ${letter}`, { by: 'agent', from: 'Studio:shop', moved: i })),
    ]),
  ],
  board: [
    row('linear:linearProjects', 'Shop', 'Contoso', [
      ['CT-1', 'Shop: Gift cards', { by: 'Dana Reyes', due: '2026-12-20', pulls: [pull('contoso/site', 5, 'CT-1 Gift cards')] }], ['CT-2', 'Shop: Empty the cart', { pulls: [pull('contoso/site', 6, 'CT-2 Cart', true)] }],
    ]),
    row('linear:linearProjects', 'Data cleanup', 'Northwind', [['NW-5', 'Remove doubled guests', { by: 'Dana Reyes', moved: 21 }]]),
    row('plane:planeProjects', 'Rota', null, [['ROT-1', 'Swap two shifts', { by: 'Omar Haddad', due: '2026-12-22' }], ['ROT-2', 'Print it']]),
    row('plane:planeProjects', 'Kitchen', null, [['KIT-1', 'Order the new oven', { by: 'Dana Reyes', state: 'completed', moved: 3 }], ['KIT-2', 'Clean the vents']]),
    reviews([
      { ...pull('northwind/ops', 12, 'Rotate the logs'), reviewers: ['danareyes'], pills: [{ kind: 'blocked_on_reviewer', label: 'PR open · Code review blocked on danareyes' }] },
      pull('contoso/site', 9, 'Bump the build tools'), pull('contoso/blog', 3, 'Correct the feed', true),
    ]),
  ],
});

/** Two pieces of work in one repository, whose threads name tasks of one project, and none of them the same. A third one shares the other repositories. */
export const neighbours = () => facts({
  machines: [
    machine('Studio', [project('pf', 'platform', 'northwind/platform'), project('api', 'api', 'northwind/api'), project('site', 'site', 'northwind/site')], [
      thread('pf', 'Northwind: Order desk', { id: 'orders', made: 30, issues: ['NW-1', 'NW-2', 'REL-1'] }), thread('pf', 'Northwind: Staff rota', { id: 'rota', made: 20, issues: ['NW-3', 'NW-4'] }),
      thread('api', 'Northwind: Price list', { id: 'prices', made: 12 }), ...many(2, (letter, i) => thread('site', `Price table, part ${letter}`, { by: 'agent', from: 'Studio:prices', moved: i })),
      ...many(3, (letter, i) => thread('api', `Order slip, part ${letter}`, { by: 'agent', from: 'Studio:orders', moved: i })), ...many(2, (letter, i) => thread('site', `Order form, part ${letter}`, { by: 'agent', from: 'Studio:orders', moved: i })),
      ...many(2, (letter, i) => thread('pf', `Holidays, part ${letter}`, { by: 'agent', from: 'Studio:rota', moved: i })),
    ]),
  ],
  board: [
    row('linear:linearProjects', 'Order desk', 'Northwind', [['OD-1', 'Take orders by phone', { by: 'Dana Reyes' }], ['OD-2', 'Sum up the day']]),
    row('linear:linearProjects', 'Autumn', 'Northwind', [['NW-1', 'Print the slips'], ['NW-2', 'Sound for a new slip'], ['NW-3', 'Swap two shifts'], ['NW-4', 'Show the holidays'], ['NW-5', 'Move the servers']]),
    row('plane:planeModules', 'First release', 'Northwind', [['REL-1', 'A logo on the slips'], ['REL-2', 'Terms of use'], ['REL-3', 'Help pages'], ['REL-4', 'Mail to everybody']]),
  ],
});

/** A group of a settings file. */
export const workspace = (id: string, label: string, more: object = {}): WorkspaceDefinition => ({
  id, label, description: '', threadTitlePatterns: [], commsFilePatterns: [], trackerSources: [], isolated: false, ...more,
} as WorkspaceDefinition);

/** A client that the settings file calls by three letters and keeps apart, with repositories under a longer name, and a product beside it. */
export const mixed = () => facts({
  ownWorkspaces: true,
  workspaces: [
    workspace('abc', 'ABC', { threadTitlePatterns: ['^abc'], trackerSources: ['plane'], isolated: true }),
    workspace('globex', 'Globex', { threadTitlePatterns: ['globex', 'portal'], trackerSources: ['linear'], githubOrgs: ['globex'], fallback: true }),
  ],
  machines: [machine('Studio', [
    project('api', 'abc-api', 'abc-laboratories/abc-api'), project('web', 'abc-web', 'abc-laboratories/abc-web'), project('rec', 'recorder', 'abc-laboratories/recorder'),
    project('portal', 'patient-portal', 'abc-laboratories/patient-portal'), project('bill', 'billing-service', 'globex/billing-service'), project('engine', 'engine-core', 'globex/engine-core'),
    project('cli', 'cli', 'orbit-tools/cli'), project('docs', 'docs', 'orbit-tools/docs'), project('forms', 'abc-forms', 'abc-laboratories/abc-forms'),
  ], [
    thread('api', 'WIKI HQ', { id: 'wiki', pinned: true, made: 60 }), ...many(9, (letter) => thread('api', `Page ${letter}`, { by: 'agent', from: 'Studio:wiki' })),
    ...['ABC: Intake', 'ABC: Lab orders', 'ABC: Insurance', 'ABC: Consent'].map((title, i) => thread('api', title, { made: 20, ...(i ? {} : { id: 'intake' }) })),
    thread('api', 'Checking the old exports: what is left', { by: 'agent', made: 45, said: 1 }), thread('web', 'Look at the fonts', { made: 2 }),
    ...many(4, (letter) => thread('rec', `Cut part ${letter}`, { by: 'agent' })), ...many(6, (letter) => thread('portal', `Form ${letter}`, { by: 'agent', from: 'Studio:intake' })),
    thread('bill', 'Globex: Invoices', { id: 'invoices', made: 30 }), ...many(3, (letter) => thread('bill', `Invoice table ${letter}`, { by: 'agent', from: 'Studio:invoices' })),
    thread('api', 'Copy the login', { by: 'agent', from: 'Studio:invoices', pulls: [['abc-laboratories/abc-api', 70, 'Copy the login']] }),
    thread('engine', 'Rocket HQ', { made: 40, moved: 6, settled: true }), thread('engine', 'Tidy the core', { by: 'agent', pulls: [['globex/engine-core', 8, 'Tidy the core']] }),
    thread('cli', 'Add a flag', { by: 'agent', pulls: [['orbit-tools/cli', 9, 'Add a flag']] }), thread('docs', 'Correct a page', { by: 'agent', pulls: [['orbit-tools/docs', 5, 'Correct a page']] }),
  ])],
  board: [
    row('plane:planeProjects', 'What Wiki knows', null, [['WIKI-1', 'Collect the pages'], ['WIKI-2', 'Ask the nurses']], 'abc'),
    row('plane:planeProjects', 'ABC Command Centre', null, [['ABC-1', 'Plan the week', { by: 'Dana Reyes' }]], 'abc'),
    row('plane:planeProjects', 'Recorder', null, [['REC-1', 'Longer recordings'], ['REC-2', 'Intake: old import', { state: 'completed' }]], 'abc'),
    row('plane:planeProjects', 'Rollout', null, [['RO-1', 'Pick a date'], ['RO-2', 'Tell everyone']], 'abc'), row('plane:planeProjects', 'Rollout - Labels', null, [['LAB-1', 'Print them']], 'abc'),
    row('plane:planeProjects', 'Rollout - Training', null, many(4, (letter, i) => [`TRA-${i}`, `Lesson ${letter}`]), 'abc'),
    row('plane:planeProjects', 'Rollout - Devices', null, many(5, (letter, i) => [`DEV-${i}`, `Order device ${letter}`]), 'abc'),
    row('plane:planeProjects', 'Old forms', null, [['OLD-1', 'Throw them away', { state: 'completed', moved: 3 }]], 'abc'),
    row('linear:linearProjects', 'Money flows', null, [['GLO-1', 'Invoices: retry'], ['GLO-2', 'Invoices: reminders'], ['GLO-3', 'Invoices: VAT'], ['GLO-4', 'Ask the bank', { pulls: [pull('globex/billing-service', 3, 'GLO-4 Ask the bank')] }]], 'globex'),
    row('linear:linearProjects', 'Orbit tools', null, [['GLO-7', 'Name the release']], 'globex'),
  ],
});

/** The same with something private, when the settings file names the repositories of that client too. */
export const apart = () => {
  const { workspaces, machines: [one], ...rest } = mixed();
  return {
    ...rest, workspaces: workspaces.map((group) => (group.id === 'abc' ? { ...group, githubOrgs: ['abc-laboratories'] } : group)),
    machines: [{ ...one, threads: [
      ...one.threads, thread('home', 'Lisbon trip', { made: 6 }), thread('portal', 'Form fields', { by: 'agent', from: 'Studio:intake', pulls: [['abc-laboratories/patient-portal', 12, 'Form fields']] }),
    ] }],
  };
};

/**
 * Two clients who call their things alike, and products of the person's own. Fabrikam has "Agents", "Website", "API" and "Security" in Plane, and the
 * Boiler Shop has repositories of these names and one project in Linear. With `own` a settings file says whose is whose.
 */
export const clients = ({ own = false } = {}) => {
  const of = (group: string) => (own ? group : 'work');
  return facts({
    ...(own && { ownWorkspaces: true, workspaces: [
      workspace('fabrikam', 'Fabrikam', { threadTitlePatterns: ['^fabrikam'], trackerSources: ['plane'], githubOrgs: ['fabrikam-labs'] }),
      workspace('boiler', 'Boiler Shop', { threadTitlePatterns: ['^boiler shop'], githubOrgs: ['boiler-shop'], linearProjects: ['Boiler Shop'] }),
      workspace('launch', 'Launch', { threadTitlePatterns: ['^launch'], trackerSources: ['linear'], fallback: true }),
    ] }),
    machines: [machine('Studio', [
      ...['platform', 'app', 'api'].map((name) => project(`f-${name}`, name, `fabrikam-labs/${name}`)),
      ...['core', 'agents', 'website', 'api', 'security', 'designs'].map((name) => project(`b-${name}`, name, `boiler-shop/${name}`)),
      project('rocket', 'rocket', 'danareyes/rocket'), project('misc', 'projects'),
    ], [
      thread('f-platform', 'Fabrikam: Wiki', { id: 'wiki', made: 30, issues: ['WIKI-1'], pulls: [['fabrikam-labs/platform', 1, 'WIKI-1 Collect the pages', 'feat/wiki-1']] }),
      thread('f-app', 'Fabrikam: Booking', { id: 'booking', made: 20, pulls: [['fabrikam-labs/app', 2, 'BOOK-1 Reminders', 'feat/book-1']] }),
      thread('f-platform', 'Fabrikam: Security HQ', { id: 'locks', made: 20 }),
      thread('b-core', 'Boiler Shop HQ', { id: 'boiler', made: 30 }),
      thread('b-agents', 'Fix the queue', { id: 'queue', by: 'agent', from: 'Studio:boiler', moved: 1, pulls: [['boiler-shop/agents', 3, 'Fix the queue']] }),
      ...['website', 'api', 'security', 'designs'].map((name) => thread(`b-${name}`, `Look at ${name}`, { by: 'agent', moved: 2, pulls: [[`boiler-shop/${name}`, 4, 'A small step']] })),
      thread('rocket', 'Launch: Security', { id: 'checks', made: 12 }), thread('rocket', 'Launch: Rocket', { id: 'rocket', made: 14 }),
    ])],
    board: [
      row('plane:planeProjects', 'Wiki', null, [['WIKI-1', 'Collect the pages'], ['WIKI-2', 'Ask the nurses']], of('fabrikam')),
      row('plane:planeProjects', 'Booking', null, [['BOOK-1', 'Reminders']], of('fabrikam')),
      row('plane:planeProjects', 'Agents', null, many(4, (letter, i) => [`AG-${i + 1}`, `Lock door ${letter}`, { by: 'Omar Haddad' }]), of('fabrikam')),
      row('plane:planeProjects', 'Website', null, [['WEB-1', 'New start page']], of('fabrikam')), row('plane:planeProjects', 'API', null, [['API-1', 'Limit the calls']], of('fabrikam')),
      row('plane:planeProjects', 'Security', null, [['SEC-1', 'Change the keys'], ['SEC-2', 'List who has one']], of('fabrikam')),
      row('linear:linearProjects', 'Boiler Shop', null, many(5, (letter, i) => [`DR-${i + 1}`, `Order boiler ${letter}`]), of('boiler')),
      row('linear:linearProjects', 'Rocket', null, [['DR-11', 'Pick a day'], ['DR-12', 'Write to the first ten']], of('launch')),
      row('linear:linearProjects', 'Website', null, [['DR-21', 'A page for the rocket']], of('launch')),
    ],
  });
};

/** An open question of a thread such as `Studio:app`. Its agent stands still, unless it is for another time. `groupId` is the group of its card. */
export const ask = (card: string, ref: string, what: string, when: Partial<WorkstreamNeed> = { now: true }, groupId: string | null = null): OpenAsk =>
  ({ card, ref, groupId, need: { what, now: false, day: null, at: null, is: 'by', card, about: null, url: null, ...when } });

/** Nothing is away but this. */
export const away = (these: Partial<Away> = {}): Away => ({ machines: new Set(), tools: new Set(), accounts: new Map(), isNameless: false, ...these });

/** What the server knows, made up. `now` takes what is new, and `more` says the rest of a source otherwise. */
export function source(given: Partial<WorkFacts> = {}, more: Partial<WorkSource> = {}) {
  let known = given;
  let revision = 0;
  const isAway = more.away ?? away;
  return {
    facts: () => facts(known), stamp: () => `${revision}`, away: () => away(), isRead: () => true, isThere: () => true,
    asks: () => [], asksPutOff: () => [], tasksPutOff: () => new Map(), threadNow: () => null,
    machines: () => (known.machines ?? []).filter(({ environmentId }) => !isAway().machines.has(environmentId)), pulls: { known: () => new Map() }, whole: () => new Map(), ...more,
    now(news: Partial<WorkFacts>) {
      known = { ...known, ...news };
      revision++;
    },
  } satisfies WorkSource & { now: (news: Partial<WorkFacts>) => void };
}
