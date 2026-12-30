import { describe, expect, it } from 'vitest';
import {
  alertKind, alertWords, BRAND, CARDS_STAY, getActionableHealthSummary, planCheckId,
  type ConnectorSetupResponse, type ConnectorSetupService, type HealthCheck, type MachineHealth, type SubscriptionStatus, type T3Health,
  type T3Plan, type TidyingFault, type WhatsAppStatusResponse,
} from '@dusk/shared';
import {
  agoWords, clockWords, computerRows, healthEntries, healthHeadline, machineWords, planRows, toolRows,
} from '../health-words';

// Times are made on the viewer's own clock, because that is the clock the page shows.
const NOW = new Date(2026, 11, 23, 14, 30).getTime();
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();

const check = (patch: Partial<HealthCheck>): HealthCheck => ({
  id: 'connector:x', category: 'connector', name: 'X', state: 'ok', summary: 'Fine', detail: null, repairHint: null,
  lastCheckedAt: at(1), lastSuccessAt: null, ...patch,
});
const machine = (name: string, patch: Partial<MachineHealth> = {}): MachineHealth => ({
  id: name.toLowerCase(), name, kind: 'desktop', thisDevice: false, state: 'connected', route: 'local', reason: null, silent: false, lastSuccessAt: null, ...patch,
});
const studio = (patch: Partial<MachineHealth> = {}) => machine('Studio', { thisDevice: true, ...patch });
const t3 = (machines: MachineHealth[], patch: Partial<T3Health> = {}): T3Health => ({ state: 'connected', otherProfile: false, machines, ...patch });
const subscription = (patch: Partial<SubscriptionStatus>): SubscriptionStatus => ({
  id: 'plan', name: 'Claude', provider: 'claudeAgent', providerId: 'claudeAgent', state: 'can_serve', canServe: true, fiveHourPct: null, sevenDayPct: null,
  fiveHourResetsAt: null, sevenDayResetsAt: null, runs24h: 0, failedRuns24h: 0, routingOrder: 1, isLastResort: false, updatedAt: at(1), ...patch,
});
const ROOM: T3Plan['quota'] = { headroomPct: null, fiveHourUsedPct: null, sevenDayUsedPct: null, exhausted: false, healthy: true, source: null, note: null, resetsAt: null };
const entriesOf = (state: { health?: HealthCheck[]; subscriptions?: SubscriptionStatus[]; t3?: T3Health; tidyingFault?: TidyingFault }) => {
  const summary = getActionableHealthSummary({ health: [], subscriptions: [], ...state });
  const entries = healthEntries(summary);
  // The number on the badge is the number of entries, whatever is wrong.
  expect(entries).toHaveLength(summary.count);
  return entries;
};

describe('what needs a look', () => {
  it('names a T3 that is missing, on another profile, or silent on this computer', () => {
    expect(entriesOf({ t3: t3([], { state: 'missing' }) })).toMatchObject([{
      tone: 'urgent', title: 'T3 is not connected', fix: { text: 'Connect T3', to: 'connections' },
    }]);
    expect(entriesOf({ t3: t3([studio({ state: 'asleep', silent: true })], { state: 'offline', otherProfile: true }) })).toMatchObject([{
      title: `${BRAND.name} was set up with another T3`, fix: null,
    }]);
    expect(entriesOf({ t3: t3([studio({ state: 'asleep', silent: true })], { state: 'offline' }) })).toMatchObject([{
      title: 'T3 on Studio does not answer', line: `If T3 is closed there, open it. ${BRAND.name} connects by itself.`, fix: null,
    }]);
    // While its history is read, its threads are on the page all the same.
    expect(entriesOf({ t3: t3([studio({ state: 'history', silent: true })]) })).toMatchObject([{
      title: 'T3 on Studio does not answer',
      line: `Its threads show, but you cannot answer them. If T3 is closed there, open it. ${BRAND.name} connects by itself.`, fix: null,
    }]);
  });

  it('says what keeps T3 on this computer out while it was never paired, with the button to Connections', () => {
    const never = studio({ state: 'history', silent: true, reason: 'It could not be connected. Try again.' });
    expect(entriesOf({ t3: t3([never]) })).toMatchObject([{
      title: 'Threads on Studio cannot be answered',
      line: `They show, but ${BRAND.name} cannot connect to T3 there. It could not be connected. Try again.`, fix: { to: 'connections' },
    }]);
    expect(machineWords(never)).toMatchObject({ state: 'Cannot be answered', tone: 'high', line: never.reason });
  });

  it('says of what only the agents read whether it was read in part or not at all, and promises no new try', () => {
    const row = (state: HealthCheck['state']) => entriesOf({ health: [check({ id: 'vault-connector:notes', name: 'Notes', state })] })[0];
    expect(row('degraded')).toMatchObject({ title: 'Notes was not read in full', tone: 'high' });
    expect(row('broken')).toMatchObject({ title: 'Notes does not work', tone: 'urgent' });
    expect(row('unknown')).toMatchObject({ title: 'Notes was not checked yet', tone: 'high' });
    expect(row('degraded').line + row('broken').line + row('unknown').line).not.toContain('tries again');
  });

  it('names each machine that must be connected again, with the reason and the button to it', () => {
    const reason = 'Its T3 ended this connection.';
    const entries = entriesOf({ t3: t3([studio(), machine('Laptop', { state: 'refused', reason }), machine('Attic', { state: 'asleep', silent: true })]) });
    expect(entries).toMatchObject([{
      title: 'Connect Laptop again', line: 'Its T3 ended this connection. Nothing new comes in from it until then.',
      fix: { text: 'Connect it again', to: 'connections' },
    }]);
  });

  it('says in plain words what is wrong with a tool, never the code or the text of the error', () => {
    const health = [
      check({ id: 'connector:linear', name: 'Linear', state: 'broken', summary: 'Linear HTTP 401', repairHint: 'Check the key in linear.key' }),
      check({ id: 'linked:github', name: 'GitHub account', state: 'broken', summary: 'Sign in to GitHub again in Settings.' }),
      check({ id: 'connector:plane', name: 'Plane', state: 'broken', summary: 'connect ECONNREFUSED 127.0.0.1:9' }),
      check({ id: 'linked:jira', name: 'Jira account', state: 'degraded', summary: 'Jira did not answer. HTTP 503' }),
    ];
    const entries = entriesOf({ health });
    expect(entries.map((entry) => [entry.tone, entry.title, entry.fix?.to ?? null])).toEqual([
      ['urgent', 'Linear does not accept the key', 'connectors'],
      ['urgent', 'Connect GitHub again', 'connectors'],
      ['urgent', 'Nothing new from Plane for a while', 'connectors'],
      ['high', 'Jira could not be read', null],
    ]);
    expect(entries.map((entry) => entry.picture)).toMatchObject([{ tool: 'linear' }, { tool: 'github' }, { tool: 'plane' }, { tool: 'jira' }]);
    expect(JSON.stringify(entries)).not.toMatch(/HTTP|40\d|50\d|ECONN|127\.0|\.key/);
  });

  it('says the words a read has of its own from the first minute on, not only once it is an alert', () => {
    const detail = 'Nobody in Plane has the name or email you set. Add your email.';
    const plane = { id: 'connector:plane', name: 'Plane Tracker', summary: 'Plane operator could not be matched in members', detail };
    const lines = (['degraded', 'broken'] as const).map((state) => entriesOf({ health: [check({ ...plane, state })] })[0].line);
    expect(lines).toEqual([detail, detail]);
  });

  it('leads to Settings from the first minute on when the words of a read say to connect it with a key', () => {
    const detail = `Jira did not answer. ${BRAND.name} tries again by itself. If this stays, disconnect Jira, then connect it with a key.`;
    const jira = check({ id: 'linked:jira', name: 'Jira account', state: 'degraded', summary: `Jira did not answer. ${CARDS_STAY}`, detail });
    expect(entriesOf({ health: [jira] })).toMatchObject([{ title: 'Jira could not be read', line: detail, fix: { text: 'Open Jira in Settings', to: 'connectors' } }]);
    // What goes into a file is not put right there.
    const plane = check({ id: 'connector:plane', name: 'Plane Tracker', state: 'degraded', summary: 'No match', detail: 'Put your Plane email into workspaces.json.' });
    expect(entriesOf({ health: [plane] })).toMatchObject([{ line: plane.detail, fix: null }]);
  });

  it('says of an alert what its card in the Inbox says, and asks for no new sign-in where none was refused', () => {
    const health = [
      check({ id: 'sub-auth:gemini', category: 'host', name: 'Subscription Auth: gemini', state: 'broken' }),
      check({ id: 'linked:github', name: 'GitHub account', state: 'broken', summary: 'GitHub no longer accepts this sign-in.' }),
      check({ id: 'linked:gitlab', name: 'GitLab account', state: 'broken', summary: `GitLab did not answer. ${CARDS_STAY}` }),
      check({ id: 'vault-connector:notes', name: 'Notes', state: 'broken', summary: 'Notes: unauthorized' }),
      check({ id: 'vault-connector:mail', name: 'Mail', state: 'broken', summary: 'Mail: failed' }),
    ];
    const cards = health.map((row) => alertWords(row, alertKind(row) === 'auth_grant'));
    expect(entriesOf({ health }).map(({ title, line }) => [title, line])).toEqual(cards.map(({ title, line }) => [title, line]));
    expect(cards.map(({ title }) => title)).toEqual([
      'Sign in to Gemini again', 'Connect GitHub again', 'Nothing new from GitLab for a while', 'Sign in to Notes again', 'Mail does not work',
    ]);
    // A plan without a row of its own is called the same.
    expect(entriesOf({ subscriptions: [subscription({ state: 'signed_out', name: 'gemini' })] })).toMatchObject([{ title: 'Sign in to Gemini again' }]);
  });

  it('says what is missing of a tool that was read only in part', () => {
    const of = (patch: Partial<HealthCheck>) => {
      const [{ title, line, fix }] = entriesOf({ health: [check({ state: 'degraded', ...patch })] });
      expect(fix).toBeNull();
      return [title, line];
    };
    // The texts as the server writes them.
    expect(of({ id: 'linked:gitlab', name: 'GitLab account', summary: '2 items need you. 1 to-do could not be read.' }))
      .toEqual(['Not everything in GitLab could be read', `1 to-do could not be read. ${BRAND.name} tries again by itself.`]);
    const linear = { id: 'connector:linear', name: 'Linear Tracker' };
    const partial = 'Linear read partial: 12 open items synced, and some it sent incomplete';
    expect(of({ ...linear, summary: `${partial} keep their last good rows until Linear sends them whole` }))
      .toEqual(['Not everything in Linear could be read', `What could not be read shows as it was. ${BRAND.name} tries again by itself.`]);
    for (const rest of ['', ', and the list it sent may lack some']) {
      expect(of({ ...linear, summary: `${partial} were left out${rest}` })[1]).toMatch(/^What could not be read is missing here\./);
    }
    expect(of({ ...linear, summary: 'Linear read partial: 12 open items synced, and the list it sent may lack some' })[1])
      .toMatch(/^What could not be read shows as it was\./);
    expect(of({ id: 'connector:plane', name: 'Plane Tracker', summary: 'Plane partial sync failed (Payments: HTTP 500)' })[1])
      .toMatch(/^What could not be read shows as it was\./);
    // One project that refuses says nothing about the key: the others were read.
    expect(entriesOf({ health: [check({ id: 'connector:plane', name: 'Plane Tracker', state: 'broken', summary: 'Plane partial sync failed (PAY issues HTTP 403)' })] }))
      .toMatchObject([{ title: 'Not everything in Plane could be read', tone: 'urgent', fix: { to: 'connectors' } }]);
  });

  it('is not green while the open questions of T3 cannot be read', () => {
    const unread = check({ id: 't3:runtime-requests', name: 'T3 requests', state: 'degraded', summary: 'Could not read pending T3 requests' });
    expect(entriesOf({ t3: t3([studio()]), health: [unread] })).toMatchObject([{
      title: "T3's open questions could not be read", line: `An agent that waits for you may be missing. ${BRAND.name} tries again by itself.`,
      picture: { icon: 't3' }, tone: 'high', fix: null,
    }]);
  });

  it('names a plan, a WhatsApp and a history that cannot be read', () => {
    const health = [
      check({ id: 'sub-auth:claude-work', category: 'host', name: 'Claude Code', state: 'broken' }),
      check({ id: 'connector:whatsapp', name: 'WhatsApp', state: 'broken', detail: 'needs_full_disk_access' }),
      check({ id: 'connector:whatsapp-bridge', name: 'WhatsApp bridge', state: 'degraded', lastSuccessAt: new Date(2026, 11, 23, 9, 5).toISOString() }),
      check({ id: 't3:history-reader', name: 'T3 history', state: 'broken' }),
      check({ id: 'linked:collection', name: 'Saved keys and sign-ins', state: 'broken' }),
      check({ id: 'connector:notes', name: 'Notes', state: 'unknown' }),
    ];
    expect(entriesOf({ health }).map((entry) => entry.title)).toEqual([
      'Sign in to claude-work again', `macOS no longer lets ${BRAND.name} read WhatsApp`, "T3's history could not be read",
      `${BRAND.name} cannot open your saved keys and sign-ins`,
      'No new WhatsApp messages for a while', 'Notes was not checked yet',
    ]);
    // A read that failed on its own, also for a reason this page does not know, is tried again without the person.
    for (const detail of ['unreadable', 'a reason of a later version']) {
      expect(entriesOf({ health: [check({ id: 'connector:whatsapp', state: 'degraded', detail })] })).toMatchObject([
        { title: `${BRAND.name} could not read WhatsApp's chats`, tone: 'high', fix: null },
      ]);
    }
    const signedOut = entriesOf({ subscriptions: [subscription({ state: 'signed_out', name: 'Codex' })] });
    expect(signedOut).toMatchObject([{ title: 'Sign in to Codex again', tone: 'urgent' }]);
  });

  it('names the plan picked for tidying while it cannot run, what tidying does meanwhile, and leads to the plans', () => {
    const fault = (quota: Partial<T3Plan['quota']>, covered = true): TidyingFault => ({
      plan: { providerInstanceId: 'work', displayName: 'Work', driver: 'codex', quota: { ...ROOM, healthy: false, ...quota } }, covered,
    });
    const said = (tidyingFault: TidyingFault) => {
      const [{ title, line }] = entriesOf({ tidyingFault });
      return [title, line];
    };
    expect(entriesOf({ tidyingFault: fault({ note: 'Signed out in T3' }) })).toEqual([{
      id: 'tidying', tone: 'high', picture: { plan: 'codex', name: 'Work' }, title: 'Work is signed out in T3',
      line: 'Until you sign in to it in T3, tidying uses another of your plans.', fix: { text: 'Pick another plan', to: 'tidying-plan' },
    }]);
    expect(said(fault({ headroomPct: 0, exhausted: true }, false))).toEqual(['Work is out of room', 'Tidying waits until it has room.']);
    expect(said(fault({ headroomPct: 0, exhausted: true, oneModel: true }))).toEqual([
      'Work is out of room for the model you picked', 'Until it has room, tidying uses another of your plans.',
    ]);
    expect(entriesOf({ tidyingFault: fault({ headroomPct: 0, exhausted: true, oneModel: true }) })[0].fix).toEqual({ text: 'Pick another model', to: 'tidying-plan' });
    expect(said(fault({ note: 'Turned off in T3' }))).toEqual(['Work is turned off in T3', 'Until you turn it on in T3, tidying uses another of your plans.']);
    expect(said(fault({ note: 'T3 reports an error' }, false))).toEqual(['T3 cannot use Work', 'Tidying waits until T3 can use it.']);
    expect(said({ plan: null, covered: false })).toEqual([
      'The plan for tidying is gone', 'T3 no longer has the one you picked. Tidying waits until you pick another one.',
    ]);
    // The kit of this computer lists the account too, and one fault is listed once.
    const account = subscription({ name: 'Work', providerId: 'work', state: 'signed_out' });
    const listed = { tidyingFault: fault({ note: 'Signed out in T3' }), subscriptions: [account] };
    expect(entriesOf(listed).map((entry) => entry.title)).toEqual(['Sign in to Work again']);
    expect(entriesOf({ ...listed, health: [check({ id: 'sub-auth:Work', category: 'host', name: 'Work', state: 'broken' })] })).toHaveLength(1);
    // So is one that T3 itself told of, and the plan of the same name on another machine is another one.
    const told = (id: string, name: string) => check({ id: planCheckId(id, 'work'), category: 't3', name, state: 'broken' });
    const titles = (health: HealthCheck[]) =>
      entriesOf({ tidyingFault: fault({ note: 'Signed out in T3' }), t3: t3([studio()]), health }).map((entry) => entry.title);
    expect(titles([told('studio', 'Work')])).toEqual(['Sign in to Work again']);
    expect(titles([told('laptop', 'Work on Laptop')])).toEqual(['Sign in to Work on Laptop again', 'Work is signed out in T3']);
  });

  it('counts neither another machine that sleeps nor a plan without room', () => {
    expect(entriesOf({
      t3: t3([studio(), machine('Laptop', { state: 'asleep', silent: true })]),
      subscriptions: [subscription({ state: 'limited' })],
    })).toEqual([]);
  });
});

describe('the headline', () => {
  const say = (patch: Partial<Parameters<typeof healthHeadline>[0]>) =>
    healthHeadline({ t3: t3([studio()]), entries: 0, lostSince: null, syncedAt: at(0), stale: false, nowMs: NOW, ...patch });
  const heard = new Date(2026, 11, 23, 14, 5).getTime();

  it('says that everything works only with T3 connected, nothing on the list and a recent check', () => {
    expect(say({})).toMatchObject({ kind: 'ok', title: 'Everything works', line: 'T3 on Studio is connected.' });
    expect(say({ entries: 1 })).toBeNull();
    const others = [
      say({ t3: undefined }), say({ t3: t3([], { state: 'connecting' }) }), say({ t3: t3([machine('Laptop', { state: 'asleep' })], { state: 'offline' }) }),
      say({ stale: true, syncedAt: at(7) }), say({ lostSince: heard }),
    ];
    expect(others.map((headline) => headline?.kind)).toEqual(['connecting', 'connecting', 'offline', 'stale', 'lost']);
    expect(JSON.stringify(others)).not.toContain('Everything works');
    const never = say({ stale: true, syncedAt: new Date(0).toISOString() });
    expect(never).toMatchObject({ kind: 'connecting', title: 'Checking for the first time' });
  });

  it('says that everything works on a computer that never had a T3 too, and only then without one', () => {
    const absent = t3([], { state: 'absent' });
    expect(say({ t3: absent })).toEqual({
      kind: 'ok', title: 'Everything works', line: `${BRAND.name} runs without T3 Code. Connect it, and your agents show up too.`,
    });
    // What the page and the last check know comes first, as ever.
    expect(say({ t3: absent, lostSince: heard })?.kind).toBe('lost');
    expect(say({ t3: absent, stale: true, syncedAt: at(7) })?.kind).toBe('stale');
    expect(entriesOf({ t3: absent })).toEqual([]);
  });

  it('says from when the page is while it does not hear the server, whatever was known before', () => {
    const then = { kind: 'lost', title: 'This is how it was at 14:05', line: `The page looks again as soon as ${BRAND.name} answers.` };
    expect(say({ lostSince: heard })).toEqual(then);
    expect(say({ lostSince: heard, t3: t3([machine('Laptop', { state: 'asleep' })], { state: 'offline' }) })).toEqual(then);
    // A list that stands needs no second box above it.
    expect(say({ entries: 2, lostSince: heard })).toBeNull();
  });

  it('tells machines that are asleep from machines that were turned off', () => {
    expect(say({ t3: t3([machine('Laptop', { state: 'asleep' })], { state: 'offline' }) })).toMatchObject({ title: 'No machine is connected' });
    expect(say({ t3: t3([machine('Laptop', { state: 'off' })], { state: 'offline' }) })).toMatchObject({ title: 'Every machine is turned off' });
  });

  it('counts the machines while all of them are there', () => {
    const line = (machines: MachineHealth[]) => say({ t3: t3(machines) });
    expect(line([studio(), machine('Laptop')])).toMatchObject({ kind: 'ok', line: 'T3 is connected on both machines.' });
    expect(line([studio(), machine('Laptop'), machine('Attic')])).toMatchObject({ kind: 'ok', line: 'T3 is connected on all 3 machines.' });
    // A machine that the person turned off is no machine that is missing.
    expect(line([studio(), machine('Laptop', { state: 'off' })])).toMatchObject({ kind: 'ok', line: 'T3 on Studio is connected.' });
    expect(line([])).toMatchObject({ kind: 'ok', line: `${BRAND.name} reads T3 through its history.` });
  });

  it('names a machine that is away and what that means, and says that everything works of none', () => {
    const names = (count: number) => ['Attic', 'Garage', 'Laptop', 'Office'].slice(0, count);
    const gone = (count: number) => say({ t3: t3([studio(), ...names(count).map((name) => machine(name, { state: 'asleep', silent: true }))]) });
    expect(gone(1)).toEqual({
      kind: 'offline', title: 'Attic is offline', line: 'Nothing new comes in from it until it is back. Everything else works.',
    });
    expect(gone(2)).toEqual({
      kind: 'offline', title: 'Attic and Garage are offline', line: 'Nothing new comes in from them until they are back. Everything else works.',
    });
    expect(gone(4)).toMatchObject({ kind: 'offline', title: '4 machines are offline' });
    expect(say({ t3: t3([studio(), machine('Attic', { state: 'asleep', silent: true }), machine('Shed', { state: 'connecting' })]) })?.line)
      .toBe('Nothing new comes in from it until it is back. Connecting to Shed.');
    // One that only just left, or T3 that starts again here, is on its way back.
    const back = (count: number) => say({ t3: t3([studio({ state: 'asleep' }), ...names(count).map((name) => machine(name, { state: 'connecting' })), machine('Shed')]) });
    expect(back(0)).toEqual({ kind: 'connecting', title: 'Connecting to Studio', line: 'Everything else works.' });
    expect(back(2)).toMatchObject({ kind: 'connecting', title: 'Connecting to Studio, Attic and Garage' });
    expect(back(4)).toMatchObject({ kind: 'connecting', title: 'Connecting to 5 machines' });
  });

  it('says so when a machine can be read and not answered, also beside one that is away', () => {
    const readOnly = machine('Laptop', { state: 'read_only', reason: 'It can be read, but not answered.' });
    expect(say({ t3: t3([studio(), readOnly]) })).toEqual({
      kind: 'read_only', title: 'Laptop can be read, but not answered', line: 'Press Manage machines to allow replies. Everything else works.',
    });
    expect(say({ t3: t3([studio(), readOnly, machine('Attic', { state: 'asleep', silent: true })]) })).toMatchObject({
      title: 'Attic is offline', line: 'Nothing new comes in from it until it is back. Laptop can be read, but not answered.',
    });
    expect(say({ t3: t3([studio(), readOnly, machine('Attic', { state: 'connecting' })]) })).toMatchObject({
      title: 'Connecting to Attic', line: 'Laptop can be read, but not answered.',
    });
  });

  it('names the cause when it is on this computer and not on the machines that are away', () => {
    const reason = 'Tailscale is off on this device.';
    const gone = (name: string, why: string | null) => machine(name, { state: 'asleep', silent: true, reason: why });
    expect(say({ t3: t3([studio(), gone('Attic', reason), gone('Garage', reason)]) })).toMatchObject({
      title: 'Attic and Garage are offline', line: 'Tailscale is off on this device. Everything else works.',
    });
    expect(say({ t3: t3([studio(), gone('Attic', reason), gone('Garage', null)]) })?.line).toBe(
      'Nothing new comes in from them until they are back. Everything else works.');
  });
});

describe('machines, tools and plans', () => {
  it('says how a machine stands and since when it is away', () => {
    const words = (item: MachineHealth, otherProfile = false) => machineWords(item, { otherProfile, nowMs: NOW });
    const since = new Date(2026, 11, 23, 14, 5).toISOString();
    expect(words(studio())).toEqual({ state: 'Connected', tone: 'ok', line: null });
    expect(words(machine('Laptop', { state: 'asleep', silent: true, lastSuccessAt: since }))).toMatchObject({ state: 'Offline since 14:05', tone: 'neutral' });
    expect(words(machine('Laptop', { state: 'asleep', silent: true }))).toMatchObject({ state: 'Offline' });
    expect(words(machine('Laptop', { state: 'asleep' }))).toMatchObject({ state: 'Connecting', tone: 'neutral' });
    expect(words(machine('Laptop', { state: 'asleep', silent: true, reason: 'Tailscale is off on this device.' })).line).toBe('Tailscale is off on this device.');
    const ended = 'Its T3 ended this connection.';
    expect(words(machine('Laptop', { state: 'refused', reason: ended }))).toEqual({ state: 'Connect again', tone: 'high', line: ended });
    expect(words(machine('Laptop', { state: 'read_only', reason: 'It can be read, but not answered.' }))).toMatchObject({ state: 'Read only', tone: 'high' });
    expect(words(studio({ state: 'refused' }))).toMatchObject({ state: 'Connecting' });
    expect(words(studio({ state: 'refused', silent: true, reason: ended }))).toEqual({ state: 'Connect again', tone: 'high', line: ended });
    expect(words(studio({ state: 'asleep', silent: true }))).toEqual({ state: 'Does not answer', tone: 'high', line: null });
    expect(words(studio({ state: 'history', silent: true }))).toMatchObject({ state: 'Does not answer', tone: 'high', line: 'Its threads show, but cannot be answered.' });
    expect(words(studio({ state: 'history' }))).toMatchObject({ state: 'Connecting', tone: 'neutral' });
    expect(words(studio({ state: 'asleep', silent: true }), true)).toMatchObject({ state: 'Another T3 runs here' });
    expect(words(machine('Laptop', { state: 'off' }))).toMatchObject({ state: 'Turned off', tone: 'neutral' });
  });

  it('says how a machine is reached', () => {
    const line = (item: MachineHealth) => machineWords(item).line;
    expect(line(machine('Laptop', { route: 'tailscale' }))).toBe('Through Tailscale');
    expect(line(machine('Laptop', { route: 't3_connect' }))).toBe('Through T3 Connect');
    expect(line(machine('Laptop', { route: 'lan' }))).toBe('Through your own network');
    expect(line(machine('Work', { route: 'local' }))).toBe('Another T3 on this computer');
    expect(line(studio({ route: 't3_connect' }))).toBe('Through T3 Connect');
  });

  const service = (id: string, patch: Partial<ConnectorSetupService> = {}): ConnectorSetupService => ({
    id, name: id === 'github' ? 'GitHub' : id, blurb: 'Issues assigned to you', sendPolicy: 'never', status: 'connected', authMode: null, accountLabel: null,
    methods: [], apiKey: null, ghLogin: null, usedBy: [], intake: null, ...patch,
  } as ConnectorSetupService);
  const setup = (...services: ConnectorSetupService[]) => ({ services }) as ConnectorSetupResponse;

  it('lists a tool whose saved key cannot be opened, and does not call it good', () => {
    expect(toolRows(setup(service('github'), service('linear', { locked: true })), null)).toMatchObject([
      { id: 'github', state: 'Connected', tone: 'ok' }, { id: 'linear', state: 'Not read now', tone: 'high', line: null },
    ]);
  });

  it('lists the tools that are connected or were, each with what came in', () => {
    const rows = toolRows(setup(
      service('github', { intake: { state: 'read', line: '7 issues assigned to you' } as ConnectorSetupService['intake'] }),
      service('linear', { status: 'expired' }),
      service('jira', { intake: { state: 'reading', line: 'Reading your issues' } as ConnectorSetupService['intake'] }),
      service('plane', { intake: { state: 'failed', line: 'Plane does not let this sign-in read.' } as ConnectorSetupService['intake'] }),
      service('gitlab', { status: 'error', intake: { state: 'read', line: '3 issues assigned to you' } as ConnectorSetupService['intake'] }),
      service('slack', { status: 'not_connected' as ConnectorSetupService['status'], usedBy: ['Claude Code'] }),
    ), null);
    expect(rows.map((row) => [row.id, row.state, row.tone])).toEqual([
      ['github', 'Connected', 'ok'], ['linear', 'Connect again', 'high'], ['jira', 'Reading', 'neutral'],
      ['plane', 'Cannot be read', 'high'], ['gitlab', 'Connected', 'neutral'],
    ]);
    expect(rows[0].line).toBe('7 issues assigned to you');
    expect(rows[4].line).toBe('The last check of this account did not work.');
  });

  it('lists WhatsApp once chats are chosen, and as good only while they can be read', () => {
    const chats = (patch: object) => ({ state: 'ready', connected: true, selection: { allChats: false, chatIds: ['a', 'b'] }, ...patch }) as unknown as WhatsAppStatusResponse;
    expect(toolRows(null, chats({}))).toMatchObject([{ id: 'whatsapp', state: 'Connected', tone: 'ok', line: `2 chats on the Mac that runs ${BRAND.name}` }]);
    expect(toolRows(null, chats({ state: 'busy' }))).toMatchObject([{ state: 'Connected', tone: 'ok' }]);
    expect(toolRows(null, chats({ state: 'needs_full_disk_access' }))).toMatchObject([
      { state: 'Cannot be read', tone: 'high', line: `macOS no longer lets ${BRAND.name} read WhatsApp` },
    ]);
    expect(toolRows(null, chats({ selection: { allChats: false, chatIds: [] } }))).toEqual([]);
    expect(toolRows(null, chats({ connected: false }))).toEqual([]);
  });

  const plan = (id: string, quota: Partial<T3Plan['quota']>): T3Plan => ({
    providerInstanceId: id, displayName: id, shortBadge: id.slice(0, 2), accentColor: null, driver: id,
    quota: { ...ROOM, source: 't3', ...quota },
  });

  it('gives a plan a tick only for room that T3 named just now', () => {
    const resetsAt = new Date(2026, 11, 23, 18, 40).toISOString();
    const plans = [
      plan('claude', { headroomPct: 62 }), plan('codex', { headroomPct: 9 }), plan('grok', { headroomPct: 0, exhausted: true, healthy: false, resetsAt }),
      plan('cursor', { note: 'T3 does not say how much is left.' }), plan('opencode', { healthy: false, note: 'Signed out in T3' }),
    ];
    const rows = planRows({ plans, live: true }, NOW);
    expect(rows.map((row) => [row.state, row.tone])).toEqual([
      ['62% left', 'ok'], ['9% left', 'high'], ['Out of room', 'high'], ['T3 does not say how much is left.', 'neutral'], ['Signed out in T3', 'neutral'],
    ]);
    expect(rows[2].line).toMatch(/18:40/);
    expect(planRows({ plans, live: false }, NOW).filter((row) => row.tone === 'ok')).toEqual([]);
    expect(planRows({ plans, live: false }, NOW)).toHaveLength(5);
  });

  it('says when some of the models of a plan have less room than the plan', () => {
    const plans = [plan('claude', { headroomPct: 55, someLess: true }), plan('codex', { headroomPct: 55, someLess: false }), plan('grok', { headroomPct: 0.4, someLess: true })];
    expect(planRows({ plans, live: true }, NOW).map((row) => [row.state, row.line])).toEqual([
      ['Up to 55% left', 'Some of its models have less.'], ['55% left', null], ['Less than 1% left', null],
    ]);
  });

  it('shows no list of plans that nobody has numbers for while T3 is silent', () => {
    const plans = [plan('claude', { note: 'Connect T3 to see room' })];
    expect(planRows({ plans, live: false }, NOW)).toEqual([]);
    expect(planRows({ plans, live: true }, NOW)).toHaveLength(1);
  });

  it('says one line about the computer, by its name in T3, and keeps what the page says elsewhere out of the closed part', () => {
    const memory = check({ id: 'host:local-resources', category: 'host', name: 'studio-2', summary: '14 of 32 processors busy. 140 of 512 GB of memory in use. 1,240 GB of disk free.' });
    const health = [
      memory, check({ id: 'updater:vault', category: 'watch', name: 'Notes' }),
      check({ id: 'linked:github' }), check({ id: 'connector:linear', state: 'broken' }), check({ id: 't3:profile', category: 't3' }),
    ];
    expect(computerRows(health, t3([studio()])).line).toBe(`${BRAND.name} runs on Studio. 14 of 32 processors busy. 140 of 512 GB of memory in use. 1,240 GB of disk free.`);
    expect(computerRows(health, t3([])).line).toBe(`${BRAND.name} runs on studio-2. 14 of 32 processors busy. 140 of 512 GB of memory in use. 1,240 GB of disk free.`);
    const older = { ...memory, summary: '44 of 123 GB of memory in use.' };
    expect(computerRows([older], t3([])).line).toBe(`${BRAND.name} runs on studio-2. 44 of 123 GB of memory in use.`);
    const short = { ...memory, state: 'degraded' as const, repairHint: 'Memory is short. Close programs you do not need.' };
    expect(computerRows([short], t3([studio()])).line)
      .toBe(`${BRAND.name} runs on Studio. 14 of 32 processors busy. 140 of 512 GB of memory in use. 1,240 GB of disk free. Memory is short. Close programs you do not need.`);
    expect(computerRows([], t3([studio()])).line).toBeNull();
    expect(computerRows(health, t3([studio()])).more.map((row) => row.id)).toEqual(['updater:vault']);
    // What this version of WhatsApp cannot do is a note there, and nothing to look at.
    const emoji = check({ id: 'connector:whatsapp:reactions', category: 'host', name: 'Emoji reactions in WhatsApp', state: 'degraded' });
    expect(entriesOf({ health: [emoji] })).toEqual([]);
    expect(computerRows([emoji], t3([studio()])).more).toEqual([emoji]);
  });
});

describe('times', () => {
  it('names the clock alone for today and the day with it for an earlier one', () => {
    expect(clockWords(new Date(2026, 11, 23, 9, 5).toISOString(), NOW)).toBe('09:05');
    expect(clockWords(new Date(2026, 11, 21, 9, 5).getTime(), NOW)).toMatch(/21.*09:05/);
  });

  it('counts whole minutes, hours and days', () => {
    expect([0, 1, 2, 59, 60, 180, 47 * 60, 72 * 60].map((minutes) => agoWords(at(minutes), NOW))).toEqual([
      'just now', '1 minute ago', '2 minutes ago', '59 minutes ago', '1 hour ago', '3 hours ago', '47 hours ago', '3 days ago',
    ]);
    expect([agoWords('never', NOW), agoWords(new Date(0).toISOString(), NOW)]).toEqual([null, null]);
  });
});
