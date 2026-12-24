import { describe, expect, it } from 'vitest';
import {
  alertInfo, alertKind, alertWords, BRAND, canCheckAgain, CARDS_STAY, closesByItself, isHostAlert, onlyClosesByItself, PICK_PLAN, planMachine,
} from '../index.js';
import type { HealthCheck, InboxCard } from '../types.js';

const { name } = BRAND;
type Asked = Pick<HealthCheck, 'id' | 'name' | 'summary' | 'detail'>;
const check = (id: string, called: string, over: Partial<Asked> = {}): Asked =>
  ({ id, name: called, summary: `${called} answered HTTP 418`, detail: null, ...over });

/** Every kind of check that can raise an alert, each refused and only broken where both exist. */
const ALERTS: [Asked, boolean, { who: string; title: string; button: string | null }][] = [
  [check('sub-auth:acct-a', 'Subscription Auth: acct-a'), true, { who: 'acct-a', title: 'Sign in to acct-a again', button: null }],
  [check('sub-auth:gemini', 'Subscription Auth: gemini'), true, { who: 'Gemini', title: 'Sign in to Gemini again', button: null }],
  [check('sub-auth:@laptop/claudeAgent', 'Claude Max on Laptop'), true, {
    who: 'Claude Max on Laptop', title: 'Sign in to Claude Max on Laptop again', button: null,
  }],
  [check('wattson:logins', 'Logins'), true, { who: 'Your plans', title: 'A plan needs a new sign-in', button: null }],
  [check('t3:history-reader', 'T3 History Connector'), false, { who: 'T3', title: "T3's history could not be read", button: null }],
  [check('t3:runtime-requests', 'T3 requests'), false, { who: 'T3', title: "T3's open questions could not be read", button: null }],
  [check('t3:profile', 'T3 profile'), false, { who: 'T3', title: `${name} was set up with another T3`, button: null }],
  [check('linked:collection', 'Linked accounts'), false, { who: 'Your tools', title: 'Your tools could not be read', button: 'Open your tools' }],
  [check('linked:github', 'GitHub account'), true, { who: 'GitHub account', title: 'Connect GitHub again', button: 'Connect again' }],
  [check('linked:github', 'GitHub account'), false, { who: 'GitHub account', title: 'Nothing new from GitHub for a while', button: null }],
  [check('connector:linear', 'Linear Tracker'), true, { who: 'Linear', title: 'Linear does not accept the key', button: 'Connect again' }],
  [check('connector:linear', 'Linear Tracker'), false, { who: 'Linear', title: 'Nothing new from Linear for a while', button: null }],
  [check('connector:whatsapp-bridge', 'WhatsApp Bridge'), false, { who: 'WhatsApp', title: 'No new WhatsApp messages for a while', button: null }],
  [check('vault-connector:missive', 'Missive'), true, { who: 'Missive', title: 'Sign in to Missive again', button: null }],
  [check('vault-connector:missive', 'Missive'), false, { who: 'Missive', title: 'Missive does not work', button: null }],
  [check('wattson:stale', 'Host: fleet-health timer', { summary: 'Fleet health snapshot has not updated for 61 minutes.' }), false, {
    who: 'Your computer', title: 'The checks of your computer are out of date', button: null,
  }],
  [check('host:local-resources', 'Memory'), false, {
    who: 'Your computer', title: `The computer ${name} runs on is short of memory`, button: null,
  }],
];

describe('the words of an alert', () => {
  it.each(ALERTS)('%o, refused: %s', (asked, refused, { who, title, button }) => {
    const words = alertWords(asked, refused);
    expect(words).toMatchObject({ who, title, fix: button ? { text: button } : null });
    // The second line adds something, and nobody has to know how the program calls its parts.
    expect(words.line).toMatch(/\.$/);
    expect(words.line).not.toBe(title);
    expect(`${words.title} ${words.line} ${words.steps}`).not.toMatch(/HTTP|re-?auth|connector|subscription|tracker|sync|—/i);
  });

  it('say of a plan where it is signed in to and where it is turned off, and know the machine T3 told of', () => {
    const [fromT3, fromReadings] = [check('sub-auth:@laptop/codex', 'Codex on Laptop'), check('sub-auth:acct-a', 'Subscription Auth: acct-a')];
    for (const plan of [fromT3, fromReadings]) {
      expect(alertWords(plan, true).steps)
        .toBe('In T3, open Settings, then Providers. If you no longer use this plan, turn it off there, and this card closes.');
    }
    expect([fromT3.id, fromReadings.id, 'connector:linear'].map(planMachine)).toEqual(['laptop', null, null]);
  });

  it('are the same however often the check comes back with other numbers', () => {
    const at = (hours: number) => alertWords(
      check('connector:whatsapp-bridge', 'WhatsApp Bridge', { summary: `Last message synced ${hours}h ago`, detail: `${hours}` }), false);
    expect(at(80)).toEqual(at(81));
  });

  it('say what the tool itself said, and lead to its key when a key would help', () => {
    const why = 'Linear does not let this sign-in read your issues. Connect Linear with a key.';
    expect(alertWords(check('connector:linear', 'Linear Tracker', { detail: why }), false)).toMatchObject({
      line: why, fix: { text: 'Open Linear in Settings', to: 'connectors', tool: 'linear' },
    });
    expect(alertWords(check('connector:linear', 'Linear Tracker', { detail: 'Linear asks to wait.' }), false))
      .toMatchObject({ line: 'Linear asks to wait.', fix: null });
  });

  it('take the words of the check itself when nobody has worded it', () => {
    const units = check('wattson:units', 'Vault Updater Connector', { summary: 'The updater has not run since Monday.' });
    expect(alertWords(units, false)).toMatchObject({ title: 'Vault Updater does not work', line: 'The updater has not run since Monday.', fix: null });
    expect(alertWords({ ...units, summary: '' }, false).line).toBe(`${name} tries again by itself.`);
  });
});

describe('which checks are alerts', () => {
  const kind = (id: string, summary: string, state: HealthCheck['state'] = 'broken') => alertKind({
    id, category: 'connector', name: 'Linear Tracker', state, summary, detail: null, repairHint: null,
    lastCheckedAt: '2026-12-24T03:00:00.000Z', lastSuccessAt: null,
  });

  it('asks for a new sign-in only when one was refused', () => {
    expect(kind('connector:linear', 'Linear HTTP 401')).toBe('auth_grant');
    expect(kind('connector:linear', 'Linear does not let this sign-in read')).toBe('connector_alert');
    expect(kind('linked:github', 'GitHub refused the sign-in.')).toBe('auth_grant');
    expect(kind('linked:github', `GitHub did not answer. ${CARDS_STAY}`)).toBe('connector_alert');
    // T3's own reader can fail with such words too, and nobody can sign in to it.
    expect(kind('t3:history-reader', 'T3 read failed: 401')).toBe('connector_alert');
  });

  it('is none for a tool that fails now and then, reached a limit, or let only one project out', () => {
    expect(kind('connector:linear', 'Linear is unreachable', 'degraded')).toBeNull();
    expect(kind('vault-connector:missive', 'Missive HTTP 429', 'degraded')).toBeNull();
    expect(kind('connector:plane', 'Plane partial sync failed (PAY issues HTTP 403)')).toBeNull();
    // The plan that is signed out is known by its name then, and has its own alert.
    expect(kind('wattson:logins', 'A sign-in ran out')).toBe('auth_grant');
    expect(kind('wattson:logins', 'A sign-in ran out', 'degraded')).toBeNull();
  });
});

describe('what an alert lets the person do', () => {
  type Card = Pick<InboxCard, 'source' | 'kind' | 'metadata'>;
  const alert = (checkId: string, kind: InboxCard['kind'] = 'connector_alert'): Card => ({ source: 'health', kind, metadata: { checkId } });
  const machine: Card = { source: 't3', kind: 'auth_grant', metadata: { environment: { signIn: true } } };
  const agentAsk: Card = { source: 't3', kind: 'auth_grant', metadata: { environment: { signIn: false } } };

  it('closes by itself, except the two about tidying, which a person can do without', () => {
    expect([alert('linked:github', 'auth_grant'), alert('t3:history-reader'), machine].map(closesByItself)).toEqual([true, true, true]);
    expect([alert('pick-tidying-plan'), alert('maintenance-plan'), agentAsk].map(closesByItself)).toEqual([false, false, false]);
    expect([alert('pick-tidying-plan'), machine, agentAsk].map(isHostAlert)).toEqual([true, true, false]);
  });

  it('is done only when its cause is gone, except one that says no more than that nothing new came', () => {
    const quiet = [alert('connector:whatsapp-bridge'), alert('wattson:stale')];
    expect([alert('linked:github', 'auth_grant'), alert('connector:linear'), machine].map(onlyClosesByItself)).toEqual([true, true, true]);
    expect([...quiet, alert('pick-tidying-plan'), agentAsk].map(onlyClosesByItself)).toEqual([false, false, false, false]);
    expect(quiet.map(closesByItself)).toEqual([true, true]);
  });

  it('is looked at again only where a second look can find something else', () => {
    expect([alert('t3:history-reader'), alert('sub-auth:acct-a', 'auth_grant'), alert('connector:linear', 'auth_grant')].map(canCheckAgain))
      .toEqual([true, true, true]);
    // A tool that refused is not asked again before it is connected again.
    expect([alert('linked:github', 'auth_grant'), machine, alert('maintenance-plan'), agentAsk].map(canCheckAgain))
      .toEqual([false, false, false, false]);
  });

  it('leads to the plan picker also from a card of an earlier version', () => {
    expect(alertInfo(alert('pick-tidying-plan'))).toEqual({ fix: PICK_PLAN, since: null });
    expect(alertInfo(alert('linked:github'))).toEqual({ fix: null, since: null });
    const told = { fix: { text: 'Connect again', to: 'connectors', tool: 'github' }, since: '2026-12-24T03:00:00.000Z' };
    expect(alertInfo({ metadata: { checkId: 'linked:github', alert: told } })).toEqual(told);
  });
});
