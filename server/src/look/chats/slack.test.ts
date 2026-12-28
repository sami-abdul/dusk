import { afterEach, describe, expect, it, vi } from 'vitest';
import { agreedPlaces, NoLongerAgreed, PlaceUnread } from '../places.js';
import { cleanOf } from '../words.js';
import { accountOf, CARD, cardOf, never, openFirst, placeOf, whose } from '../../__tests__/fixtures/chats.js';
import { slackPlaces } from './slack.js';

const TEXT = 'Hi Kim, what runs in production, and on which terms?';
interface Said { user?: string; text: string; bot?: string; replies?: Omit<Said, 'replies'>[]; files?: unknown[]; subtype?: string }
interface Channel { id: string; name?: string; user?: string; isMember?: boolean; said: Said[] }
/** `said` is the oldest first. A message has the time of its place, and a reply comes a moment after its message. */
const tsOf = (n: number, reply = 0) => `${1_770_000_000 + n * 60 + reply}.000100`;

function slack(channels: Channel[], more: { waitAt?: number; page?: number; names?: Record<string, string>; own?: string[]; me?: string } = {}) {
  let asked = 0;
  const names = { U1: 'Robin Vale', U2: 'Kim Sato', U3: 'Lee Novak', ...more.names };
  const messageOf = ({ user, text, bot, files, subtype }: Said, ts: string) => ({ ts, text, ...(user && { user }), ...(bot && { bot_id: 'B1', username: bot }), ...(files && { files }), ...(subtype && { subtype }) });
  return accountOf((name, params) => {
    if (++asked === more.waitAt) return { status: 429, body: { ok: false, error: 'ratelimited' }, retryAfterMs: 60_000 };
    const page = <T>(all: T[], field: string) => {
      const [from, size] = [Number(params.get('cursor') ?? 0), Math.min(Number(params.get('limit')), more.page ?? 500)];
      return { ok: true, [field]: all.slice(from, from + size), has_more: all.length > from + size, response_metadata: { next_cursor: all.length > from + size ? String(from + size) : '' } };
    };
    if (name === 'auth.test') return { ok: true, user_id: more.me ?? 'UBOT' };
    if (name === 'users.list') return page(Object.entries(names).map(([id, real_name]) => ({ id, real_name })), 'members');
    if (name === 'conversations.list') return page(channels.map(({ id, name: title, user, isMember = true }) => ({ id, name: title, user, is_im: Boolean(user), is_member: !user && isMember })), 'channels');
    const channel = channels.find(({ id }) => id === params.get('channel'))!;
    if (name === 'conversations.history') {
      return page(channel.said.map((one, n) => ({
        ...messageOf(one, tsOf(n)), ...(one.replies && { thread_ts: tsOf(n), reply_count: one.replies.length, latest_reply: tsOf(n, one.replies.length) }),
      })).reverse(), 'messages');
    }
    const n = channel.said.findIndex((_, index) => tsOf(index) === params.get('ts'));
    return page([messageOf(channel.said[n], tsOf(n)), ...channel.said[n].replies!.map((one, index) => ({ ...messageOf(one, tsOf(n, index + 1)), thread_ts: tsOf(n) }))], 'messages');
  }, { names: more.own ?? ['Robin Vale'] });
}
const placesOf = (account: ReturnType<typeof slack>) => slackPlaces(() => account, whose, { usual: 0, narrow: 180_000 });
const chatter = (count: number): Said[] => Array.from({ length: count }, (_, n) => ({ user: 'U2', text: `Lunch plan ${n}` }));

afterEach(() => { vi.useRealTimers(); });

describe('Slack in a look', () => {
  it('reads a channel back past 5,000 messages, and opens a message with ten before and after', async () => {
    const account = slack([{ id: 'C1', name: 'shop', said: [...chatter(20), { user: 'U1', text: TEXT }, ...chatter(5_200)] }, { id: 'C2', name: 'far', isMember: false, said: [{ user: 'U1', text: TEXT }] }]);
    const place = placeOf(placesOf(account));
    const { hits, againMs } = await place.search('production terms', never);
    expect(againMs).toBeUndefined();
    expect(hits).toMatchObject([{ title: '#shop', by: 'person', who: null }]);
    const opened = await place.open(hits[0].key, never);
    expect(opened).toHaveLength(21);
    expect(opened[10]).toMatchObject({ id: hits[0].key, text: TEXT });
    expect(opened[11]).toMatchObject({ by: 'other', who: 'Kim Sato' });
    expect(account.asked.some((path) => path.includes('C2'))).toBe(false);
  });

  it('reads the chat that a word names before the others, and nothing twice', async () => {
    const account = slack([{ id: 'C1', name: 'shop', said: chatter(3) }, { id: 'D3', user: 'U3', said: chatter(3) }, { id: 'D2', user: 'U2', said: [{ user: 'U1', text: TEXT }] }]);
    const place = placeOf(placesOf(account));
    await place.search('kim production', never);
    expect(account.asked.filter((path) => path.startsWith('conversations.history')).map((path) => /channel=(\w+)/.exec(path)![1])).toEqual(['D2', 'D3', 'C1']);
    const before = account.asked.length;
    await place.search('lunch', never);
    expect(account.asked).toHaveLength(before);
  });

  it('waits a minute when Slack says so, and then goes on with that page', async () => {
    const account = slack([{ id: 'C1', name: 'shop', said: [{ user: 'U1', text: TEXT }, ...chatter(30)] }], { waitAt: 5, page: 20 });
    const place = placeOf(placesOf(account));
    vi.useFakeTimers({ toFake: ['Date'] });
    expect(await place.search('production', never)).toMatchObject({ hits: [], more: true, againMs: 60_000 });
    expect(account.asked).toHaveLength(5);
    // Whoever comes back too early asks Slack nothing.
    expect((await place.search('production', never)).againMs).toBeGreaterThan(50_000);
    expect(account.asked).toHaveLength(5);
    vi.advanceTimersByTime(61_000);
    expect(await place.search('production', never)).toMatchObject({ hits: [{ by: 'person', around: TEXT }] });
    // Only the page that Slack refused was asked for twice.
    expect(account.asked.slice(4)).toEqual([account.asked[4], account.asked[4]]);
  });

  it('leaves an app that gets fifteen messages at a time its pause', async () => {
    const account = slack([{ id: 'C1', name: 'shop', said: chatter(40) }], { page: 15 });
    expect((await placeOf(placesOf(account)).search('lunch', never)).againMs).toBeGreaterThan(170_000);
    expect(account.asked.filter((path) => path.startsWith('conversations.history'))).toHaveLength(1);
  });

  it('keeps back a message as long as nobody knows what stands before it', async () => {
    const account = slack([{ id: 'C1', name: 'shop', said: [...chatter(20), { user: 'U1', text: "What's the password for the shop?" }, { user: 'U2', text: 'harbour-7-lamp for production' }, ...chatter(14)] }], { page: 15 });
    const all = JSON.stringify(await placeOf(placesOf(account)).search('production', never));
    expect(all).not.toContain('harbour');
    expect(JSON.parse(all).hits).toEqual([]);
  });

  it('keeps back an answer that was also sent to the channel as long as its thread is not read', async () => {
    const said: Said[] = [{ user: 'U1', text: "What's the password for the shop?", replies: [{ user: 'U2', text: 'harbour-7-lamp for production' }] }, ...chatter(30)];
    const account = slack([{ id: 'C1', name: 'shop', said }], { page: 15 });
    const { ask } = account;
    account.ask = async (path, signal) => {
      const answer = await ask(path, signal);
      const { messages } = answer.body as { messages?: object[] };
      if (path.startsWith('conversations.history')) messages!.splice(3, 0, { ts: tsOf(0, 1), thread_ts: tsOf(0), user: 'U2', text: 'harbour-7-lamp for production', subtype: 'thread_broadcast' });
      return answer;
    };
    expect((await placeOf(placesOf(account)).search('production harbour lamp', never)).hits).toEqual([]);
  });

  it('reads a thread also when its newest answer already came with the channel', async () => {
    const replies = [{ user: 'U3', text: "What's the password for the shop?" }, { user: 'U2', text: 'harbour-7-lamp for production', subtype: 'thread_broadcast' }];
    const account = slack([{ id: 'C1', name: 'shop', said: [{ user: 'U2', text: 'Shop launch', replies }] }]);
    const { ask } = account;
    account.ask = async (path, signal) => {
      const answer = await ask(path, signal);
      if (path.startsWith('conversations.history')) (answer.body as { messages: object[] }).messages.unshift({ ts: tsOf(0, 2), thread_ts: tsOf(0), user: 'U2', text: replies[1].text, subtype: 'thread_broadcast' });
      return answer;
    };
    const place = placeOf(placesOf(account));
    expect((await place.search('password', never)).hits).toMatchObject([{ who: 'Lee Novak' }]);
    expect((await place.search('production harbour lamp', never)).hits).toEqual([]);
  });

  it('reads a thread again when a newer answer in it was also sent to the channel', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const said: Said[] = [{ user: 'U2', text: 'Shop launch', replies: [{ user: 'U3', text: 'Fine.' }] }, ...chatter(20)];
    const account = slack([{ id: 'C1', name: 'shop', said }], { page: 20 });
    const { ask } = account;
    account.ask = async (path, signal) => {
      const answer = await ask(path, signal);
      const { messages } = answer.body as { messages?: object[] };
      if (path.startsWith('conversations.history') && !path.includes('cursor') && said[0].replies!.length > 1) messages!.unshift({ ts: tsOf(30), thread_ts: tsOf(0), user: 'U2', text: 'harbour-7-lamp for production', subtype: 'thread_broadcast' });
      return answer;
    };
    const place = placeOf(placesOf(account));
    await place.search('lunch', never);
    said[0].replies!.push({ user: 'U3', text: "What's the password for the shop?" }, { user: 'U2', text: 'harbour-7-lamp for production' });
    vi.advanceTimersByTime(31 * 60_000);
    expect((await place.search('production harbour lamp', never)).hits).toEqual([]);
    expect((await place.search('password', never)).hits).toMatchObject([{ who: 'Lee Novak' }]);
  });

  it('sees the question for a password behind a long thread that stands between', async () => {
    const replies = Array.from({ length: 12 }, () => ({ user: 'U3', text: 'Noted.' }));
    const account = slack([{ id: 'C1', name: 'shop', said: [{ user: 'U1', text: "What's the password for the shop?" }, { user: 'U3', text: 'Notes', replies }, { user: 'U2', text: 'harbour-7-lamp for production' }] }]);
    const { ask } = account;
    // The answers in the thread were written later.
    account.ask = async (path, signal) => {
      const answer = await ask(path, signal);
      if (path.startsWith('conversations.replies')) (answer.body as { messages: { ts: string }[] }).messages.forEach((one, index) => { if (index) one.ts = tsOf(50 + index); });
      return answer;
    };
    expect((await placeOf(placesOf(account)).search('production harbour lamp', never)).hits).toEqual([]);
  });

  it('keeps back what follows a part that is not read yet, also when its page ends with somebody who joined', async () => {
    const said: Said[] = [...chatter(20), { user: 'U1', text: "What's the password for the shop?" }, { user: 'U3', text: 'Lee joined', subtype: 'channel_join' }, { user: 'U2', text: 'harbour-7-lamp for production' }, ...chatter(13)];
    vi.useFakeTimers({ toFake: ['Date'] });
    const channel: Channel = { id: 'C1', name: 'shop', said: said.slice(0, 12) };
    const place = placeOf(placesOf(slack([channel], { page: 15 })));
    await place.search('lunch', never);
    channel.said = said;
    vi.advanceTimersByTime(31 * 60_000);
    // First the lists, and then the newest page.
    expect(await place.search('production harbour lamp', never)).toMatchObject({ hits: [], more: true });
  });

  it('finds what was written between two rounds, also when a thread had brought a newer answer before', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const channel: Channel = { id: 'C1', name: 'shop', said: [{ user: 'U2', text: 'Shop launch', replies: [{ user: 'U3', text: 'Fine.' }] }, ...chatter(5)] };
    const account = slack([channel], { page: 20 });
    const { ask } = account;
    const late = { ts: tsOf(30), thread_ts: tsOf(0), user: 'U3', text: 'Fine for me too.', subtype: 'thread_broadcast' };
    account.ask = async (path, signal) => {
      const answer = await ask(path, signal);
      const { messages } = answer.body as { messages?: object[] };
      if (path.startsWith('conversations.replies')) messages!.push(late);
      if (path.startsWith('conversations.history') && !path.includes('cursor') && channel.said.length > 6) messages!.splice(3, 0, late);
      return answer;
    };
    const place = placeOf(placesOf(account));
    await place.search('lunch', never);
    channel.said.push(...chatter(3), { user: 'U1', text: TEXT }, ...chatter(25));
    vi.advanceTimersByTime(31 * 60_000);
    expect((await place.search('production', never)).hits).toMatchObject([{ by: 'person', around: TEXT }]);
  });

  it('says that older messages are not read once it holds enough, and counts only the chats of this card', async () => {
    const account = slack([{ id: 'C1', name: 'northwind-shop', said: chatter(60) }, { id: 'C2', name: 'contoso-launch', said: [{ user: 'U2', text: 'Lunch for Contoso' }] }], { page: 20 });
    const places = slackPlaces(() => account, whose, { usual: 0, narrow: 0, most: 30 });
    const answer = await placeOf(places).search('lunch', never);
    expect(answer).toMatchObject({ more: true, incomplete: 'the older messages' });
    expect(answer.againMs).toBeUndefined();
    const other = await placeOf(places, cardOf('contoso')).search('lunch', never);
    expect(other.hits).toHaveLength(1);
    expect(other.incomplete).toBeUndefined();
  });

  it('reads the lists again without the long pause of an app that gets few messages', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const names = Object.fromEntries(Array.from({ length: 40 }, (_, n) => [`U${n + 10}`, `Somebody ${n}`]));
    const account = slack([{ id: 'C1', name: 'shop', said: chatter(40) }], { page: 15, names });
    const place = placeOf(placesOf(account));
    await place.search('lunch', never);
    const lists = () => account.asked.filter((path) => path.startsWith('users.list')).length;
    expect(lists()).toBe(3);
    vi.advanceTimersByTime(31 * 60_000);
    await place.search('lunch', never);
    expect(lists()).toBe(6);
  });

  it('shows a chat with somebody from another workspace only once it knows their name', async () => {
    const account = slack([{ id: 'D8', user: 'U8', said: [{ user: 'U8', text: 'Production is up.' }] }]);
    const { ask } = account;
    let name: string | null = null;
    account.ask = async (path, signal) => (path.startsWith('users.info') ? { status: 200, body: name ? { ok: true, user: { real_name: name } } : { ok: false, error: 'user_not_found' } } : ask(path, signal));
    expect((await placeOf(placesOf(account)).search('production', never)).hits).toEqual([]);
    name = 'Ada of Contoso';
    expect((await placeOf(placesOf(account)).search('production', never)).hits).toEqual([]);
    expect((await placeOf(placesOf(account), cardOf('contoso')).search('production', never)).hits).toMatchObject([{ title: 'Ada of Contoso' }]);
  });

  it('takes a short pause that Slack asks for as one, and keeps what it has', async () => {
    const account = slack([{ id: 'C1', name: 'shop', said: [...chatter(30), { user: 'U1', text: TEXT }, ...chatter(12)] }], { page: 20 });
    const { ask } = account;
    let pages = 0;
    account.ask = async (path, signal) => (path.startsWith('conversations.history') && ++pages === 2 ? { status: 429, body: {}, retryAfterMs: 2_000 } : ask(path, signal));
    expect(await placeOf(placesOf(account)).search('lunch', never)).toMatchObject({ againMs: 2_000, more: true });
  });

  it('forgets a channel that the app was taken out of, and finds one that it was added to', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const channels: Channel[] = [{ id: 'C1', name: 'shop', said: [{ user: 'U1', text: TEXT }] }, { id: 'C2', name: 'launch', isMember: false, said: [{ user: 'U2', text: 'Production is up.' }] }];
    const place = placeOf(placesOf(slack(channels)));
    expect((await place.search('production', never)).hits).toMatchObject([{ title: '#shop' }]);
    channels.forEach((one) => { one.isMember = one.id === 'C2'; });
    vi.advanceTimersByTime(31 * 60_000);
    expect((await place.search('production', never)).hits).toMatchObject([{ title: '#launch' }]);
  });

  it('reads the answers below a message, and shows them there', async () => {
    const account = slack([{ id: 'C1', name: 'shop', said: [{ user: 'U2', text: 'Where is it?', replies: [{ user: 'U3', text: 'The production list is with <@U1>.' }] }, { user: 'U2', text: 'Lunch?' }] }]);
    expect((await openFirst(placeOf(placesOf(account)), 'production')).map(({ who, text }) => [who, text]))
      .toEqual([['Kim Sato', 'Where is it?'], ['Lee Novak', 'The production list is with @Robin Vale.'], ['Kim Sato', 'Lunch?']]);
  });

  it('takes for the person only who has their full name alone, and no app', async () => {
    const said: Said[] = [{ user: 'U1', text: 'Production one' }, { user: 'U1', bot: 'Robin Vale', text: 'Production two' }];
    const by = async (more: Parameters<typeof slack>[1]) => (await placeOf(placesOf(slack([{ id: 'C1', name: 'shop', said }], more))).search('production', never)).hits.map(({ by: writer, who }) => [writer, who]);
    expect(await by({})).toEqual([['other', 'Robin Vale'], ['person', null]]);
    expect(await by({ names: { U9: 'Robin Vale' } })).toEqual([['other', 'Robin Vale'], ['other', 'Robin Vale']]);
    expect(await by({ own: ['Robin'] })).toEqual([['other', 'Robin Vale'], ['other', 'Robin Vale']]);
    expect(await by({ own: [], me: 'U1' })).toEqual([['other', 'Robin Vale'], ['person', null]]);
  });

  /** The same Slack, with something done to each answer. */
  const changed = (account: ReturnType<typeof slack>, change: (path: string, body: Record<string, unknown> & { messages: Record<string, unknown>[] }) => unknown) => {
    const { ask } = account;
    account.ask = async (path, signal) => {
      const answer = await ask(path, signal);
      const body = change(path, answer.body as never);
      return body ? { status: 200, body } : answer;
    };
    return account;
  };
  const PASSWORD = "What's the password for the shop?";

  it('counts a thread that Slack refuses as not read, and does not ask for it again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const late = { ts: tsOf(20), thread_ts: tsOf(0), user: 'U2', text: 'harbour-7-lamp for production', subtype: 'thread_broadcast' };
    const said: Said[] = [{ user: 'U2', text: 'Shop launch', replies: [{ user: 'U1', text: PASSWORD }] }, ...chatter(3), { user: 'U3', text: 'Production is up.' }, ...chatter(30)];
    const account = changed(slack([{ id: 'C1', name: 'shop', said }]), (path, { messages }) => {
      if (path.startsWith('conversations.replies')) return { ok: false, error: 'missing_scope' };
      if (path.startsWith('conversations.history')) {
        messages.unshift(late);
        messages.find(({ ts }) => ts === tsOf(0))!.latest_reply = tsOf(20);
      }
      return undefined;
    });
    const place = placeOf(placesOf(account));
    expect(await place.search('production harbour lamp', never)).toMatchObject({ hits: [], incomplete: 'the older messages' });
    vi.advanceTimersByTime(31 * 60_000);
    // What was written long after the last answer in it goes out.
    expect((await place.search('production lunch', never)).hits).not.toEqual([]);
    expect(account.asked.filter((path) => path.startsWith('conversations.replies'))).toHaveLength(1);
  });

  it('shows the first message of a page that has ten before it, and none before that', async () => {
    const said = chatter(40).map((one, n) => (n === 34 || n === 35 ? { ...one, text: `Production runs on harbour ${n}` } : one));
    const { hits } = await placeOf(placesOf(slack([{ id: 'C1', name: 'shop', said }], { page: 15 }))).search('production', never);
    expect(hits.map(({ around }) => around)).toEqual([expect.stringContaining('harbour 35')]);
  });

  it('keeps back a message whose question is on an older page, also when a thread brought many newer ones', async () => {
    const replies = Array.from({ length: 12 }, () => ({ user: 'U3', text: 'Noted.' }));
    const said: Said[] = [{ user: 'U1', text: PASSWORD }, { user: 'U3', text: 'Notes', replies }, { user: 'U2', text: 'harbour-7-lamp for production' }];
    const account = slack([{ id: 'C1', name: 'shop', said }], { page: 2 });
    let pages = 0;
    const { ask } = account;
    account.ask = async (path, signal) => (path.startsWith('conversations.history') && ++pages === 2 ? { status: 429, body: {}, retryAfterMs: 60_000 } : ask(path, signal));
    expect(await placeOf(slackPlaces(() => account, whose, { usual: 0, narrow: 0 })).search('production notes', never)).toMatchObject({ hits: [], againMs: 60_000 });
  });

  it('takes a message that was changed since as it is now, and shows none that was deleted', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const channel: Channel = { id: 'C1', name: 'shop', said: [{ user: 'U1', text: 'Where is it?' }, { user: 'U2', text: 'harbour-7-lamp for production' }, { user: 'U3', text: 'Production notes' }] };
    const place = placeOf(placesOf(slack([channel])));
    expect((await place.search('production', never)).hits).toHaveLength(2);
    channel.said[0].text = PASSWORD;
    vi.advanceTimersByTime(31 * 60_000);
    expect((await place.search('production', never)).hits).toEqual([]);
    Object.assign(channel, { said: [{ user: 'U1', text: 'Where is it?' }, { user: 'U2', text: 'This was deleted.', subtype: 'tombstone' }, channel.said[2]] });
    vi.advanceTimersByTime(31 * 60_000);
    expect((await place.search('production', never)).hits).toMatchObject([{ around: 'Production notes' }]);
  });

  it('goes by the name that a channel has now, and by each client in it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const channel: Channel = { id: 'C1', name: 'contoso-shop', said: [{ user: 'U2', text: 'Production is up.' }] };
    const places = placesOf(slack([channel]));
    const titles = async (card = CARD) => (await placeOf(places, card).search('production', never)).hits.map(({ title }) => title);
    expect([await titles(), await titles(cardOf('contoso'))]).toEqual([[], ['#contoso-shop']]);
    channel.name = 'northwind-shop';
    vi.advanceTimersByTime(31 * 60_000);
    expect([await titles(), await titles(cardOf('contoso'))]).toEqual([['#northwind-shop'], []]);
    channel.name = 'northwind-contoso';
    vi.advanceTimersByTime(31 * 60_000);
    expect([await titles(), await titles(cardOf('contoso'))]).toEqual([[], []]);
  });

  it('asks Slack nothing more once the person no longer agrees, and forgets what it read', async () => {
    const account = slack([{ id: 'C1', name: 'shop', said: [{ user: 'U2', text: 'Production is up.' }] }]);
    let isAgreed = true;
    const card = () => agreedPlaces([places], () => isAgreed)(CARD)[0];
    const places = placesOf(changed(account, (path) => { if (path.startsWith('conversations.list')) isAgreed = false; }));
    const place = card();
    await expect(place.search('production', never)).rejects.toBeInstanceOf(NoLongerAgreed);
    expect(account.asked).toHaveLength(2);
    isAgreed = true;
    changed(account, () => { isAgreed = true; });
    expect((await card().search('production', never)).hits).toHaveLength(1);
    expect(account.asked.slice(0, 3)).toEqual(['auth.test', account.asked[1], 'auth.test']);
  });

  it('may show nothing that it found once the account is disconnected', async () => {
    let now: ReturnType<typeof slack> | null = slack([{ id: 'C1', name: 'shop', said: [{ user: 'U2', text: 'Production is up.' }] }]);
    const place = placeOf(slackPlaces(() => now, whose, { usual: 0, narrow: 0 }));
    const { hits: [{ key }] } = await place.search('production', never);
    expect(place.mayShow!(key)).toBe(true);
    now = null;
    expect(place.mayShow!(key)).toBe(false);
  });

  it('takes an answer without its list for none', async () => {
    for (const what of ['users.list', 'conversations.list', 'conversations.history', 'conversations.replies']) {
      const account = changed(slack([{ id: 'C1', name: 'shop', said: [{ user: 'U2', text: 'Production is up.', replies: [{ user: 'U1', text: 'Fine.' }] }] }]), (path) => (path.startsWith(what) ? { ok: true } : undefined));
      await expect(placeOf(placesOf(account)).search('production', never)).rejects.toBeInstanceOf(PlaceUnread);
    }
  });

  it('reads and shows no channel of another client', async () => {
    const account = slack([{ id: 'C1', name: 'contoso-launch', said: [{ user: 'U1', text: TEXT }] }]);
    const places = placesOf(account);
    expect((await placeOf(places).search('production', never)).hits).toEqual([]);
    expect(account.asked.some((path) => path.startsWith('conversations.history'))).toBe(false);
    const { hits } = await placeOf(places, cardOf('contoso')).search('production', never);
    expect(hits).toHaveLength(1);
    expect(await placeOf(places).open(hits[0].key, never)).toEqual([]);
    expect(places(cardOf('hidden'))).toEqual([]);
    expect(slackPlaces(() => null, whose)(CARD)).toEqual([]);
  });

  it('shows no code, no password and no sign-in link, and says that a file was not read', async () => {
    const account = slack([{ id: 'D2', user: 'U2', said: [
      { user: 'U1', text: "What's the password for production?" }, { user: 'U2', text: 'harbour-7-lamp' }, ...chatter(12),
      { bot: 'Bank', text: 'Your production code is 482 913' }, { user: 'U2', text: 'Production: <https://shop.example/magic-link?token=a81bc81bdeadbeef|sign in>', files: [{}] },
    ] }]);
    const place = placeOf(placesOf(account));
    const { hits } = await place.search('production harbour lamp', never);
    const opened = (await Promise.all(hits.map(({ key }) => place.open(key, never)))).flat();
    const all = JSON.stringify([hits, opened.map(({ text, by }) => cleanOf(text, by))]);
    expect(all).not.toMatch(/harbour|482 913|a81bc81b/);
    expect(opened.some(({ incomplete }) => incomplete === 'a file')).toBe(true);
  });
});

describe('what Slack leaves out', () => {
  const QUESTION = "What's the password for the shop?";
  const ANSWER = 'harbour-7-lamp for production';
  const [FIRST, THEN] = ['1770000001.000100', '1770000001.000300'];
  const root = { ts: FIRST, thread_ts: FIRST, user: 'U2', text: 'The shop', reply_count: 2, latest_reply: THEN };
  const answer = { ts: THEN, thread_ts: FIRST, subtype: 'thread_broadcast', user: 'U2', text: ANSWER };
  /** One channel with these pages of messages and of answers. */
  const hits = async (history: unknown, replies: unknown, { names = {}, channel = { id: 'C1', name: 'shop', is_member: true } as object } = {}) => {
    const account = accountOf((name) => {
      if (name === 'auth.test') return { ok: true, user_id: 'UBOT' };
      if (name === 'users.list') return { ok: true, members: [{ id: 'U1', real_name: 'Robin Vale' }, { id: 'U2', real_name: 'Kim Sato', ...names }] };
      if (name === 'conversations.list') return { ok: true, channels: [channel] };
      return name === 'conversations.history' ? history : replies;
    });
    return placeOf(slackPlaces(() => account, whose, { usual: 0, narrow: 0 })).search('production', never);
  };
  const page = (messages: unknown[], more = {}) => ({ ok: true, messages, ...more });
  const whole = page([root, { ts: '1770000001.000200', thread_ts: FIRST, user: 'U2', text: 'Hello' }, answer]);

  it('is a gap: a page that names no next one, and a thread with fewer answers than Slack counts', async () => {
    expect((await hits(page([answer, root]), whole)).hits).toHaveLength(1);
    const plain = [{ ts: THEN, user: 'U2', text: ANSWER }];
    expect((await hits(page(plain), whole)).hits).toHaveLength(1);
    for (const given of [
      [page(plain, { has_more: true }), whole], [page([answer, root]), page([root], { has_more: true })], [page([answer, root]), page([])], [page([answer, root]), page([root, answer])],
      [page([answer, root]), { ok: false, error: 'missing_scope' }],
    ]) expect(await hits(given[0], given[1])).toMatchObject({ hits: [], more: true, incomplete: 'the older messages' });
  });

  it('goes by each name of a person', async () => {
    const said = page([{ ts: THEN, user: 'U2', text: ANSWER }]);
    const direct = { id: 'D1', is_im: true, user: 'U2' };
    const names = { profile: { display_name: 'Kim Contoso' } };
    expect((await hits(said, whole, { channel: direct })).hits).toMatchObject([{ who: 'Kim Sato' }]);
    expect((await hits(said, whole, { channel: direct, names })).hits).toEqual([]);
    // In a channel that names no client their message stays here, and where it names the card's they may write.
    expect((await hits(said, whole, { names })).hits).toEqual([]);
    expect((await hits(said, whole, { names, channel: { id: 'C1', name: 'northwind-shop', is_member: true } })).hits).toHaveLength(1);
    const asked = page([{ ts: FIRST, user: 'U2', text: QUESTION }, { ts: THEN, user: 'U1', text: ANSWER }]);
    expect((await hits(asked, whole, { names })).hits).toEqual([]);
  });

  it('forgets what it read when the person takes their agreement back during the last answer', async () => {
    let isAgreed = true;
    const account = slack([{ id: 'C1', name: 'shop', said: [{ user: 'U2', text: 'Production is up.' }] }]);
    const { ask } = account;
    account.ask = async (path, signal) => {
      const given = await ask(path, signal);
      if (path.startsWith('conversations.history')) isAgreed = false;
      return given;
    };
    const place = () => agreedPlaces([places], () => isAgreed)(CARD)[0];
    const places = placesOf(account);
    await expect(place().search('production', never)).rejects.toBeInstanceOf(NoLongerAgreed);
    account.ask = ask;
    isAgreed = true;
    const before = account.asked.length;
    expect((await place().search('production', never)).hits).toHaveLength(1);
    expect(account.asked.slice(before)).toContain('auth.test');
  });
});
