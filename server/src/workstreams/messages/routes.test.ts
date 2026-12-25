import { workMessagesAnswerSchema, workReminderMadeSchema } from '@dusk/shared/schemas';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Talks } from '../../__tests__/made-up-talk.js';
import { NOW } from '../../__tests__/made-up-work.js';
import { createApp } from '../../index.js';
import { registerWorkMessagesRoutes } from './routes.js';

const PULL = 'https://github.com/acme/shop/pull/214';

describe('the calls for the messages about the work', () => {
  let talks: Talks;
  let app: ReturnType<typeof Fastify>;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    talks = await Talks.start();
    app = Fastify();
    registerWorkMessagesRoutes(app, talks.messages);
  });
  afterEach(() => {
    talks.stop();
    vi.useRealTimers();
    return app.close();
  });

  const read = (workstream = talks.workstream('Returns')) => app.inject(`/api/workstreams/${workstream}/messages`);
  const send = (method: 'POST' | 'PATCH', url: string, payload: object) => app.inject({ method, url: `/api/workstreams${url}`, payload });

  it('answers with what was said of one workstream, and lets nobody keep it', async () => {
    talks.chat('Theo Nakamura', [['Theo Nakamura', `Is ${PULL} ready?`]]);
    await talks.messages.caughtUp();
    const response = await read();
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(workMessagesAnswerSchema.strict().parse(response.json())).toMatchObject({
      messages: [{ about: `pull:${PULL}`, person: 'Theo Nakamura', link: 'certain', conversation: 'comm_theo_nakamura' }], matters: [{ title: 'Return policy page', ref: '#214', url: PULL }],
    });
    expect((await read('gone')).json()).toEqual({ messages: [], matters: [], people: [] });
  });

  it('takes what the person says of a message, and tells the open windows', async () => {
    talks.chat('Omar Haddad', [['Omar Haddad', 'It only happens on ios-18']]);
    await talks.messages.caughtUp();
    const [{ id, link }] = (await read(talks.workstream('Rota'))).json().messages;
    const { told } = talks;
    expect(link).toBe('proposed');
    expect((await send('PATCH', `/messages/${id}`, { link: 'not_about_it' })).json()).toEqual({ ok: true });
    expect([(await read(talks.workstream('Rota'))).json().messages, talks.told]).toEqual([[], told + 1]);
    await send('PATCH', `/messages/${id}`, { asFound: true });
    expect((await read(talks.workstream('Rota'))).json().messages).toMatchObject([{ id, link: 'proposed' }]);
  });

  it('writes the draft of a reminder, which nobody but the person sends', async () => {
    const response = await send('POST', `/${talks.workstream('Returns')}/reminders`, { about: `pull:${PULL}`, to: 'Theo' });
    const { conversation } = workReminderMadeSchema.strict().parse(response.json());
    expect(talks.store.getCommsById(conversation)).toMatchObject({ direction: 'outbound_draft', state: 'pending_review' });
  });

  it('answers in words when something is gone, or waits on nobody any more', async () => {
    const answers = [
      await send('PATCH', '/messages/gone', { link: 'confirmed' }), await send('PATCH', '/people/gone', { same: true }),
      await send('POST', '/gone/reminders', { about: `pull:${PULL}`, to: 'Theo' }),
      await send('POST', `/${talks.workstream('Returns')}/reminders`, { about: `pull:${PULL}`, to: 'Omar' }),
    ];
    expect(answers.map((response) => [response.statusCode, response.json().message])).toEqual([
      [404, 'This message is no longer here. Reload to see what is.'],
      [404, 'This match is no longer here. Reload to see what is.'],
      [404, 'That task or pull request is no longer in this workstream. Reload to see where it went.'],
      [409, 'This does not wait on Omar any more.'],
    ]);
  });
});

it('is in the whole app, which takes nothing that it cannot read', async () => {
  const { app } = await createApp({ dbPath: ':memory:', disableTimer: true, trackerDeps: { runGh: async () => '[]' } });
  try {
    const status = async (method: 'POST' | 'PATCH', url: string, payload: object) => (await app.inject({ method, url: `/api/workstreams${url}`, payload })).statusCode;
    expect((await app.inject('/api/workstreams/any/messages')).json()).toEqual({ messages: [], matters: [], people: [] });
    expect([
      await status('PATCH', '/messages/any', { link: 'proposed' }), await status('PATCH', '/messages/any', { link: 'confirmed', about: 'workstream' }), await status('PATCH', '/messages/any', { about: 'PAY-42' }),
      await status('PATCH', '/people/any', { same: 'yes' }), await status('PATCH', '/people/any', { same: true, asFound: true }),
      await status('POST', '/any/reminders', { about: 'workstream' }), await status('POST', '/any/reminders', { about: `pull:${PULL}`, to: 'Theo', text: 'Now!' }),
    ]).toEqual([400, 400, 400, 400, 400, 400, 400]);
    expect([await status('PATCH', '/messages/any', { link: 'confirmed' }), await status('PATCH', '/people/any', { same: true }), await status('POST', '/any/reminders', { about: `pull:${PULL}`, to: 'Theo' })]).toEqual([404, 404, 404]);
  } finally {
    await app.close();
  }
});
