import { act, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installBrowser, mount, press, withData } from '@/components/comms/__tests__/harness';
import { toast } from '@/components/liquid-glass/glass-toast';
import { NOW, ago, matter, message, wait } from '@/lib/__tests__/work-builders';
import { ApiError } from '@/lib/api';
import * as api from '@/lib/found-workstreams-api';
import { notifyWorkstreamsFound } from '@/lib/live-events';
import type { WorkMessagesAnswer } from '@/lib/types';
import { RemindButton } from '../RemindButton';
import { WorkMessages } from '../WorkMessages';
import { beside } from '../useWorkChanges';
import { forgetWorkMessagesForTest, useWorkMessages } from '../useWorkMessages';

vi.mock('@/lib/found-workstreams-api');
vi.mock('@/components/liquid-glass/glass-toast', () => ({ toast: { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() } }));
const [read, change, changePerson, write] = [vi.mocked(api.readWorkMessages), vi.mocked(api.changeWorkMessage), vi.mocked(api.changeWorkPerson), vi.mocked(api.writeReminder)];

const gifts = matter('pull:209', 'Gift cards', { ref: '#209' });
const asked = message('asked', 'pull:209', 'Which return policy do gift cards have?', { link: 'proposed', why: 'Says “gift-209”' });
const named = message('named', 'pull:209', 'I look at #209 on Friday.', { at: ago(1) });
const some: WorkMessagesAnswer = { messages: [named, asked], matters: [gifts], people: [] };

let page: EventTarget & { hidden: boolean };
const open: { unmount: () => Promise<void> }[] = [];
const use = async (id: string | null = 'shop') => {
  const view = await mount(() => useWorkMessages(id ?? undefined));
  open.push(view);
  return view;
};
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 0))));
type View = Awaited<ReturnType<typeof use>>;
const links = (view: View) => view.now().answer?.messages.map(({ id, link }) => `${id} ${link}`) ?? null;

beforeEach(() => {
  installBrowser();
  page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal('document', page);
  forgetWorkMessagesForTest();
  vi.resetAllMocks();
  read.mockResolvedValue(some);
  change.mockResolvedValue({ ok: true });
  changePerson.mockResolvedValue({ ok: true });
});
afterEach(async () => {
  for (const view of open.splice(0)) await view.unmount();
  vi.unstubAllGlobals();
});

describe('what was read', () => {
  it('is read again when the server says that something changed, and shows at once the next time', async () => {
    const view = await use();
    await settle();
    expect([links(view), view.now().any]).toEqual([['named certain', 'asked proposed'], true]);
    read.mockResolvedValue({ messages: [named], matters: [gifts], people: [] });
    await act(async () => notifyWorkstreamsFound());
    await settle();
    expect(links(view)).toEqual(['named certain']);

    await view.unmount();
    read.mockReturnValue(new Promise(() => {}));
    expect(links(await use())).toEqual(['named certain']);
  });

  it('has nothing to show while nobody said anything and nothing waits', async () => {
    read.mockResolvedValue({ messages: [], matters: [], people: [] });
    const view = await use();
    await settle();
    expect(view.now()).toMatchObject({ any: false, failed: false });
    // Somebody it waits on can be reminded, also before the first message
    read.mockResolvedValue({ messages: [], matters: [{ ...gifts, waits: [wait('Theo', 'pull:209')] }], people: [] });
    await act(async () => notifyWorkstreamsFound());
    await settle();
    expect(view.now().any).toBe(true);
    // What is on the page does not go away under somebody's hands
    read.mockResolvedValue({ messages: [], matters: [], people: [] });
    await act(async () => notifyWorkstreamsFound());
    await settle();
    expect(view.now().any).toBe(true);
    await view.again(() => useWorkMessages('prices'));
    expect(view.now().any).toBe(false);
  });

  it('stays on the page when it cannot be read again, and says so', async () => {
    const view = await use();
    await settle();
    read.mockRejectedValue(new ApiError('Nothing there', 500));
    await act(async () => notifyWorkstreamsFound());
    await settle();
    expect([links(view), view.now().failed]).toEqual([['named certain', 'asked proposed'], true]);
    read.mockResolvedValue(some);
    await act(async () => view.now().again());
    await settle();
    expect(view.now().failed).toBe(false);
  });

  it('is not read for a panel that nobody sees', async () => {
    await use(null);
    expect(read).not.toHaveBeenCalled();
  });
});

describe('what the person says of a message', () => {
  it('shows at once, also over an answer that began before it', async () => {
    const view = await use();
    await settle();
    let answered = (_: WorkMessagesAnswer) => {};
    read.mockReturnValueOnce(new Promise((done) => { answered = done; }));
    await act(async () => notifyWorkstreamsFound());
    let kept = () => {};
    change.mockReturnValue(new Promise((done) => { kept = () => done({ ok: true }); }));
    await act(async () => view.now().say(asked, 'confirmed', 'Gift cards'));
    expect([links(view), change.mock.calls]).toEqual([['named certain', 'asked confirmed'], [['asked', { link: 'confirmed' }]]]);
    // Read before the person said so. The one after it has what they said.
    read.mockResolvedValue({ ...some, messages: [named, { ...asked, link: 'confirmed' }] });
    await act(async () => answered(some));
    expect(links(view)).toEqual(['named certain', 'asked confirmed']);
    await act(async () => kept());
    await settle();
    expect(links(view)).toEqual(['named certain', 'asked confirmed']);
    // It stands where it stood, so nothing has to be said
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('takes one away with a way back, on the note and with ⌘Z', async () => {
    const view = await use();
    await settle();
    read.mockResolvedValue({ ...some, messages: [named] });
    await act(async () => view.now().say(asked, 'not_about_it', 'Gift cards'));
    await settle();
    expect([links(view), vi.mocked(toast.success).mock.calls]).toEqual([['named certain'], [
      ['Taken off “Gift cards”', { id: 'workstreams', duration: 9_000, description: undefined, action: { label: 'Undo', onAction: expect.any(Function) }, onDismiss: expect.any(Function) }],
    ]]);
    read.mockResolvedValue(some);
    await act(async () => void beside.undo!());
    await settle();
    expect([links(view), change.mock.calls.at(-1), beside.undo]).toEqual([['named certain', 'asked proposed'], ['asked', { asFound: true }], null]);
    expect(toast.dismiss).toHaveBeenCalledWith('workstreams');
  });

  it('is taken back by a press that comes before the server has answered', async () => {
    const view = await use();
    await settle();
    let kept = () => {};
    change.mockReturnValueOnce(new Promise((done) => { kept = () => done({ ok: true }); }));
    await act(async () => view.now().say(asked, 'not_about_it', 'Gift cards'));
    await act(async () => void beside.undo!());
    expect(change).toHaveBeenCalledTimes(1);
    await act(async () => kept());
    await settle();
    expect([change.mock.calls.at(-1), links(view)]).toEqual([['asked', { asFound: true }], ['named certain', 'asked proposed']]);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('goes back when it could not be kept, and says why', async () => {
    const view = await use();
    await settle();
    change.mockRejectedValue(new ApiError('This message is no longer here. Reload to see what is.', 404));
    await act(async () => view.now().say(asked, 'not_about_it', 'Gift cards'));
    await settle();
    expect([links(view), beside.undo]).toEqual([['named certain', 'asked proposed'], null]);
    expect(vi.mocked(toast.error).mock.calls).toEqual([
      ['This could not be kept', { id: 'workstreams', description: 'This message is no longer here. Reload to see what is.', action: undefined, onDismiss: expect.any(Function) }],
    ]);
  });

  it('confirms or rejects a person match once, with Undo', async () => {
    const match = { id: 'p1', login: 'jd-dev', sender: 'Dana Reyes' };
    read.mockResolvedValue({ messages: [], matters: [gifts], people: [match] });
    const view = await use();
    await settle();
    expect(view.now().answer?.people).toEqual([match]);
    read.mockResolvedValue({ messages: [], matters: [gifts], people: [] });
    await act(async () => view.now().sayPerson!(match, true));
    await settle();
    expect([view.now().answer?.people, changePerson.mock.calls]).toEqual([[], [['p1', { same: true }]]]);
    read.mockResolvedValue({ messages: [], matters: [gifts], people: [match] });
    await act(async () => void beside.undo!());
    await settle();
    expect([view.now().answer?.people, changePerson.mock.calls.at(-1)]).toEqual([[match], ['p1', { asFound: true }]]);
  });
});

const text = (html: string) => html.replace(/<style.*?<\/style>/gs, '').replace(/<[^>]+>/g, '|').replaceAll('&amp;', '&').replaceAll('&#x27;', "'").replaceAll(/[| ]*\|[| ]*/g, '|');
const draw = (answer: WorkMessagesAnswer | null, more: Partial<ComponentProps<typeof WorkMessages>> = {}) => {
  vi.unstubAllGlobals();
  return renderToStaticMarkup(<WorkMessages workstream="shop" answer={answer} any failed={false} again={() => {}} say={() => {}} nowMs={NOW} onOpen={() => {}} {...more} />);
};

describe('the part of the panel', () => {
  it('has the messages under what they are about, with who, where, when, and the way to its page', () => {
    const html = draw({ messages: [named, message('told', 'pull:209', 'Could you look at the gift cards?', { direction: 'out', at: ago(50) })], matters: [gifts], people: [] });
    expect(text(html)).toContain('|Gift cards|#209|You to Theo|Slack, Tuesday|Could you look at the gift cards?|Theo|Slack, 1 hour ago|I look at #209 on Friday.|');
    expect(html).toContain('href="https://example.com/pull:209"');
    expect(html).toContain('aria-label="Theo, Slack, 1 hour ago. Open in Comms"');
    expect(html).not.toContain('Is it about this?');
  });

  it('asks about one that only seems to belong there', () => {
    const html = draw(some);
    expect(text(html)).toContain('|Which return policy do gift cards have?|Is it about this? Says “gift-209”.|Yes|No|');
    expect(html.match(/data-link="proposed"/g)).toHaveLength(1);
  });

  it('asks once whether a waiting login is a sender in Comms', () => {
    const html = draw({ messages: [], matters: [gifts], people: [{ id: 'p1', login: 'jd-dev', sender: 'Dana Reyes' }] }, { sayPerson: () => {} });
    expect(text(html)).toContain('|Is|jd-dev|Dana Reyes?|Yes|No|');
    expect(html).toContain('data-said-person="p1"');
  });

  it('keeps the older ones behind one line, but never a single one', () => {
    const many = (count: number) => ({ messages: Array.from({ length: count }, (_, at) => message(`m${at}`, 'pull:209', `Message ${at}.`, { at: ago(at) })), matters: [gifts], people: [] });
    expect(text(draw(many(4)))).toMatch(/\|Message 3\.\|.*\|Message 0\.\|/);
    const html = text(draw(many(6)));
    expect(html).toContain('|3 earlier|');
    expect(html).toMatch(/\|Message 2\.\|.*\|Message 1\.\|.*\|Message 0\.\|/);
    expect(html).not.toContain('Message 3.');
  });

  it('says who it waits on, with the way to a reminder', () => {
    const html = draw({ messages: [], matters: [{ ...gifts, waits: [wait('Theo', 'pull:209', { since: ago(72) })] }], people: [] });
    expect(text(html)).toContain('|Waits on Theo since Monday|Write a reminder|');
    expect(html).toContain('aria-label="Write a reminder to Theo"');
  });

  it('opens nothing for a message whose conversation is gone, and makes no link of a strange address', () => {
    const html = draw({ messages: [{ ...named, conversation: null }], matters: [{ ...gifts, url: 'javascript:alert(1)' }], people: [] });
    expect(html).not.toContain('Open in Comms');
    expect(html).not.toContain('javascript:');
  });

  it('says when nothing is left, and when it could not be read', () => {
    expect(text(draw({ messages: [], matters: [], people: [] }))).toContain('|No message is left here.|');
    expect(text(draw(null, { failed: true }))).toContain('|The messages could not be read.|Try again|');
    expect(text(draw(some, { failed: true }))).toContain('|This is from before. It could not be read again.|Try again|');
  });
});

describe('a reminder', () => {
  const button = (more: Partial<ComponentProps<typeof RemindButton>> = {}) => mount(() => RemindButton({ workstream: 'shop', wait: wait('Theo', 'pull:209'), onOpen: opened, ...more }));
  const opened = vi.fn();
  const remind = (view: Awaited<ReturnType<typeof button>>) => withData(view.now(), 'data-work-remind');

  it('is written on a press, and the press leads to it and nowhere else', async () => {
    write.mockResolvedValue({ conversation: 'reminder:1' });
    const [view, event] = [await button(), { stopPropagation: vi.fn() }];
    await press(remind(view), 'onClick', event);
    await settle();
    expect([write.mock.calls, opened.mock.calls, event.stopPropagation.mock.calls.length]).toEqual([[['shop', { about: 'pull:209', to: 'Theo' }]], [['reminder:1']], 1]);
    await view.unmount();
  });

  it('says why it could not be written', async () => {
    write.mockRejectedValue(new ApiError('This does not wait on Theo any more.', 409));
    const view = await button();
    await press(remind(view), 'onClick', { stopPropagation() {} });
    await settle();
    expect(vi.mocked(toast.error).mock.calls).toEqual([['The reminder could not be written', { description: 'This does not wait on Theo any more.' }]]);
    expect(remind(view)).toMatchObject({ loading: false });
    await view.unmount();
  });

  it('is offered only where it is known what waits, and on whom', async () => {
    for (const none of [wait('Theo', null), wait('you', 'pull:209')]) {
      const view = await button({ wait: none });
      expect(view.now()).toBeNull();
      await view.unmount();
    }
  });
});
