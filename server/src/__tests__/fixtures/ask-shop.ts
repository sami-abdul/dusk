import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { askTextHash, itemPrefix } from '@dusk/shared/decisions';
import type { ReadAnswer } from '../../answers/question.js';
import { Store } from '../../db.js';
import { THIS_COMPUTER } from '../../own-devices.js';
import type { InboxCard } from '../../types.js';
import { askPlan } from './asks.js';
import { anotherMachine, at, database, dusk, later, listed, NEEDS, ownHistory, said, type Said } from './linked-machine.js';

/** One thread with a made-up ask on this computer or a paired machine, and Dusk with a plan that reads it. */

export const ASK = 'Merge the branch?';
export const TITLE = 'New shop';
const TASK = [said('task', 'user', 'Do the page.', 0), said('begins', 'assistant', 'I begin with the page.', 1)];
export const ASKS = said('asks', 'assistant', NEEDS(ASK), 3);

/** T3's own command on this computer, which keeps what it gets to send. */
const COMMAND = `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync(__dirname + '/sent', JSON.stringify(fs.readFileSync(0, 'utf8')) + '\\n');
if (fs.existsSync(__dirname + '/breaks')) process.exit(1);
process.stdout.write(JSON.stringify({ messageId: 'sent-' + Date.now() }));
`;

export type Where = 'a paired machine' | 'this computer';

/** T3 with one thread, whose agent asks once Dusk is there, and a plan that reads it. */
export async function shop(where: Where, withPlan = true, asks: Said = ASKS, readAnswer?: ReadAnswer) {
  const t3 = where === 'a paired machine' ? await anotherMachine() : null;
  const own = t3 ? null : ownHistory();
  const dbPath = database();
  const command = path.join(path.dirname(dbPath), 't3');
  writeFileSync(command, COMMAND, { mode: 0o755 });
  const plan = askPlan();
  let messages: Said[] = [];
  const row = () => {
    const wrote = (which: (one: Said) => boolean) => messages.filter((one) => one.role === 'user' && which(one)).at(-1)!.createdAt;
    const { updatedAt, streaming } = messages.at(-1)!;
    return listed('shop', TITLE, { latestUserMessageAt: wrote(() => true), latestUserAuthoredMessageAt: wrote(({ createdBy, scheduledTaskId }) => createdBy === 'user' && !scheduledTaskId),
      latestRunStartedAt: wrote(() => true), latestRunCompletedAt: streaming ? null : updatedAt, updatedAt,
      ...(streaming && { status: 'running', activeRunId: 'run:shop:1' }) });
  };
  /** A message with the ID of one that is there takes its place. While the last one is not whole, the agent works. */
  const holds = (...said: Said[]) => {
    messages = [...messages.filter(({ id }) => !said.some((one) => one.id === id)), ...said];
    (t3 ?? own)!.hold(row(), messages);
    const { createdAt, streaming } = messages.at(-1)!;
    own?.change(`DELETE FROM orchestration_v2_projection_runs; ${streaming ? `INSERT INTO orchestration_v2_projection_runs
      VALUES ('run:shop:1', 'shop', 1, 'claude', 'claudeAgent', 'running', '${createdAt}', NULL, '{"startedAt":"${createdAt}"}')` : ''}`);
  };
  const passes = async () => {
    await later();
    await inbox.sync.syncNow(true);
    // The reader looks a moment after the last change.
    await new Promise((resolve) => { setTimeout(resolve, 600); });
  };
  const start = (isAsked = withPlan) => dusk(t3, dbPath, { ...own?.config, t3CliBin: command }, undefined, { ...(isAsked && { readAsk: plan.readAsk }), readAnswer });
  holds(...TASK);
  if (own) {
    // Signed up before the ask, so that this alerts it.
    const seed = new Store(dbPath);
    seed.savePushSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/device-1', p256dh: 'key', auth: 'auth', letInAs: THIS_COMPUTER });
    seed.db.prepare('UPDATE push_subscriptions SET created_at = ?').run(at(0));
    seed.close();
  }
  let inbox = await start();
  await passes();
  const d = {
    ...plan, passes, t3,
    get inbox() { return inbox; },
    card: async () => (await inbox.board())[TITLE],
    /** What T3 got from Dusk, in order. */
    sent: (): string[] => t3?.state.answers.map((text) => text.replace(/^shop: /, '')) ??
      (existsSync(path.join(command, '..', 'sent')) ? readFileSync(path.join(command, '..', 'sent'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []),
    /** Answers questions of the card as its page does, with what it showed of each. */
    decide: async (...answers: Record<string, unknown>[]) => d.decideOn(await d.card(), ...answers),
    decideOn: (shown: InboxCard, ...answers: Record<string, unknown>[]) => d.pressOn(shown, {}, ...answers),
    /** The same with more in the request, such as the ID of an earlier try. */
    pressOn(shown: InboxCard, more: Record<string, unknown>, ...answers: Record<string, unknown>[]) {
      const { revisions = {} } = (shown.metadata.answeredDecisions ?? {}) as { revisions?: Record<string, string> };
      return d.send(shown, 'decide', { expectedTextHash: askTextHash(shown), ...more, decisions: answers.map((one) => {
        const index = Number(one.index);
        const { ask, context, sourceHash, reading } = shown.items[index];
        return { ...(one.choice === 'offered' && { reading: shown.askReading?.id }), expectedAsk: ask, expectedContext: context ?? '', ...(reading && { expectedQuote: reading.quote, ...(reading.place !== undefined && { expectedPlace: reading.place, reading: shown.askReading?.id }), ...(reading.apart !== undefined && { expectedApart: reading.apart }), expectedLabel: itemPrefix(shown.items[index], index, shown.items.length > 1) }), ...(sourceHash && { expectedItemHash: sourceHash }),
          expectedPriorAnsweredAt: revisions[index] ?? null, ...one };
      }) });
    },
    /** Sends what stands in the box below the questions, with these as `useOutbox` of the page names them. */
    reply(shown: InboxCard, message: string) {
      const own = shown.items.filter(({ after }) => after === undefined);
      return d.send(shown, 'reply', { message, expectedTextHash: askTextHash(shown), ...(own.every(({ sourceHash }) => sourceHash) ? { expectedItemHashes: own.map(({ mark, sourceHash }) => mark ?? sourceHash) }
        : { expectedItems: own.map(({ ask, context, defaultAction, deadlinePkt, mark }) => ({ ask, context, defaultAction, deadlinePkt, mark })) }) });
    },
    async send({ id, askMessageId }: InboxCard, route: 'decide' | 'reply' | 'take-default', what: Record<string, unknown> = {}) {
      const { status, body } = await inbox.call('POST', `/cards/${encodeURIComponent(id)}/${route}`, { clientRequestId: randomUUID(), expectedAskMessageId: askMessageId, ...what });
      return status === 200 ? 'sent' : `${status}: ${body.error}`;
    },
    holds,
    /** T3 takes what goes out from here on, and Dusk does not hear of that. */
    losesAnswers(isLost: boolean) {
      if (t3) t3.state.says = isLost ? null : Promise.resolve();
      else if (isLost) writeFileSync(path.join(command, '..', 'breaks'), '');
      else rmSync(path.join(command, '..', 'breaks'));
    },
    /** Messages are written now, and Dusk hears of them. */
    async writes(...said: Said[]) {
      holds(...said.map((one, index) => {
        const now = new Date(Date.now() + index).toISOString();
        return { ...one, createdAt: now, updatedAt: now };
      }));
      if (t3) t3.send(t3.updated(row()));
      else own!.stores(5000 * messages.length);
      await passes();
    },
    /** Dusk stops, and starts again with a plan or without one. */
    async restarts(isAsked = withPlan) {
      await inbox.close();
      inbox = await start(isAsked);
      await passes();
    },
  };
  await d.writes(asks);
  return d;
}
