import { act, useState, type ComponentProps } from 'react';
import { alertWords, BRAND, PICK_PLAN, type HealthCheck, type MachineConnection } from '@dusk/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertCard, type AlertCardProps } from '@/components/inbox/AlertCard';
import { ConnectMachine } from '@/components/inbox/ConnectMachine';
import * as toasts from '@/components/liquid-glass/glass-toast';
import { linkedMachine, setupMap } from '@/components/onboarding/__tests__/fixtures';
import {
  byAttr, call, click, findAll, hasAttr, json, mount, press, reply, settle, stubWindow, target, unmountAll, type Mounted, type Props,
} from '@/components/onboarding/__tests__/harness';
import { MACHINES_MOVING_MS, MACHINES_RECHECK_MS } from '@/hooks/use-machines';
import { PHONE_QUERY } from '@/hooks/usePhoneLayout';
import type { DashboardSnapshot, InboxCard } from '@/lib/types';

const NOW = Date.parse('2026-12-16T12:00:00.000Z');
const MONDAY = '2026-12-14T12:00:00.000Z';
const WEDNESDAY = '2026-12-16T11:00:00.000Z';

/** The card as the server makes it from a check. */
function alertOf(check: Partial<HealthCheck> & Pick<HealthCheck, 'id' | 'name'>, refused: boolean, extra: Partial<InboxCard> = {}): InboxCard {
  const { who, title, line, steps, fix } = alertWords({ summary: '', detail: null, ...check }, refused);
  return {
    id: `auto-health:${check.id}`, fingerprint: `auto-health:${check.id}`, source: 'health', sourceRef: `health:${check.id}`, workspace: 'work',
    kind: refused ? 'auth_grant' : 'connector_alert', priority: 'urgent', basePriority: 'urgent', status: 'open', title, summary: line,
    body: [line, steps].filter(Boolean).join('\n\n'), sender: who, channel: 'Health', askCreatedAt: WEDNESDAY, updatedAt: WEDNESDAY,
    items: [{ ask: title, defaultAction: '', hasDefault: false, reversible: false, deadlinePkt: null }], threadId: null, threadLink: null,
    threadTitle: null, askMessageId: null, dueAt: null, snoozedUntil: null, resolvedAt: null, resolutionNote: null,
    metadata: { checkId: check.id, alert: { fix, since: check.lastSuccessAt ?? null } }, ...extra,
  } as unknown as InboxCard;
}

const plan = (extra: Partial<InboxCard> = {}) => alertOf({ id: 'sub-auth:Gemini', name: 'Gemini login', lastSuccessAt: MONDAY }, true, extra);
const linear = (extra: Partial<InboxCard> = {}) => alertOf({ id: 'connector:linear', name: 'Linear Tracker' }, false, extra);
const github = () => alertOf({ id: 'linked:github', name: 'GitHub account' }, true);
const pickPlan = (extra: Partial<InboxCard> = {}) => ({
  ...plan(), id: 'auto-health:pick-tidying-plan', title: 'Pick a plan for tidying', summary: 'Tidying needs a plan.', body: 'Tidying needs a plan.',
  sender: 'Tidying', metadata: { checkId: 'pick-tidying-plan', alert: { fix: PICK_PLAN, since: null } }, ...extra,
}) as InboxCard;
const pairAgain = () => ({
  ...plan(), id: '@signin/studio', source: 't3', sourceRef: '@signin/studio', title: 'Connect Studio again', sender: 'Studio',
  summary: `T3 there no longer lets ${BRAND.name} in.`, body: `T3 there no longer lets ${BRAND.name} in.`, items: [],
  metadata: { environment: { environmentId: 'studio', environmentName: 'Studio', signIn: true }, alert: { fix: { text: 'Connect it again', to: 'connections' }, since: null } },
}) as unknown as InboxCard;

/** The card of a machine that T3 links to and that was left out, as the server files it. */
const canConnect = (extra: Partial<InboxCard> = {}) => ({
  ...linear(), id: 'auto-health:connect-machine:env-studio', title: 'Studio can be connected', sender: 'Studio', priority: 'low', basePriority: 'low',
  summary: 'Your T3 links to it.', body: 'Your T3 links to it.\n\nIf you do not want it here, press Close.',
  metadata: { checkId: 'connect-machine', alert: { fix: { text: 'Connect', to: 'connect', machine: 'env-studio' }, since: null } }, ...extra,
}) as unknown as InboxCard;

const snapshotOf = (...cards: InboxCard[]) => ({
  ...Object.fromEntries(['workspaces', 'workstreams', 'projects', 'comms', 'health', 'subscriptions', 'trackers', 'rules', 'recentAudit'].map((list) => [list, []])),
  counts: {}, pushStatus: {}, voiceStatus: {}, syncedAt: '2026-12-16T12:00:05.000Z', cards,
}) as unknown as DashboardSnapshot;

let phone = false;
let win: ReturnType<typeof stubWindow>;
/** What the page asked of the server, and what it answers in turn. */
let sent: { url: string; body: Record<string, unknown> }[];
let answers: (Response | Error | Promise<Response>)[];

beforeEach(() => {
  phone = false;
  sent = [];
  answers = [];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // A key press asks where it lands.
  vi.stubGlobal('Element', class {});
  win = stubWindow({
    matchMedia: (query: string) => ({ matches: phone && query === PHONE_QUERY, addEventListener() {}, removeEventListener() {} }),
  });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    sent.push({ url: decodeURIComponent(url), body: init.body ? JSON.parse(String(init.body)) : {} });
    const answer = await answers.shift();
    if (answer instanceof Error) throw answer;
    return answer;
  });
});

afterEach(async () => {
  await unmountAll();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const show = (card: InboxCard, props: Partial<AlertCardProps> = {}) =>
  mount(() => AlertCard({ card, nowMs: NOW, keysEnabled: true, onSnapshot: () => undefined, onBack: () => undefined, ...props }));
/** What is written on the card, one text per line. */
const words = (html: string) => html.replace(/<style[\s\S]*?<\/style>|<[^>]+>/g, '\n').replace(/\s*\n\s*/g, '\n').trim();
const actionsOn = (html: string) => [...html.matchAll(/data-action="(\w+)"/g)].map(([, name]) => name);
/** The button that leads to where the cause is put right, or null. */
function fixOf(page: Mounted): Props | null {
  const part = findAll(page.view(), (el) => el.type instanceof Function && el.type.name === 'FixButton')[0];
  return part ? ((part.type as (props: Props) => { props: Props })(part.props).props) : null;
}
const checkAgain = (page: Mounted) => click(byAttr(page.view(), 'data-check-again'));
const result = (page: Mounted) => /data-check-result[^>]*>([^<]*)</.exec(page.markup())?.[1];

describe('the card of an alert', () => {
  it('says what is wrong, since when, what it means and where to put it right', async () => {
    const html = (await show(plan())).markup();
    expect(words(html)).toMatch(/^Gemini\nSince Monday\n/);
    expect(html).toContain('>Sign in to Gemini again</h3>');
    expect(html).toContain('>Your agents cannot use this plan until then. Sign in to it in T3.</p>');
    expect(html).toContain('>In T3, open Settings, then Providers.</p>');
  });

  it('gives the time it was found when nobody knows when it last worked', async () => {
    expect(words((await show(linear({ askCreatedAt: MONDAY }))).markup())).toMatch(/^Linear\nSince Monday\n/);
  });

  it('can be looked at again or put off, and has nothing that closes, ranks or answers it', async () => {
    for (const onPhone of [false, true]) {
      phone = onPhone;
      const html = (await show(plan())).markup();
      expect(html).toContain('data-check-again');
      expect(html).not.toMatch(/data-action="(?:done|hide|priority)"/);
      expect(html).not.toMatch(/textarea|Approve|Not now|Done|Reply/);
      // On a phone Snooze stands behind More.
      expect(html).toContain(onPhone ? 'aria-label="More"' : 'data-action="snooze"');
    }
  });

  it('names the Close button when the person may no longer use the plan', async () => {
    const html = (await show(alertOf({ id: 'wattson:logins', name: 'Logins' }, true))).markup();
    expect(html).toContain('If it is a plan you no longer use, press Close.');
    expect(words(html).split('\n')).toContain('Close');
  });

  it('may be done with when it says only that nothing new came, since the person may no longer use it', async () => {
    const html = (await show(alertOf({ id: 'connector:whatsapp-bridge', name: 'WhatsApp Bridge', lastSuccessAt: MONDAY }, false))).markup();
    expect(words(html)).toMatch(/^WhatsApp\nSince Monday\n/);
    expect(actionsOn(html)).toEqual(['done', 'snooze']);
    expect(html).toContain('data-check-again');
  });

  it('leads to the tool that has to be connected again, and does not ask a tool that refused once more', async () => {
    const onOpenConnectors = vi.fn();
    const page = await show(github(), { onOpenConnectors });
    expect(fixOf(page)?.children).toBe('Connect again');
    await click(fixOf(page)!);
    expect(onOpenConnectors).toHaveBeenCalledWith('github');
    expect(hasAttr(page.view(), 'data-check-again')).toBe(false);
  });

  it("leads to T3's own page for the plans of a machine, in a new tab", async () => {
    const card = plan();
    const fix = { text: 'Open Providers in T3', to: 't3-plans', machine: 'laptop 2' };
    const html = (await show({ ...card, metadata: { ...card.metadata, alert: { since: MONDAY, fix } } })).markup();
    const link = /<a[^>]*data-alert-fix[^>]*>/.exec(html)![0];
    expect(link).toContain('href="https://app.t3.codes/settings/providers?environmentId=laptop%202"');
    expect(link).toMatch(/target="_blank"[^>]*rel="noopener noreferrer"/);
    expect(html).toContain('Open Providers in T3');
    expect(html).toContain('data-check-again');
  });

  it('leads to Connections for a machine, which can not be put off because it is no stored card', async () => {
    for (const onPhone of [false, true]) {
      phone = onPhone;
      const html = (await show(pairAgain())).markup();
      expect(html).toMatch(/<a[^>]*href="\?view=settings&amp;tab=connections"[^>]*>(?:<[^>]+>)*Connect it again/);
      expect(actionsOn(html)).toEqual([]);
      // On a phone More is there for what every card has: a word to the maintenance agent
      expect([html.includes('aria-label="More"'), html.includes('data-tell-agent')]).toEqual([onPhone, !onPhone]);
      expect(html).not.toContain('data-check-again');
    }
  });
});

describe('the card that asks for a plan for tidying', () => {
  it('leads to the plans and may be done with', async () => {
    const onOpenTidyingPlan = vi.fn();
    const page = await show(pickPlan(), { onOpenTidyingPlan });
    expect(actionsOn(page.markup())).toEqual(['done', 'snooze']);
    expect(words(page.markup())).toMatch(/^Tidying\n1 hour ago\n/);
    await click(fixOf(page)!);
    expect(onOpenTidyingPlan).toHaveBeenCalledOnce();
  });

  it('leads there too when an earlier version made it', async () => {
    const page = await show(pickPlan({ metadata: { checkId: 'pick-tidying-plan', settingsTarget: 'tidying-plan' } }));
    expect(fixOf(page)?.children).toBe('Pick a plan');
  });

  it('is done with the key E, which does nothing on an alert that closes by itself', async () => {
    const notice = vi.spyOn(toasts, 'toast').mockReturnValue('toast');
    const onSnapshot = vi.fn();
    const after = snapshotOf(pickPlan({ status: 'done', resolutionNote: 'marked_done_in_inbox' }));
    answers = [json({ ok: true, snapshot: after })];
    await show(pickPlan(), { onSnapshot });
    await press(win, 'keydown', { key: 'e', target: target('none') });
    await settle();
    expect(sent).toEqual([{ url: '/api/cards/auto-health:pick-tidying-plan/status', body: {
      status: 'done', note: 'marked_done_in_inbox', expectedStatus: 'open', expectedUpdatedAt: WEDNESDAY, expectedAskMessageId: null } }]);
    expect(onSnapshot).toHaveBeenCalledWith(after);
    expect(notice).toHaveBeenCalledExactlyOnceWith('Closed', expect.objectContaining({
      data: { cardId: 'auto-health:pick-tidying-plan', cardTitle: 'Pick a plan for tidying' },
      action: expect.objectContaining({ label: 'Undo' }),
    }));

    await unmountAll();
    await show(plan());
    await press(win, 'keydown', { key: 'e', target: target('none') });
    await settle();
    expect(sent).toHaveLength(1);
  });
});

describe('the card of a machine that can be connected', () => {
  const studio = (connection: Partial<MachineConnection> = {}) => reply(setupMap([linkedMachine('Studio', connection)]));
  /** The part of the card that connects the machine, by itself, so that its button can be pressed. */
  async function connecting() {
    const card = await show(canConnect());
    const part = await mount(() => ConnectMachine(fixOf(card) as unknown as ComponentProps<typeof ConnectMachine>));
    await settle();
    return part;
  }
  const button = (part: Mounted) => byAttr(part.view(), 'data-alert-fix');
  const said = (part: Mounted) => /data-connect-result[^>]*>([^<]*)</.exec(part.markup())?.[1];

  it('offers it quietly, with the press that connects it, and may be done with or put off', async () => {
    for (const onPhone of [false, true]) {
      phone = onPhone;
      const html = (await show(canConnect())).markup();
      expect(words(html)).toMatch(/^Studio\n/);
      expect(html).toMatch(/<button[^>]*data-alert-fix[^>]*>(?:<[^>]+>)*Connect</);
      expect(html).toContain('If you do not want it here, press Close.');
      expect(words(html).split('\n')).toContain('Close');
      expect(actionsOn(html)).toEqual(onPhone ? ['done'] : ['done', 'snooze']);
      expect(html).not.toContain('data-check-again');
      expect(html).not.toContain('closes by itself');
    }
  });

  it('connects it where it stands, and says how that goes', async () => {
    vi.useFakeTimers();
    answers = [studio(), studio({ state: 'connecting', fix: null }), studio({ state: 'connected', route: 'tailscale', fix: null })];
    const part = await connecting();
    expect([button(part).children, said(part)]).toEqual(['Connect', '']);
    await click(button(part));
    expect(button(part)).toMatchObject({ children: 'Connecting…', loading: true });
    await settle();
    expect(sent).toEqual([{ url: '/api/environments/setup-map', body: {} },
      { url: '/api/environments/connect', body: { environmentIds: ['env-studio'] } }]);
    await call(() => vi.advanceTimersByTimeAsync(MACHINES_MOVING_MS));
    await settle();
    expect(said(part)).toBe('Connected.');
    expect(hasAttr(part.view(), 'data-alert-fix')).toBe(false);
  });

  it('shows a press at once, also before the server has said how the machine stands', async () => {
    answers = [new Promise(() => undefined), new Promise(() => undefined)];
    const part = await connecting();
    await click(button(part));
    expect(button(part)).toMatchObject({ children: 'Connecting…', loading: true });
    expect(sent.at(-1)).toEqual({ url: '/api/environments/connect', body: { environmentIds: ['env-studio'] } });
  });

  it('says what keeps it away, as long as that is so, with the one button that helps, and what the server said to a press', async () => {
    vi.useFakeTimers();
    const away = { state: 'asleep', reason: 'Asleep, offline, or T3 is closed there.' } as const;
    answers = [studio(away), studio(), studio(away)];
    const asleep = await connecting();
    expect([button(asleep).children, said(asleep)]).toEqual(['Try again', away.reason]);
    for (const now of [['Connect', ''], ['Try again', away.reason]]) {
      await call(() => vi.advanceTimersByTimeAsync(MACHINES_RECHECK_MS));
      await settle();
      expect([button(asleep).children, said(asleep)]).toEqual(now);
    }
    await unmountAll();

    // What the server said to a press holds until T3 has listed the machine.
    const unlisted = 'T3 has not listed its machines yet.';
    answers = [reply(setupMap([])), reply({ error: unlisted }, 404), reply(setupMap([])), studio()];
    const early = await connecting();
    await click(button(early));
    await settle();
    for (const now of [unlisted, unlisted, '']) {
      expect(said(early)).toBe(now);
      await call(() => vi.advanceTimersByTimeAsync(MACHINES_RECHECK_MS));
      await settle();
    }

    answers = [studio({ state: 'refused', fix: 'link', reason: 'Only a link connects it.' })];
    const html = (await connecting()).markup();
    expect(html).toMatch(/<a[^>]*href="\?view=settings&amp;tab=connections"[^>]*>(?:<[^>]+>)*Pair with a link/);
    expect(html).toContain('Only a link connects it.');
  });

  it('says why it closed, and has nothing left to press', async () => {
    for (const [resolutionNote, why] of [['machine_connected', 'it is connected now'], ['no_longer_linked', 'T3 no longer links to it'],
      ['machine_removed', 'its machine was taken out of Machines']]) {
      const html = (await show(canConnect({ status: 'done', resolutionNote }))).markup();
      expect(html).toContain(`>Done · ${why}</span>`);
      expect(html).not.toMatch(/data-action|data-alert-fix|Reopen/);
    }
    // One the person was done with can come back.
    expect((await show(canConnect({ status: 'done', resolutionNote: 'marked_done_in_inbox' }))).markup()).toContain('Reopen');
  });
});

describe('Check again', () => {
  it('says that it looks, and then that nothing changed and when it looked', async () => {
    let arrive = (_: Response): void => undefined;
    answers = [new Promise((done) => { arrive = done; })];
    const onSnapshot = vi.fn();
    const page = await show(linear(), { onSnapshot });
    await checkAgain(page);
    expect(byAttr(page.view(), 'data-check-again').loading).toBe(true);
    expect(result(page)).toBe(`${BRAND.name} is checking.`);

    const after = snapshotOf(linear());
    await act(async () => arrive(json({ state: 'same', checkedAt: '2026-12-16T11:59:50.000Z', snapshot: after })));
    await settle();
    expect(onSnapshot).toHaveBeenCalledWith(after);
    expect(sent.map(({ url }) => url)).toEqual(['/api/cards/auto-health:connector:linear/check']);
    expect(result(page)).toBe('No change yet. Last checked just now.');
    expect(byAttr(page.view(), 'data-check-again').loading).toBe(false);
  });

  it('keeps the time of that look true while the card stays on the screen', async () => {
    answers = [json({ state: 'same', checkedAt: '2026-12-16T11:59:50.000Z', snapshot: snapshotOf(linear()) })];
    let later = (): void => undefined;
    const page = await mount(() => {
      const [nowMs, setNowMs] = useState(NOW);
      later = () => setNowMs(NOW + 20 * 60_000);
      return AlertCard({ card: linear(), nowMs, keysEnabled: true, onSnapshot: () => undefined });
    });
    await checkAgain(page);
    await settle();
    await act(async () => later());
    expect(result(page)).toBe('No change yet. Last checked 20 minutes ago.');
  });

  it('says when it takes long, or that the server did not answer', async () => {
    answers = [json({ state: 'checking', checkedAt: null, snapshot: snapshotOf(linear()) }), new TypeError('fetch failed')];
    const page = await show(linear());
    await checkAgain(page);
    await settle();
    expect(result(page)).toBe('This takes longer than usual. The card closes by itself when it works again.');
    await checkAgain(page);
    await settle();
    expect(result(page)).toMatch(/did not answer/);
  });
});

describe('an alert that is not open', () => {
  it('says that its cause is gone, and has nothing left to press', async () => {
    const html = (await show(plan({ status: 'done', resolutionNote: 'recovered_automatically' }))).markup();
    expect(html).toContain('>Done · the cause is gone</span>');
    expect(words(html)).toMatch(/^Gemini\n1 hour ago\n/);
    expect(html).not.toMatch(/data-action|data-check-again|Reopen/);
  });

  it('can be brought back once it was put off', async () => {
    vi.spyOn(toasts, 'toast').mockReturnValue('toast');
    answers = [json({ ok: true, snapshot: snapshotOf(plan()) })];
    const page = await show(plan({ status: 'snoozed', snoozedUntil: '2026-12-17T12:00:00.000Z' }));
    expect(page.markup()).toMatch(/>Snoozed until tomorrow at \d\d:\d\d<\/span>/);
    await click(findAll(page.view(), (el) => el.props.children === 'Bring it back now')[0].props);
    await settle();
    expect(sent[0]).toMatchObject({ url: '/api/cards/auto-health:sub-auth:Gemini/status', body: { status: 'open', expectedStatus: 'snoozed' } });
  });
});
