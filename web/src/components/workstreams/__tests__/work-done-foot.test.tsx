import { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { find, installBrowser, mount, withData, wordsOf } from '@/components/comms/__tests__/harness';
import { AskChangedLine } from '@/components/composer/AskChangedLine';
import { PromptComposer } from '@/components/composer/PromptComposer';
import type { CardReplyState } from '@/components/composer/useCardReply';
import { fromApp, piece } from '@/lib/__tests__/work-builders';
import { change, noteArrival, outgoing, take, type Outgoing } from '@/lib/outgoing';
import type { FinishedWork, InboxCard } from '@/lib/types';
import { WorkDoneFoot } from '../WorkDoneFoot';

const flow = piece('flow', 'The booking flow', { threadId: 'thread-1' });
const newer = { ...flow, id: 'flow-2', what: 'The booking flow, with a calendar' };
const good = vi.fn();
/** Hears when the window comes back into sight. */
let heard: (() => void) | undefined;
let hidden = false;
const foot = (of: FinishedWork) => () => WorkDoneFoot({ ...fromApp([]), piece: of, groupId: 'north', onGood: good });
let view: Awaited<ReturnType<typeof mount<ReturnType<ReturnType<typeof foot>>>>>;
const composer = () => find(view.now(), (_, type) => type === PromptComposer) as { card: InboxCard; reply: CardReplyState };
const looksGood = () => withData(view.now(), 'data-work-good') as { disabled: boolean; onClick: () => void };
const refused = () => { const banner = withData(view.now(), 'data-work-refused'); return banner && wordsOf(banner.children); };
const write = (words: string) => act(async () => composer().reply.setNote(words));
const press = () => act(async () => void composer().reply.submit());
const later = (more: Partial<Outgoing>) => act(async () => void change(outgoing()[0].id, (message) => ({ ...message, ...more })));

beforeEach(async () => {
  installBrowser();
  hidden = false;
  vi.stubGlobal('document', {
    get hidden() { return hidden; }, activeElement: null, removeEventListener() {},
    addEventListener: (type: string, listener: () => void) => { if (type === 'visibilitychange') heard = listener; },
  });
  vi.clearAllMocks();
  view = await mount(foot(flow));
});
afterEach(async () => {
  for (const { id } of outgoing()) await act(async () => void take(id));
  await view.unmount();
  vi.unstubAllGlobals();
});

it('sends what is typed to the agent, and nothing looks good meanwhile', async () => {
  expect(looksGood().disabled).toBe(false);
  await write('Bigger buttons');
  await press();
  expect(outgoing()).toMatchObject([{ text: 'Bigger buttons', request: { to: 'finished', piece: 'flow' } }]);
  expect([composer().reply.note, looksGood().disabled]).toEqual(['', true]);
  await act(async () => noteArrival(outgoing()[0], 'message-1'));
  expect(looksGood().disabled).toBe(false);
});

it('gives the words back when they did not go out, and says why until they are changed for good', async () => {
  await write('Bigger buttons');
  await press();
  await write('And a calendar');
  await later({ stopped: true, reason: 'Studio is turned off in Connections. Turn it on there, then send again.' });
  expect([outgoing(), composer().reply.note]).toEqual([[], 'Bigger buttons\n\nAnd a calendar']);
  expect(refused()).toBe('Not sent. Studio is turned off in Connections. Turn it on there, then send again.');
  await write('');
  expect(refused()).toBeNull();
});

it('leaves them where they are in a window that nobody sees, until somebody looks at it', async () => {
  await write('Bigger buttons');
  await press();
  hidden = true;
  await act(async () => heard!());
  await later({ stopped: true, mayHaveArrived: true, reason: 'The connection broke.' });
  expect([outgoing().length, composer().reply.note]).toEqual([1, '']);
  hidden = false;
  await act(async () => heard!());
  expect([outgoing().length, composer().reply.note]).toEqual([0, 'Bigger buttons']);
  // It can be there, so the line above the words says that, and nothing claims that it was not sent
  expect([composer().reply.askChangedLine, refused()]).toEqual(['again', null]);
});

it('keeps what is typed when the agent finishes something newer in the same conversation, and says so', async () => {
  await write('Bigger buttons');
  await view.again(foot(newer));
  expect([composer().card.askMessageId, composer().reply.note, composer().reply.askChangedLine]).toEqual(['flow-2', 'Bigger buttons', 'text']);
  expect(renderToStaticMarkup(<AskChangedLine mark="text" finished />)).toContain('The agent has finished something newer. Check your text before you send it.');
});
