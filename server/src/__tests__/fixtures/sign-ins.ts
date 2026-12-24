import { signInOf } from '@dusk/shared/t3-sign-ins';
import { expect, vi } from 'vitest';
import webpush from 'web-push';
import { anotherMachine, database, dusk, listed, ownHistory, pair, said, type Machine } from './linked-machine.js';

/** A sign-in that an agent waits for. The tests of what its card shows and of what becomes of an answer use the same one. */
export type Dusk = Awaited<ReturnType<typeof dusk>>;

export const PAGE = 'https://signin.example.com/device?flow=k3v9q2';
export const CODE = 'QCFK-7WBX';
export const REASON = `The build needs to read the packages.\n\nOpen ${PAGE} and enter the code **${CODE}**. It lasts *ten minutes*.`;
export const SIGN_IN = { label: 'Northwind packages', reason: REASON, url: PAGE, placeholder: 'Paste the key' };
export const FIELDS = [{ name: 'user', label: 'Email address', secret: false }, { name: 'password', label: 'Password' },
  { name: 'team', label: 'Team', placeholder: 'northwind', secret: false, optional: true }];

/** A thread whose agent waits for a sign-in. */
export const wants = (t3: Machine, entry: object = SIGN_IN) => t3.wants(listed('build', 'Build'), entry, [said('start', 'user', 'Please begin.', 0)]);
export const card = async (d: Dusk) => (await d.board()).Build;
/** Waits until the card says what is asked for. */
export const shown = (d: Dusk) => vi.waitFor(async () => {
  const found = await card(d);
  expect(signInOf(found)?.words).toBeTruthy();
  return found;
}, { timeout: 5000 });
/** Waits until the card is closed, and returns why, and what it still says. */
export const closed = (d: Dusk) => vi.waitFor(async () => {
  const found = await card(d);
  expect(found?.status).toBe('done');
  return { note: found.resolutionNote, signIn: signInOf(found) };
}, { timeout: 5000 });
/** All that the inbox has in its database, as one text. */
export const stored = ({ store: { db } }: Dusk) => JSON.stringify((db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[])
  .map(({ name }) => db.prepare(`SELECT * FROM "${name}"`).all()));
/** What the alerts said on the phone. */
export const alerts = () => vi.mocked(webpush.sendNotification).mock.calls.map(([, payload]) => String(payload));
export const online = (d: Dusk) => vi.waitFor(async () => expect((await d.feed()).environments[0].status).toBe('online'), { timeout: 8000 });

/** This computer with T3's history reader, and with a link to its own T3 or without. */
export async function here(entry: object = SIGN_IN, linked = false, scopes?: string[]) {
  const [t3, history, dbPath] = [await anotherMachine(), ownHistory(), database()];
  const wanted = wants(t3, entry);
  history.hold(t3.rows.get('build')!, t3.messages.get('build')!);
  history.wants('build', wanted);
  if (scopes) t3.session.scopes = scopes;
  if (linked) pair(dbPath, { local: t3 });
  const d = await dusk(null, dbPath, history.config);
  await d.sync.syncNow(false);
  return { t3, history, wanted, d };
}
