import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { T3Project } from '@dusk/shared/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SIGNED_OUT } from '../access/asker.js';
import { SignIns } from '../access/sign-ins.js';
import type { Asked } from '../access/where-from.js';
import { withoutFolders } from '../actions/t3-dispatch.js';
import { T3_COMMAND_MISSING } from '../adapters/t3-install.js';
import { createApp } from '../index.js';
import { freedomFor, launchOf, listedProject, planFor, setupOf, whyNotStarted, type NewThread } from '../t3-host/new-thread.js';
import type { T3ProviderLimits } from '../t3-host/provider-limits.js';
import { startIds } from '../t3-host/reply-ids.js';
import { RpcClient } from '../t3-host/rpc-client.js';
import { HostError, newThreadSettings, type NewThreadSettings, type Project, type ShellThread } from '../t3-host/types.js';
import { catalog, date, networks, row, standInT3, WORKING_READER, type StandIn } from './stand-in-t3.js';
import { FOLDER, LAUNCH, SETTINGS, SHELL } from './t3-contract.js';

/*
 * "Start a new thread" on any connected machine. The T3 of each one is the stand-in, which answers as real T3
 * servers do every night, so what starts here starts there.
 */

const cleanup: (() => void | Promise<void>)[] = [];
let net: ReturnType<typeof networks>;
beforeEach(() => { net = networks(cleanup); });
afterEach(async () => {
  vi.restoreAllMocks();
  for (const f of cleanup.splice(0).reverse()) await f();
});
const PATIENT = { timeout: 5000 };

/* ---------- What T3 would pick ---------- */

const NOW = Date.parse('2026-12-01T09:00:00.000Z');
const plan = (instanceId: string, more: Partial<T3ProviderLimits> = {}): T3ProviderLimits => ({
  instanceId, driver: 'claudeAgent', displayName: instanceId, installed: true, enabled: true, status: 'ready', auth: 'authenticated', limits: null,
  models: [{ id: `${instanceId}-1`, options: [] }], ...more,
});
const full = plan('full', { limits: { windows: [{ kind: 'weekly', label: 'Week', usedPercent: 100, resetsAt: '2026-12-05T00:00:00.000Z' }], needsUsageAccess: false, unavailable: null } });
const set = (more: Partial<NewThreadSettings> = {}): NewThreadSettings => ({ defaultRuntimeMode: 'full-access', projectSettingsFolded: true, ...more });
const shop: Project = { id: 'shop', title: 'Garden shop', workspaceRoot: '/home/dana/code/garden-shop' };
const last = (instanceId: string, updatedAt: string, model: string) =>
  ({ ...row, providerInstanceId: instanceId, updatedAt, modelSelection: { model } }) as ShellThread;
const choice = (instanceId: string, model = `${instanceId}-1`) => ({ instanceId, model });

describe('The plan of a new thread is the one T3 would pick', () => {
  const plans = [plan('work'), plan('home'), full, plan('off', { enabled: false }), plan('out', { auth: 'unauthenticated' })];
  it.each<[string, NewThreadSettings, Partial<Project>, ShellThread[], string | null]>([
    ['the one set for all projects', set({ defaultModelSelection: choice('home') }), {}, [], 'home'],
    ['the one set for this project first', set({ defaultModelSelection: choice('home'), projectSettingsOverrides: { shop: { defaultModelSelection: choice('work') } } }), {}, [], 'work'],
    ['the one an older T3 kept with the project', set({ projectSettingsFolded: false, defaultModelSelection: choice('home') }), { defaultModelSelection: choice('work') }, [], 'work'],
    ['not that one once T3 has moved it into its settings', set({ defaultModelSelection: choice('home') }), { defaultModelSelection: choice('work') }, [], 'home'],
    ['the one for all when the project\'s own is turned off', set({ defaultModelSelection: choice('home'), projectSettingsOverrides: { shop: { defaultModelSelection: choice('off') } } }), {}, [], 'home'],
    ['the one that stands in for it while it is full', set({ defaultModelSelection: choice('full'), fallbackModelSelection: choice('work') }), {}, [], 'work'],
    ['the full one when the one that stands in is signed out', set({ defaultModelSelection: choice('full'), fallbackModelSelection: choice('out') }), {}, [], 'full'],
    ['the full one when none stands in', set({ defaultModelSelection: choice('full') }), {}, [], 'full'],
    ['that of the last thread when none is set', set(), {}, [last('home', '2026-11-02', 'home-2'), last('work', '2026-11-01', 'work-2')], 'home'],
    ['that of the last thread whose plan still runs', set(), {}, [last('off', '2026-11-03', 'off-2'), last('work', '2026-11-01', 'work-2')], 'work'],
    ['the first that runs when there is no thread yet', set(), {}, [], 'work'],
    ['the last thread\'s when the set one is gone from T3', set({ defaultModelSelection: choice('gone') }), {}, [last('home', '2026-11-02', 'home-2')], 'home'],
  ])('%s', (_what, settings, project, threads, expected) => {
    expect(planFor(setupOf(settings, plans, threads), { ...shop, ...project }, NOW)?.instanceId).toBe(expected);
  });

  it('is none when nothing can run', () => {
    expect(planFor(setupOf(set(), [plan('off', { enabled: false }), plan('out', { auth: 'unauthenticated' }), plan('missing', { installed: false })], []), shop, NOW)).toBeNull();
  });

  it('comes with its choices, and the page never sees the folder', () => {
    const options = [{ id: 'effort', value: 'high' }, { id: 'fast', value: true }, { id: 'note', value: 'long '.repeat(1_000) }];
    const settings = set({ defaultThreadEnvMode: 'worktree', defaultModelSelection: { ...choice('work'), options } });
    expect(listedProject(setupOf(settings, plans, []), shop, 'northwind', 'studio', NOW)).toEqual({
      id: 'shop', title: 'Garden shop', workspace: 'northwind', environmentId: 'studio', worktree: true,
      defaultProvider: 'work', defaultModel: 'work-1', defaultOptions: { effort: 'high' },
    });
    // Before T3 has said how it is set, nothing is claimed.
    expect(listedProject(null, shop, 'northwind', 'studio', NOW)).toEqual({
      id: 'shop', title: 'Garden shop', workspace: 'northwind', environmentId: 'studio', defaultProvider: null, defaultModel: null,
    });
  });
});

describe('What goes to T3', () => {
  const asked: NewThread = { projectId: 'shop', message: '\n  Build the winter sale page.  \nWith a banner.' };
  const ids = startIds('studio', 'shop', 'press', asked.message);
  const launch = (settings: NewThreadSettings, more: Partial<NewThread> = {}, plans = [plan('work')]) =>
    launchOf({ ...asked, ...more }, choice('work'), ids, shop, setupOf(settings, plans, []));

  it('is the message as it was written, in the folder, with a title T3 may improve', () => {
    expect(launch(set())).toEqual({
      ...ids, messageId: undefined, creationSource: 'web', projectId: 'shop', title: 'Build the winter sale page.', generateTitle: true,
      modelSelection: choice('work'), runtimeMode: 'full-access', interactionMode: 'default', workspaceStrategy: { type: 'root' },
      initialMessage: { messageId: ids.messageId, text: asked.message, attachments: [] },
    });
    expect(launch(set(), { title: '  Winter sale ' })).toMatchObject({ title: 'Winter sale' });
    expect(launch(set(), { title: 'Winter sale' })).not.toHaveProperty('generateTitle');
    expect([...launch(set(), { message: '🌱'.repeat(200) })!.title]).toHaveLength(80);
  });

  it('starts a worktree at the remote only where T3 is set to', () => {
    const tree = { worktree: 'main', branch: 'winter-sale' };
    expect(launch(set({ newWorktreesStartFromOrigin: true }), tree)?.workspaceStrategy).toEqual({ type: 'worktree', baseRef: 'main', branch: 'winter-sale', startFromOrigin: true });
    const own = { newWorktreesStartFromOrigin: true, projectSettingsOverrides: { shop: { newWorktreesStartFromOrigin: false } } };
    expect(launch(set(own), { worktree: 'main' })?.workspaceStrategy).toEqual({ type: 'worktree', baseRef: 'main', startFromOrigin: false });
  });

  it('gives the agent the freedom T3 is set to, for that project first, and nothing when T3 does not say', () => {
    expect(launch(set({ defaultRuntimeMode: 'auto-accept-edits' }))?.runtimeMode).toBe('auto-accept-edits');
    expect(launch(set({ projectSettingsOverrides: { shop: { defaultRuntimeMode: 'approval-required' } } }))?.runtimeMode).toBe('approval-required');
    expect(launch(set({ defaultRuntimeMode: 'full-access' }), {}, [plan('work', { freedoms: ['approval-required', 'auto-accept-edits'] })])?.runtimeMode).toBe('auto-accept-edits');
    expect(launch(set({ defaultRuntimeMode: undefined }))).toBeNull();
  });

  it.each([
    ['auto', undefined, 'auto'], ['auto', ['approval-required', 'full-access'], 'approval-required'],
    ['auto-accept-edits', ['full-access'], 'approval-required'], ['full-access', ['auto', 'approval-required'], 'auto'],
    ['a new one', ['full-access'], 'approval-required'],
  ])('never gives more freedom than %s where the plan knows %s', (chosen, known, expected) => {
    expect(freedomFor(chosen, known)).toBe(expected);
  });

  it('says why T3 refused in the person\'s own words, and never names the folder', () => {
    const where = 'project "Garden shop" (/home/dana/code/garden-shop)';
    const tree: NewThread = { ...asked, worktree: 'spring', branch: 'winter' };
    const why = (said: string | undefined) => whyNotStarted(said, tree, 'Garden shop', 'Studio');
    const all = [
      `Base ref "spring" does not resolve to a commit in ${where}.`,
      'Branch "winter" already exists in project "Garden shop".', 'Branch "winter" cannot be created in project "Garden shop": branch "winter/sale" exists.',
      `Project ${where.slice(8)} is not a Git repository.`, `Git cannot use the repository of ${where}, so it cannot get a worktree.`,
      'Provider instance "work" is disabled for project 7bf77761-4f59-4789-94d3-76f28e391eb4.', 'Failed to launch thread', undefined,
    ];
    // What the `t3` command says of the same comes without the folder.
    for (const said of all) expect(why(said && withoutFolders(said))).toBe(why(said));
    expect(all.map(why)).toEqual([
      'Garden shop on Studio has no branch or commit “spring”. Pick another one to start from.',
      'Garden shop on Studio already has a branch “winter”. Pick another name.',
      'Garden shop on Studio has a branch that “winter” cannot stand beside. Pick another name.',
      'Git cannot give Garden shop on Studio a worktree. Start the thread in the project\'s folder.',
      'Git cannot give Garden shop on Studio a worktree. Start the thread in the project\'s folder.',
      'That plan is turned off for Garden shop on Studio. Pick another one.',
      // T3 may have made the thread before it says these, so they are no refusal.
      null, null,
    ]);
    // Without a name from the person T3 picks one, and that is the one it means.
    for (const said of all.slice(1, 3)) {
      expect(whyNotStarted(said, { ...tree, branch: undefined }, 'Garden shop', 'Studio'))
        .toBe('T3 picked a branch name that Garden shop on Studio cannot take. Name the new branch yourself under More options.');
    }
  });

  it('is nothing when the freedom set for that project cannot be read, whatever is set for all', () => {
    const said = (projectSettingsOverrides: unknown) => newThreadSettings.safeParse({ defaultRuntimeMode: 'full-access', projectSettingsOverrides }).data;
    expect(launch(said({ shop: { defaultRuntimeMode: { mode: 'approval-required' } } })!)).toBeNull();
    expect(launch(said({ shop: { defaultRuntimeMode: null } })!)?.runtimeMode).toBe('full-access');
    // Nothing that is set for the project can be read. For no other project does that count.
    for (const unread of ['approval-required', ['approval-required'], true]) {
      expect(launch(said({ shop: unread })!)).toBeNull();
      expect(launch(said({ garden: unread })!)?.runtimeMode).toBe('full-access');
    }
    expect(launch(said({ shop: null })!)?.runtimeMode).toBe('full-access');
    expect(said('all')).toBeUndefined();
  });

  it.each([
    // Nobody can tell where a folder with spaces ends when nothing stands around it.
    ['Could not open /home/dana/my code/garden shop.\nTry again.', 'Could not open …\nTry again.'],
    ['Bad folder: C:\\Users\\dana\\my shop', 'Bad folder: …'], ['cwd=~/my shop', 'cwd=…'], ['Reads file:///home/dana/my shop now.', 'Reads …'],
    // Quotes and brackets say where it ends.
    ['No commit in project "Garden shop" (/home/dana/my code (old)/shop). Pass another.', 'No commit in project "Garden shop". Pass another.'],
    ['Copied "/home/dana/a b" over, but \'/home/dana/o\'brien/my shop\' stays.', 'Copied "…" over, but \'…\' stays.'],
    ['See https://example.com/help or start and/or stop.', 'See https://example.com/help or start and/or stop.'],
  ])('leaves the folders out of what the t3 command says: %s', (said, shown) => {
    expect(withoutFolders(said)).toBe(shown);
  });
});

/* ---------- Through the app ---------- */

const address = (id: string) => `https://${id}.example.ts.net`;
/** A machine with a T3, called as its ID with a capital letter. */
async function machine(id: string): Promise<StandIn> {
  const t3 = await standInT3(id, cleanup);
  t3.state.label = id[0].toUpperCase() + id.slice(1);
  await net.lead(address(id), t3);
  return t3;
}

/** Dusk on Laptop, connected to these machines. With `dbPath` it starts again on what it had. */
async function dusk(machines: StandIn[], { dbPath = '', scopes, reads = false, ...overrides }: { dbPath?: string; scopes?: string[]; reads?: boolean; [setting: string]: unknown } = {}) {
  const again = Boolean(dbPath);
  const root = again ? path.dirname(dbPath) : mkdtempSync(path.join(os.tmpdir(), 'new-thread-'));
  if (!again) {
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    writeFileSync(path.join(root, 'environment-id'), 'laptop');
    if (reads) {
      writeFileSync(path.join(root, 'reader'), WORKING_READER, { mode: 0o755 });
      writeFileSync(path.join(root, 'statev2.sqlite'), '');
    }
  }
  const none = path.join(root, 'none');
  const { t3DataDir = root } = overrides as { t3DataDir?: string };
  const started = await createApp({ dbPath: dbPath || path.join(root, 'inbox.sqlite'), disableTimer: true, uploadsDir: path.join(root, 'uploads'), configOverride: {
    t3EnvironmentId: 'laptop', t3DataDir: root, t3CliBin: 'missing-cli', t3HistoryBin: path.join(root, 'reader'), apiToken: null,
    vaultDir: none, wattsonDir: none, linearEnvFile: none, planeEnvFile: none, excludeThreadTitlePatterns: [], ...overrides,
  } });
  const { app, store, sync } = started;
  let open = true;
  const close = async () => { if (open) { open = false; await app.close(); } };
  cleanup.push(close);
  const ask = async (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object, headers: Record<string, string> = {}) => {
    const res = await app.inject({ method, url, payload, headers });
    return { status: res.statusCode, ...res.json() };
  };
  const online = (t3: StandIn) => vi.waitFor(async () => {
    await ask('POST', '/api/environments/probe-all');
    expect((await ask('GET', '/api/environments')).environments.find((one: { id: string }) => one.id === t3.id).status).toBe('online');
  }, PATIENT);
  const pair = async (t3: StandIn) => {
    const here = t3.id === 'laptop';
    if (here) writeFileSync(path.join(t3DataDir, 'server-runtime.json'), JSON.stringify({ port: t3.port }));
    const code = scopes ? t3.makeCode(scopes) : t3.code;
    // An address on this computer has to say that it is meant for it.
    const to = here ? { url: t3.origin, environmentId: t3.id } : { url: address(t3.id) };
    expect(await ask('POST', '/api/environments/pair', { mode: 'direct', ...to, code })).toMatchObject({ status: 200 });
  };
  for (const t3 of machines) {
    if (!again) await pair(t3);
    await online(t3);
  }
  /** The projects a page is told of. */
  const projects = (): T3Project[] => sync.buildSnapshot().projects;
  const start = (body: object, press: string = randomUUID(), headers?: Record<string, string>) => ask('POST', '/api/threads/start',
    { environmentId: 'studio', projectId: 'project-1', message: 'Build the winter sale page.', clientRequestId: press, ...body }, headers);
  const audits = () => store.listRecentAudit().filter((entry) => entry.action === 'start_workstream').map(({ summary, targetId, detail }) => ({ summary, targetId, detail }));
  return { ...started, ask, pair, online, projects, start, audits, close, dbPath: dbPath || path.join(root, 'inbox.sqlite') };
}
const launches = (t3: StandIn) => t3.state.calls.filter((tag) => tag === LAUNCH).length;
const own = (id: string, title: string) => ({ id, title, workspaceRoot: `/work/${title.toLowerCase().replaceAll(' ', '-')}` });

describe('The projects a thread can start in', () => {
  it('are those of every connected machine by name, each with the plan T3 would pick there, and no folder', async () => {
    const [laptop, studio] = [await machine('laptop'), await machine('studio')];
    studio.state.plans = [catalog, { ...catalog, instanceId: 'work', displayName: 'Work', models: [{ slug: 'big', name: 'Big', isCustom: false }] }];
    studio.set({ defaultModelSelection: { instanceId: 'work', model: 'big', options: [{ id: 'effort', value: 'high' }] }, defaultThreadEnvMode: 'worktree' });
    studio.project(own('garden', 'Garden shop'));
    const inbox = await dusk([laptop, studio]);
    const mine = { defaultProvider: 'provider', defaultModel: 'model-1' };
    const there = { environmentId: 'studio', defaultProvider: 'work', defaultModel: 'big', defaultOptions: { effort: 'high' }, worktree: true };
    expect(inbox.projects().map(({ workspace: _workspace, ...one }) => one)).toEqual([
      { id: 'project-1', title: 'website', environmentId: 'laptop', ...mine },
      { id: 'garden', title: 'Garden shop', ...there }, { id: 'project-1', title: 'website', ...there },
    ]);
    const { body } = await inbox.app.inject('/api/snapshot');
    expect(body).toContain('Garden shop');
    expect(body).not.toContain('/work/');
  });

  it('follow T3 while they come, change and go, and while a person changes its settings', async () => {
    const studio = await machine('studio');
    const { projects } = await dusk([studio]);
    const titles = () => projects().map((one) => one.title);
    expect(titles()).toEqual(['website']);
    studio.project(own('garden', 'Garden shop'));
    await vi.waitFor(() => expect(titles()).toEqual(['Garden shop', 'website']), PATIENT);
    studio.project({ id: 'garden', title: 'The garden shop' });
    await vi.waitFor(() => expect(titles()).toEqual(['The garden shop', 'website']), PATIENT);
    studio.set({ projectSettingsOverrides: { garden: { defaultThreadEnvMode: 'worktree' } } });
    await vi.waitFor(() => expect(projects().map((one) => one.worktree)).toEqual([true, undefined]), PATIENT);
    studio.update(SETTINGS, { type: 'providerStatuses', payload: { providers: [{ ...catalog, instanceId: 'other', enabled: true }] } });
    await vi.waitFor(() => expect(projects()[0].defaultProvider).toBe('other'), PATIENT);
    studio.update(SHELL, { kind: 'project.removed', projectId: 'garden' });
    await vi.waitFor(() => expect(titles()).toEqual(['website']), PATIENT);
  });

  it('keep their place with the start of a very long name', async () => {
    const studio = await machine('studio');
    studio.project({ id: 'garden', title: 'Garden shop '.repeat(1_000), workspaceRoot: '/work/garden' });
    const { projects } = await dusk([studio]);
    const [garden] = projects();
    expect(garden).toMatchObject({ id: 'garden', title: expect.stringMatching(/^Garden shop Garden shop .*…$/) });
    expect(garden.title).toHaveLength(1_000);
  });

  it('stay whole while T3 reads the repository of one of them', async () => {
    const studio = await machine('studio');
    studio.project(own('garden', 'Garden shop'));
    const { projects } = await dusk([studio]);
    studio.readRepositories();
    // The next change says that all before it has come.
    studio.project({ id: 'garden', title: 'The garden shop' });
    await vi.waitFor(() => expect(projects().map((one) => one.title)).toContain('The garden shop'), PATIENT);
    expect(projects()).toHaveLength(2);
  });

  it('leave out the archived, those of the exclusion list and those of a hidden workspace', async () => {
    const studio = await machine('studio');
    studio.project({ ...own('old', 'Old shop'), archivedAt: date });
    studio.project(own('private', 'Private notes'));
    const inbox = await dusk([studio], { excludeThreadTitlePatterns: ['private'] });
    expect(inbox.projects().map((one) => one.title)).toEqual(['website']);
    const sent = await inbox.start({ projectId: 'private' });
    expect(sent).toMatchObject({ status: 404, error: 'Studio no longer has that project. Pick another one.', dispatchFailedBeforeDelivery: true });
    const { contextId } = inbox.sync.buildSnapshot().contextVisibility!.contexts.find((one) => one.workspaceIds.includes(inbox.projects()[0].workspace))!;
    expect((await inbox.ask('PATCH', '/api/settings/contexts', { contextId, hidden: true })).status).toBe(200);
    expect(inbox.projects()).toEqual([]);
  });

  it('leave out a machine that can only be read, and one that is turned off', async () => {
    const studio = await machine('studio');
    const reading = await dusk([studio], { scopes: ['orchestration:read'] });
    expect(reading.projects()).toEqual([]);
    expect(await reading.start({})).toMatchObject({ status: 403, dispatchFailedBeforeDelivery: true,
      error: 'Studio can be read, but no thread can start there. Open Settings, Connections to allow it.' });
    await reading.close();
    const inbox = await dusk([studio]);
    expect(inbox.projects()).toHaveLength(1);
    await inbox.ask('PATCH', '/api/environments/studio', { enabled: false });
    expect(inbox.projects()).toEqual([]);
    expect(await inbox.start({})).toMatchObject({ status: 409, error: 'Studio is turned off in Connections. Turn it on there first.', dispatchFailedBeforeDelivery: true });
    expect(launches(studio)).toBe(0);
  });

  it('come from the history reader only while this computer\'s own T3 is not in Connections, or may only be read', async () => {
    const [laptop, studio] = [await machine('laptop'), await machine('studio')];
    const listed = ({ store, projects }: Awaited<ReturnType<typeof dusk>>) => {
      store.replaceProjects([{ id: 'from-history', title: 'From history', workspace: 'personal', defaultProvider: null, defaultModel: null }]);
      return projects().map((one) => `${one.title} on ${one.environmentId}`).sort();
    };
    const reading = await dusk([laptop], { reads: true, scopes: ['orchestration:read'] });
    expect(listed(reading)).toEqual(['From history on undefined']);
    await reading.close();
    const inbox = await dusk([studio], { reads: true });
    expect(listed(inbox)).toEqual(['From history on undefined', 'website on studio']);
    await inbox.pair(laptop);
    await inbox.online(laptop);
    expect(listed(inbox)).toEqual(['website on laptop', 'website on studio']);
    // The `t3` command needs a running T3 as well, so the history does not stand in for one that was closed.
    laptop.state.hangsUp = true;
    laptop.drop();
    const { environments } = await vi.waitFor(async () => {
      const said = await inbox.ask('GET', '/api/environments');
      expect(said.environments.find((one: { id: string }) => one.id === 'laptop').status).not.toBe('online');
      return said;
    }, PATIENT);
    expect(environments).toHaveLength(2);
    expect(listed(inbox)).toEqual(['website on laptop', 'website on studio']);
  });
});

describe('A start on another machine', () => {
  it('makes the thread there as T3 is set to, says how to open it, and notes it', async () => {
    const [laptop, studio] = [await machine('laptop'), await machine('studio')];
    studio.set({ defaultRuntimeMode: 'approval-required' });
    const inbox = await dusk([laptop, studio]);
    const { snapshot, ...sent } = await inbox.start({ title: 'Winter sale' });
    const [made] = studio.state.started;
    expect(sent).toEqual({ status: 200, ok: true, threadId: made.threadId, threadLink: `t3-thread://v2/studio/${made.threadId}` });
    expect(snapshot.projects).toHaveLength(2);
    // The page opens the new thread by this.
    expect(Object.keys(snapshot.t3.openIn.machines)).toEqual(['laptop', 'studio']);
    expect(made).toMatchObject({ projectId: 'project-1', title: 'Winter sale', runtimeMode: 'approval-required', workspaceStrategy: { type: 'root' },
      modelSelection: { instanceId: 'provider', model: 'model-1' }, initialMessage: { text: 'Build the winter sale page.' } });
    expect([launches(laptop), launches(studio)]).toEqual([0, 1]);
    expect(inbox.audits()).toEqual([{ summary: 'Started a thread in website on Studio: Winter sale', targetId: `@studio/${made.threadId}`, detail: 'Build the winter sale page.' }]);
    await vi.waitFor(() => expect(inbox.sync.buildSnapshot().workstreams.map((one) => one.title)).toContain('Winter sale'), PATIENT);
  });

  it('takes the plan the person picked, and says so when that machine no longer has it', async () => {
    const studio = await machine('studio');
    studio.state.plans = [catalog, { ...catalog, instanceId: 'work', models: [{ slug: 'big', name: 'Big', isCustom: false }] }];
    const inbox = await dusk([studio]);
    expect((await inbox.start({ provider: 'work', model: 'big' })).status).toBe(200);
    expect(studio.state.started[0].modelSelection).toEqual({ instanceId: 'work', model: 'big', options: [] });
    studio.update(SETTINGS, { type: 'providerStatuses', payload: { providers: [catalog] } });
    const press = randomUUID();
    expect(await inbox.start({ provider: 'work', model: 'big' }, press)).toMatchObject({
      status: 400, error: 'Studio no longer has the plan or the model you picked. Pick another one.', dispatchFailedBeforeDelivery: true });
    // Nothing went out, so the same press may go on with another plan.
    expect((await inbox.start({}, press)).status).toBe(200);
    expect(studio.state.started).toHaveLength(2);
  });

  it('takes every plan the list of this computer shows, and says so when one is signed out', async () => {
    const laptop = await machine('laptop');
    // T3 names no models for either. The list has those of this computer's files.
    const plans = (status: string) => [catalog, { ...catalog, instanceId: 'claudeAgent', driver: 'claudeAgent', displayName: 'Claude', models: [], auth: { status } }];
    laptop.state.plans = plans('unknown');
    const inbox = await dusk([laptop]);
    const { providers } = await inbox.ask('GET', '/api/providers/catalog?environment=laptop');
    const model = providers.find((one: { providerInstanceId: string }) => one.providerInstanceId === 'claudeAgent').models[0].id;
    const start = () => inbox.start({ environmentId: 'laptop', provider: 'claudeAgent', model });
    expect((await start()).status).toBe(200);
    expect(laptop.state.started[0].modelSelection).toMatchObject({ instanceId: 'claudeAgent', model });
    laptop.update(SETTINGS, { type: 'providerStatuses', payload: { providers: plans('unauthenticated') } });
    const signedOut = { status: 409, error: 'Claude is signed out on Laptop. Sign in there, or pick another plan.', dispatchFailedBeforeDelivery: true };
    expect(await start()).toEqual(signedOut);
    // The same when the person left the plan to T3, and T3 is set to that one.
    laptop.set({ defaultModelSelection: { instanceId: 'claudeAgent', model } });
    expect(await inbox.start({ environmentId: 'laptop' })).toEqual(signedOut);
    expect(launches(laptop)).toBe(1);
  });

  it('takes every project the machine lists, whatever its ID looks like', async () => {
    const studio = await machine('studio');
    const ids = ['garden%2Fshop', 'code/garden', 'garden-'.repeat(40)];
    ids.forEach((id, i) => studio.project(own(id, `Garden ${i}`)));
    const inbox = await dusk([studio]);
    for (const projectId of ids) expect((await inbox.start({ projectId })).status).toBe(200);
    expect(studio.state.started.map((one) => one.projectId)).toEqual(ids);
  });

  it('starts a worktree at the branch the project is on, by its name, as T3\'s own window does', async () => {
    const studio = await machine('studio');
    const inbox = await dusk([studio]);
    expect((await inbox.start({ worktree: 'HEAD', branch: 'winter-sale' })).status).toBe(200);
    expect(studio.state.started[0].workspaceStrategy).toEqual({ type: 'worktree', baseRef: 'main', branch: 'winter-sale', startFromOrigin: true });
    studio.state.calls.length = 0;
    expect((await inbox.start({ worktree: 'spring-sale' })).status).toBe(200);
    expect(studio.state.started[1].workspaceStrategy).toEqual({ type: 'worktree', baseRef: 'spring-sale', startFromOrigin: true });
    expect(studio.state.calls).not.toContain(FOLDER);
  });

  it('says why T3 made none without naming a folder, and the same press goes on once that is put right', async () => {
    const studio = await machine('studio');
    const inbox = await dusk([studio]);
    const press = randomUUID();
    const wrong = await inbox.start({ worktree: 'sprnig-sale' }, press);
    expect(wrong).toEqual({ status: 502, error: 'website on Studio has no branch or commit “sprnig-sale”. Pick another one to start from.', dispatchFailedBeforeDelivery: true });
    expect(await inbox.start({ worktree: 'spring-sale', branch: 'main' }, press)).toMatchObject({ status: 502, error: 'website on Studio already has a branch “main”. Pick another name.' });
    expect((await inbox.start({ worktree: 'spring-sale' }, press)).status).toBe(200);
    expect(studio.state.started).toHaveLength(1);
    expect(inbox.audits()).toHaveLength(1);
  });

  it.each([
    ['a git name that starts like a flag', { worktree: '--upload-pack=x' }, 400], ['a model without its plan', { model: 'model-1' }, 400],
    ['nothing written', { message: '  ' }, 400], ['a project ID with a path', { projectId: '../x' }, 400], ['a machine ID with a path', { environmentId: '../x' }, 400],
    ['a project ID the `t3` command could take for a path', { environmentId: undefined, projectId: 'code/garden' }, 400],
    ['a machine that is not in Connections', { environmentId: 'attic' }, 409], ['a title of the exclusion list', { title: 'My private list' }, 403],
  ])('sends nothing for %s', async (_what, body, status) => {
    const studio = await machine('studio');
    const inbox = await dusk([studio], { excludeThreadTitlePatterns: ['private'] });
    expect((await inbox.start(body)).status).toBe(status);
    expect(studio.state.calls).not.toContain(LAUNCH);
  });

  it('does not go out for a browser that was signed out meanwhile', async () => {
    const studio = await machine('studio');
    const inbox = await dusk([studio]);
    const signIns = new SignIns(inbox.store, '');
    const asked = { headers: {}, socket: {} } as Asked;
    const { id, secret } = signIns.make(asked, { device: 'iphone', browser: 'safari', tailscaleDevice: null });
    const reserve = inbox.store.assertWritable.bind(inbox.store);
    vi.spyOn(inbox.store, 'assertWritable').mockImplementationOnce(() => { signIns.end(id); return reserve(); });
    expect(await inbox.start({}, randomUUID(), { cookie: signIns.cookie(secret, asked) })).toEqual({ status: 409, error: SIGNED_OUT, dispatchFailedBeforeDelivery: true });
    expect(studio.state.started).toEqual([]);
  });
});

describe('A start through the t3 command of this computer', () => {
  /**
   * Dusk without a connection to T3 here, unless `machines` has it: it reads the history, and its `t3` command does
   * what `command` says.
   */
  async function alone(command: string, machines: StandIn[] = []) {
    const root = mkdtempSync(path.join(os.tmpdir(), 'new-thread-cli-'));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    const script = (name: string, text: string) => {
      const file = path.join(root, name);
      writeFileSync(file, `#!/bin/sh\n${text}\n`, { mode: 0o755 });
      return file;
    };
    const [ran, t3DataDir] = [path.join(root, 'ran'), path.join(root, 'userdata')];
    mkdirSync(t3DataDir);
    writeFileSync(path.join(t3DataDir, 'environment-id'), 'laptop');
    const inbox = await dusk(machines, {
      reads: true, t3DataDir, t3HistoryBin: script('reader', `printf '[{"project_id":"project-1","title":"Garden shop"}]'`),
      // Nothing but a start reads what it is given.
      t3CliBin: script('t3', `[ "$1 $2" = 'thread start' ] || exit 1\ncat > /dev/null; echo started >> ${ran}\n${command}`),
    });
    return { ...inbox, cli: path.join(root, 't3'), starts: () => (existsSync(ran) ? readFileSync(ran, 'utf8').trim().split('\n').length : 0),
      send: (body: object, press: string) => inbox.start({ environmentId: undefined, ...body }, press) };
  }

  it.each([
    ['has no plan set', 'Pass modelSelection: the project has no default model. orchestrator_capabilities lists providers and models.', {}, 'T3 has no plan set for Garden shop. Pick one.'],
    ['is not running', 'No running T3 Code server uses /home/dana/.t3/userdata. Start T3 Code, then retry.', {}, 'T3 is not running. Open it, then try again.'],
    ['does not know the branch', 'Base ref "spring" does not resolve to a commit in project "Garden shop" (/home/dana/code/garden-shop). No thread was created. Pass another baseRef.',
      { worktree: 'spring' }, 'Garden shop has no branch or commit “spring”. Pick another one to start from.'],
  ])('says so when T3 %s, and the same press goes on once that is put right', async (_what, said, body, error) => {
    const inbox = await alone(`echo '${said}' >&2; exit 1`);
    const press = randomUUID();
    for (const times of [1, 2]) {
      expect(await inbox.send(body, press)).toEqual({ status: 502, error, dispatchFailedBeforeDelivery: true });
      expect(inbox.starts()).toBe(times);
    }
  });

  it('is not known to have failed when T3 says something else', async () => {
    const inbox = await alone(`echo 'Something new went wrong.' >&2; exit 1`);
    const press = randomUUID();
    expect(await inbox.send({}, press)).toEqual({ status: 502, error: 'Something new went wrong.' });
    expect((await inbox.send({}, press)).status).toBe(409);
    expect(inbox.starts()).toBe(1);
  });

  it('names no folder, whether T3 cannot be reached or the command is not there', async () => {
    const inbox = await alone(`echo 'connect ENOENT /home/dana/.t3/userdata/server.sock' >&2; exit 1`);
    const press = randomUUID();
    expect(await inbox.send({}, press)).toEqual({ status: 502, error: 'connect ENOENT …', dispatchFailedBeforeDelivery: true });
    rmSync(inbox.cli);
    expect(await inbox.send({}, press)).toEqual({ status: 502, error: T3_COMMAND_MISSING, dispatchFailedBeforeDelivery: true });
  });

  /** Dusk with the T3 of this computer connected, until its pairing `goes`. Then the same projects come from the history. */
  async function beside() {
    const laptop = await machine('laptop');
    const inbox = await alone(`echo '{"threadId":"thread-of-the-command"}'`, [laptop]);
    return { ...inbox, laptop, goes: async () => {
      expect((await inbox.app.inject({ method: 'DELETE', url: '/api/environments/laptop' })).statusCode).toBe(200);
      const fromHistory = { id: 'project-1', title: 'Garden shop', workspace: 'personal', defaultProvider: null, defaultModel: null };
      inbox.store.replaceProjects([fromHistory]);
      expect(inbox.projects()).toEqual([fromHistory]);
    } };
  }

  it('waits for the person\'s word when the same press went over the connection before and its answer got lost', async () => {
    const inbox = await beside();
    const press = randomUUID();
    inbox.laptop.state.loses = 'answer';
    expect(await inbox.start({ environmentId: 'laptop' }, press)).toMatchObject({ status: 503, mayHaveArrived: true });
    expect(inbox.laptop.state.started).toHaveLength(1);
    await inbox.goes();
    for (let i = 0; i < 2; i++) {
      expect(await inbox.send({}, press)).toEqual({ status: 409, error: 'An earlier try may have started it already.', mayHaveArrived: true });
    }
    expect(inbox.starts()).toBe(0);
    // They have looked in T3, and the thread is not there.
    expect(await inbox.send({ confirmNotDelivered: true }, press)).toMatchObject({ status: 200, threadId: 'thread-of-the-command' });
    expect(inbox.starts()).toBe(1);
  });

  it('does not run for a press that T3 has confirmed over the connection, and says which thread it made', async () => {
    const inbox = await beside();
    const press = randomUUID();
    const { threadId } = await inbox.start({ environmentId: 'laptop' }, press);
    await inbox.goes();
    for (const more of [{}, { confirmNotDelivered: true }]) {
      expect(await inbox.send(more, press)).toMatchObject({ status: 200, threadId, threadLink: `t3-thread://v2/laptop/${threadId}` });
    }
    expect(inbox.starts()).toBe(0);
  });

  it('does not run while the same press is on its way over the connection, and waits for that answer', async () => {
    const inbox = await beside();
    const press = randomUUID();
    const launch = RpcClient.prototype.launch;
    const slow = vi.spyOn(RpcClient.prototype, 'launch').mockImplementation(async function (this: RpcClient, command) {
      await new Promise((go) => setTimeout(go, 200));
      return launch.call(this, command);
    });
    const over = inbox.start({ environmentId: 'laptop' }, press);
    await vi.waitFor(() => expect(slow).toHaveBeenCalled(), PATIENT);
    const [first, second] = await Promise.all([over, inbox.send({ confirmNotDelivered: true }, press)]);
    expect([first.threadId, second.threadId]).toEqual(Array(2).fill(inbox.laptop.state.started[0].threadId));
    expect(inbox.starts()).toBe(0);
  });

  it('runs at once for another press, and for one that T3 refused over the connection', async () => {
    const inbox = await beside();
    const press = randomUUID();
    expect(await inbox.start({ environmentId: 'laptop', worktree: 'sprnig-sale' }, press)).toMatchObject({ status: 502, dispatchFailedBeforeDelivery: true });
    await inbox.goes();
    expect((await inbox.send({}, press)).status).toBe(200);
    expect((await inbox.send({}, randomUUID())).status).toBe(200);
    expect(inbox.starts()).toBe(2);
  });
});

describe('One press starts one thread', () => {
  const words = (t3: StandIn, made = t3.state.started[0]) => made.initialMessage.text;

  it.each(['answer', 'command'] as const)('when the %s gets lost and the person presses again', async (loses) => {
    const studio = await machine('studio');
    const inbox = await dusk([studio]);
    const press = randomUUID();
    studio.state.loses = loses;
    const lost = await inbox.start({}, press);
    expect(lost).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
    expect(lost.dispatchFailedBeforeDelivery).toBeUndefined();
    expect(inbox.audits()).toEqual([]);
    await inbox.online(studio);
    const { snapshot: _state, ...again } = await inbox.start({}, press);
    expect(again).toMatchObject({ status: 200, ok: true, threadId: studio.state.started[0].threadId });
    // And once more, as a second window would.
    expect((await inbox.start({}, press)).threadId).toBe(again.threadId);
    expect(studio.state.started).toHaveLength(1);
    expect(words(studio)).toBe('Build the winter sale page.');
    expect(launches(studio)).toBe(2);
    expect(inbox.audits()).toHaveLength(1);
  });

  it('when T3 made the thread and says only that something failed', async () => {
    const studio = await machine('studio');
    const inbox = await dusk([studio]);
    const press = randomUUID();
    studio.state.loses = 'reason';
    const lost = await inbox.start({}, press);
    expect(lost).toEqual({ status: 502, error: 'T3 on Studio stopped before the thread was ready, and gave no reason.', mayHaveArrived: true });
    expect(await inbox.start({}, press)).toMatchObject({ status: 200, threadId: studio.state.started[0].threadId });
    expect(studio.state.started).toHaveLength(1);
  });

  it('when the answer gets lost and T3 then refuses to say how it is set', async () => {
    const studio = await machine('studio');
    const inbox = await dusk([studio]);
    const press = randomUUID();
    studio.state.loses = 'answer';
    await inbox.start({}, press);
    await inbox.online(studio);
    vi.spyOn(RpcClient.prototype, 'newThreadConfig').mockRejectedValueOnce(new HostError('T3 refused the request.', 502));
    const again = await inbox.start({}, press);
    expect(again).toMatchObject({ status: 409, mayHaveArrived: true });
    expect(again.dispatchFailedBeforeDelivery).toBeUndefined();
    expect((await inbox.start({}, press)).status).toBe(200);
    expect(studio.state.started).toHaveLength(1);
  });

  it('also when Dusk was restarted in between', async () => {
    const studio = await machine('studio');
    const first = await dusk([studio]);
    const press = randomUUID();
    studio.state.loses = 'answer';
    expect((await first.start({}, press)).mayHaveArrived).toBe(true);
    await first.close();
    const second = await dusk([studio], { dbPath: first.dbPath });
    expect((await second.start({}, press)).status).toBe(200);
    await second.close();
    const third = await dusk([studio], { dbPath: first.dbPath });
    // T3 has confirmed it, so nothing goes out for it any more.
    expect(await third.start({}, press)).toMatchObject({ status: 200, threadId: studio.state.started[0].threadId });
    expect([studio.state.started.length, launches(studio)]).toEqual([1, 2]);
  });

  it('also when the computer restarted during it, and another program has the old number of this process', async () => {
    const studio = await machine('studio');
    const inbox = await dusk([studio]);
    const press = randomUUID();
    studio.state.loses = 'answer';
    await inbox.start({}, press);
    await inbox.online(studio);
    expect(inbox.store.db.prepare(`UPDATE client_request_reservations SET status = 'in_flight', owner_pid = ?`).run(process.ppid).changes).toBe(1);
    expect(await inbox.start({}, press)).toMatchObject({ status: 200, threadId: studio.state.started[0].threadId });
    expect([studio.state.started.length, launches(studio)]).toEqual([1, 2]);
    // It is on record as done, so nothing goes out for it any more.
    expect((await inbox.start({}, press)).status).toBe(200);
    expect(launches(studio)).toBe(2);
  });

  it('also when two pages send it at once', async () => {
    const studio = await machine('studio');
    const inbox = await dusk([studio]);
    const press = randomUUID();
    const both = await Promise.all([inbox.start({}, press), inbox.start({}, press)]);
    expect(both.map((one) => [one.status, one.threadId])).toEqual(Array(2).fill([200, studio.state.started[0].threadId]));
    expect([launches(studio), inbox.audits().length]).toEqual([1, 1]);
  });

  it('and other words or another machine are a thread of their own', async () => {
    const [laptop, studio] = [await machine('laptop'), await machine('studio')];
    const inbox = await dusk([laptop, studio]);
    const press = randomUUID();
    const ids = [await inbox.start({}, press), await inbox.start({ message: 'Build the spring page.' }, press), await inbox.start({ environmentId: 'laptop' }, press)];
    expect(new Set(ids.map((one) => one.threadId)).size).toBe(3);
    expect([laptop.state.started.length, studio.state.started.length]).toEqual([1, 2]);
  });

  it('waits while the machine sleeps, says that nothing went out, and starts it once the machine is back', async () => {
    const studio = await machine('studio');
    const inbox = await dusk([studio]);
    const press = randomUUID();
    studio.state.hangsUp = true;
    studio.drop();
    await vi.waitFor(async () => expect((await inbox.ask('GET', '/api/environments')).environments[0].status).not.toBe('online'), PATIENT);
    // Its projects stay on the list, and the machine's state says why none of them can be used.
    expect(inbox.projects()).toHaveLength(1);
    const away = await inbox.start({}, press);
    expect(away).toEqual({ status: 503, error: 'Studio cannot be reached right now.', repeat: true, dispatchFailedBeforeDelivery: true });
    studio.state.hangsUp = false;
    await inbox.online(studio);
    expect((await inbox.start({}, press)).status).toBe(200);
    expect(launches(studio)).toBe(1);
  });

  it('is not known to be nowhere after a lost answer and a machine that went away', async () => {
    const studio = await machine('studio');
    const inbox = await dusk([studio]);
    const press = randomUUID();
    studio.state.loses = 'answer';
    await inbox.start({}, press);
    studio.state.hangsUp = true;
    await vi.waitFor(async () => expect((await inbox.ask('GET', '/api/environments')).environments[0].status).not.toBe('online'), PATIENT);
    expect(await inbox.start({}, press)).toMatchObject({ status: 503, repeat: true, mayHaveArrived: true });
  });
});

describe('The plans of one machine', () => {
  it('are those its own T3 names, with the room it says they have', async () => {
    const [laptop, studio] = [await machine('laptop'), await machine('studio')];
    const work = { ...catalog, instanceId: 'work', driver: 'claudeAgent', displayName: 'Work', models: [{ slug: 'big', name: 'Big', isCustom: false }],
      usageLimits: { windows: [{ id: 'seven_day', kind: 'weekly', label: 'Week', usedPercent: 70, resetsAt: '2099-01-01T00:00:00.000Z' }] } };
    studio.state.plans = [work, { ...work, instanceId: 'home', auth: { status: 'unauthenticated' } }];
    const inbox = await dusk([laptop, studio]);
    const plans = async (url: string): Promise<{ providerInstanceId: string; status: string }[]> => (await inbox.ask('GET', url)).providers;
    const named = async (url: string) => (await plans(url)).map((one) => one.providerInstanceId);
    expect((await plans('/api/providers/catalog?environment=studio')).map((one) => [one.providerInstanceId, one.status])).toEqual([['work', 'unknown'], ['home', 'signed_out']]);
    expect(await named('/api/providers/catalog?environment=laptop')).toEqual(['provider']);
    expect((await inbox.ask('GET', '/api/providers/room?environment=studio')).rooms).toMatchObject({ work: { headroomPct: 30, exhausted: false } });
    expect((await inbox.ask('GET', '/api/providers/catalog?environment=attic')).status).toBe(404);
    expect((await inbox.ask('GET', '/api/providers/room?environment=attic')).status).toBe(404);
    // Away, its plans are still known, and nobody can say how much is left.
    studio.state.hangsUp = true;
    studio.drop();
    await vi.waitFor(async () => expect((await inbox.ask('GET', '/api/providers/room?environment=studio')).rooms).toEqual({}), PATIENT);
    expect(await named('/api/providers/catalog?environment=studio')).toEqual(['work', 'home']);
  });
});

describe('What a thread on another machine runs on', () => {
  const work = { ...catalog, instanceId: 'work', driver: 'claudeAgent', displayName: 'Work', models: [
    { slug: 'big', name: 'Big', isCustom: false, capabilities: { optionDescriptors: [
      { id: 'effort', label: 'Effort', type: 'select', options: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High', isDefault: true }] },
    ] } },
    { slug: 'small', name: 'Small', isCustom: false },
  ] };
  const thread = '@studio/same-thread';
  /** Dusk with Studio, whose thread runs on one of its two plans, and a person who sets what that runs on. */
  async function studioWith(shell: object = {}, options: Parameters<typeof dusk>[1] = {}) {
    const studio = await machine('studio');
    studio.state.plans = [catalog, work];
    studio.state.shell = shell;
    const inbox = await dusk([studio], options);
    const runOn = (provider: string, model: string, more: object = {}, id = thread) =>
      inbox.ask('POST', `/api/threads/${encodeURIComponent(id)}/configure`, { provider, model, ...more });
    const shown = (snapshot = inbox.sync.buildSnapshot()) => {
      const { activeProvider, activeModel, activeOptions } = snapshot.workstreams.find((one: { threadId: string }) => one.threadId === thread)!;
      return [activeProvider, activeModel, activeOptions];
    };
    await vi.waitFor(() => shown(), PATIENT);
    return { studio, inbox, runOn, shown, sent: () => studio.state.runOn.map(({ threadId, modelSelection }) => [threadId, modelSelection]) };
  }

  it('is set in its T3, and the page shows it with the answer, before the list of that T3 says so', async () => {
    const { studio, inbox, runOn, shown, sent } = await studioWith();
    expect(shown()).toEqual(['provider', 'model-1', undefined]);
    let goOn = () => {};
    studio.state.runOnGate = new Promise((resolve) => { goOn = resolve; });
    const { status, snapshot } = await runOn('work', 'big', { options: { effort: 'high' } });
    expect([status, shown(snapshot)]).toEqual([200, ['work', 'big', { effort: 'high' }]]);
    expect(sent()).toEqual([['same-thread', { instanceId: 'work', model: 'big', options: [{ id: 'effort', value: 'high' }] }]]);
    // Recent activity names the thread, and the plan as the list of that machine does.
    expect(inbox.store.listRecentAudit()).toContainEqual(expect.objectContaining({ action: 'switch_subscription', targetId: thread, summary: 'Model set for Build a layout', detail: 'Work, Big, High' }));
    // Nobody wrote anything there.
    expect(studio.state.sent).toEqual([]);
    goOn();
    // That list stays the one that counts: a person sets the model in T3 itself.
    studio.update(SHELL, { kind: 'thread.updated', thread: { ...studio.state.shell, modelSelection: { model: 'small' } } });
    await vi.waitFor(() => expect(shown()).toEqual(['work', 'small', undefined]), PATIENT);
  });

  it('keeps what else is set, such as the fast mode, as long as the model stays', async () => {
    const options = [{ id: 'effort', value: 'low' }, { id: 'fastMode', value: true }, { id: 'contextWindow', value: '1m' }];
    const { runOn, sent } = await studioWith({ providerInstanceId: 'work', modelSelection: { model: 'big', options } });
    await runOn('work', 'big', { options: { effort: 'high' } });
    await runOn('work', 'small');
    expect(sent().map(([, { model, options }]) => [model, options])).toEqual([['big', [...options.slice(1), { id: 'effort', value: 'high' }]], ['small', []]]);
  });

  it('goes back to all that was set before, also on a model that T3 no longer lists', async () => {
    const before = { instanceId: 'work', model: 'last-year', options: [{ id: 'fastMode', value: true }, { id: 'effort', value: 'high' }] };
    const { studio, runOn, shown, sent } = await studioWith({ providerInstanceId: 'work', modelSelection: before });
    expect((await runOn('provider', 'model-1')).status).toBe(200);
    expect((await runOn('work', 'last-year', { options: { effort: 'high' } })).status).toBe(200);
    expect(sent().at(-1)).toEqual(['same-thread', before]);
    // A person set another one in T3 since then, so the one from before is as gone as any that T3 does not list.
    studio.update(SHELL, { kind: 'thread.updated', thread: { ...studio.state.shell, modelSelection: { model: 'small' } } });
    await vi.waitFor(() => expect(shown()[1]).toBe('small'), PATIENT);
    expect(await runOn('work', 'last-year')).toMatchObject({ status: 400, error: 'Studio no longer has the plan or the model you picked. Pick another one.' });
    expect(sent()).toHaveLength(2);
  });

  it('goes back to an effort that nobody had set', async () => {
    const { runOn, shown } = await studioWith({ providerInstanceId: 'work', modelSelection: { model: 'big' } });
    await runOn('work', 'big', { options: { effort: 'low' } });
    expect(shown()).toEqual(['work', 'big', { effort: 'low' }]);
    await runOn('work', 'big');
    expect(shown()).toEqual(['work', 'big', undefined]);
  });

  it('goes back behind several changes, when somebody presses Undo in an older notice', async () => {
    const fast = { id: 'fastMode', value: true };
    const { studio, runOn, shown, sent } = await studioWith({ providerInstanceId: 'work', modelSelection: { model: 'last-year', options: [fast] } });
    await runOn('work', 'big', { options: { effort: 'low' } });
    await runOn('work', 'big', { options: { effort: 'high' } });
    expect((await runOn('work', 'last-year')).status).toBe(200);
    expect(sent().at(-1)).toEqual(['same-thread', { instanceId: 'work', model: 'last-year', options: [fast] }]);
    // Somebody sets an effort in T3, and then one is set from here. No notice goes back to no effort, but the page may ask for it.
    studio.update(SHELL, { kind: 'thread.updated', thread: { ...studio.state.shell, modelSelection: { model: 'big', options: [{ id: 'effort', value: 'low' }, fast] } } });
    await vi.waitFor(() => expect(shown()[1]).toBe('big'), PATIENT);
    await runOn('work', 'big', { options: { effort: 'high' } });
    await runOn('work', 'big');
    expect(sent().at(-1)).toEqual(['same-thread', { instanceId: 'work', model: 'big', options: [fast] }]);
  });

  it('changes its plan only once the agent is done, and says so', async () => {
    const { studio, runOn, shown, sent } = await studioWith({ providerInstanceId: 'work', modelSelection: { model: 'big' }, status: 'running', latestRunId: 'run-9', activeRunId: 'run-9' });
    expect(await runOn('provider', 'model-1')).toEqual({ status: 409, error: 'The agent is at work in this thread. Change the plan or the model when it is done.' });
    expect(shown()).toEqual(['work', 'big', undefined]);
    // Another model of the same plan needs no new session with some agents. T3 takes it meanwhile then.
    expect((await runOn('work', 'small')).status).toBe(200);
    studio.update(SHELL, { kind: 'thread.updated', thread: { ...studio.state.shell, status: 'completed', activeRunId: null } });
    expect((await runOn('provider', 'model-1')).status).toBe(200);
    expect(sent()).toHaveLength(2);
  });

  it('stays as it is when T3 does not take it, and the page says why', async () => {
    const { studio, inbox, runOn, shown, sent } = await studioWith();
    // T3 has turned that plan off a moment ago.
    studio.state.plans = [catalog, { ...work, enabled: false }];
    expect(await runOn('work', 'big')).toEqual({ status: 502, error: 'T3 on Studio did not take that. Set it there.' });
    expect(await runOn('work', 'big', { options: { effort: 'enormous' } })).toMatchObject({ status: 400 });
    expect(await runOn('work', 'big', {}, '@studio/another-thread')).toEqual({ status: 404, error: 'Thread unavailable.' });
    expect(await runOn('work', 'big', {}, '@attic/same-thread')).toEqual({ status: 409, error: 'That machine is no longer in Connections.' });
    studio.state.hangsUp = true;
    studio.drop();
    await vi.waitFor(async () => expect(await runOn('work', 'big')).toEqual({ status: 503, error: 'Studio cannot be reached right now.' }), PATIENT);
    expect([sent(), shown()]).toEqual([[], ['provider', 'model-1', undefined]]);
    expect(inbox.store.listRecentAudit().filter(({ action }) => action === 'switch_subscription')).toEqual([]);
  });

  it('is not known when the answer gets lost, and the page then shows what T3 has', async () => {
    const { studio, inbox, runOn, shown } = await studioWith();
    studio.state.loses = 'answer';
    expect(await runOn('work', 'big')).toEqual({ status: 503, error: 'Studio cannot be reached right now.' });
    await inbox.online(studio);
    await vi.waitFor(() => expect(shown()).toEqual(['work', 'big', undefined]), PATIENT);
  });

  it('counts as set, also when Recent activity cannot take the entry', async () => {
    const { inbox, runOn, sent } = await studioWith();
    vi.spyOn(inbox.store, 'recordAudit').mockImplementation(() => { throw new Error('The disk is full.'); });
    expect((await runOn('work', 'big')).status).toBe(200);
    expect(sent()).toHaveLength(1);
  });

  it('is only shown while this device may read that T3, and not answer', async () => {
    const { runOn, sent } = await studioWith({}, { scopes: ['orchestration:read'] });
    expect(await runOn('work', 'big')).toMatchObject({ status: 403, error: expect.stringContaining('Studio can be read, but not answered.') });
    expect(sent()).toEqual([]);
  });
});
