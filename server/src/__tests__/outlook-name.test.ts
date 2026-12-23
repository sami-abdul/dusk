import type { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountsBench, type AccountsBench } from './fakes/bench.js';

const ALERT = 'auto-health:linked:outlook-zoho';
let bench: AccountsBench;
afterEach(async () => {
  await bench.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** Rewrites what is stored the way the versions before the change of name wrote it. */
function asAnOlderVersionStoredIt() {
  const { db } = bench.store as unknown as { db: DatabaseSync };
  const former = (column: string) => `${column} = REPLACE(${column}, 'Outlook', 'Outlook / Zoho Mail')`;
  db.exec(`
    UPDATE cards SET ${['title', 'summary', 'body', 'sender', 'items_json'].map(former).join(', ')} WHERE fingerprint = '${ALERT}';
    UPDATE connectors SET ${['account_label', 'last_probe_error'].map(former).join(', ')} WHERE id = 'outlook-zoho';
    UPDATE connector_health_events SET ${former('summary')} WHERE connector_id = 'outlook-zoho';
    UPDATE health_checks SET ${['name', 'summary'].map(former).join(', ')} WHERE id = 'linked:outlook-zoho';
  `);
}
const alert = () => bench.store.getCardByFingerprint(ALERT)!;

describe('an Outlook sign-in that an older version called "Outlook / Zoho Mail"', () => {
  async function signedOut() {
    vi.useFakeTimers({ toFake: ['Date'] });
    bench = await accountsBench();
    await bench.connect('outlook-zoho');
    vi.setSystemTime(Date.now() + 3601_000);
    await bench.tick();
    expect(await bench.until(() => bench.openCards().includes('Sign in to Outlook account'))).toBe(true);
    asAnOlderVersionStoredIt();
    expect(alert()).toMatchObject({ title: 'Sign in to Outlook / Zoho Mail account', sender: 'Outlook / Zoho Mail account' });
  }

  it('stays done when the person was done with its card', async () => {
    await signedOut();
    bench.store.updateCardStatus(alert().id, 'done', { resolutionNote: 'marked_done_in_inbox' });
    await bench.restart();
    // The old name is gone before anything is read again.
    expect([alert().title, bench.health('linked:outlook-zoho')?.name]).toEqual(['Sign in to Outlook account', 'Outlook account']);
    await bench.tick();
    expect(alert()).toMatchObject({ status: 'done', title: 'Sign in to Outlook account' });
    expect(bench.openCards()).toEqual([]);
    const body = (await bench.app.inject({ method: 'GET', url: '/api/connectors' })).body;
    expect(body).toContain('"name":"Outlook"');
    expect(body).not.toContain('Zoho');
  });

  it('keeps the priority the person gave that card', async () => {
    await signedOut();
    bench.store.addRule({
      ruleType: 'demote', matchField: 'sender', matchValue: 'Outlook / Zoho Mail account', priorityOverride: 'low', reason: '', active: true,
    });
    await bench.restart();
    await bench.tick();
    expect(alert()).toMatchObject({ status: 'open', title: 'Sign in to Outlook account', priority: 'low' });
  });
});
