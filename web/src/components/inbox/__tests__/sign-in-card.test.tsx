import { text } from 'node:stream/consumers';
import { act, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { prerenderToNodeStream } from 'react-dom/static';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRAND } from '@dusk/shared';
import { signInLine, type CardSignIn, type SignInWords } from '@dusk/shared/t3-sign-ins';
import { CardDetail } from '@/components/inbox/CardDetail';
import { T3SignIn } from '@/components/inbox/T3SignIn';
import { clearThreadTimelineCache } from '@/components/inbox/useThreadTimeline';
import { json, mount, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import { PHONE_QUERY } from '@/hooks/usePhoneLayout';
import type { Source } from '@/lib/environments-api';
import { FluidProvider } from '@/lib/fluid-provider';
import { T3State } from '@/lib/open-in-t3';
import type { DashboardSnapshot, InboxCard, ThreadMessageItem } from '@/lib/types';
import { t3State } from '@/lib/__tests__/t3-state';

const at = (minute: number) => `2026-12-01T09:${String(minute).padStart(2, '0')}:00.000Z`;
const PAGE = 'https://signin.example.com/device?flow=paint-shop&state=9f8e7d';
const WORDS: SignInWords = {
  reason: `The shop needs the **sample list**.\nOpen ${PAGE} and enter the code.\n\n1. Say yes\n2. Come back`,
  url: PAGE, code: 'KLMN-4821', isWhole: true,
  fields: [
    { name: 'user', label: 'Email', placeholder: 'you@example.com', isHidden: false, isOptional: false },
    { name: 'password', label: 'Password', placeholder: null, isHidden: true, isOptional: false },
    { name: 'team', label: 'Team', placeholder: null, isHidden: false, isOptional: true },
  ],
};
const ONE = { name: null, label: 'Paint samples', placeholder: null, isHidden: true, isOptional: false };
const ASKED: CardSignIn = { id: 'item-1', kind: 'secret', label: 'Paint samples', words: WORDS };
/** The same where T3 takes the answer from here. */
const TAKES: CardSignIn = { ...ASKED, form: { mark: 'a'.repeat(64), isReadable: true } };
const without = (words?: Partial<SignInWords>): CardSignIn => ({ ...ASKED, words: words && { ...WORDS, ...words } });

/** The card as the server sends it: read over the link to "Studio", or by this computer's own history reader. */
function signInCard(where: 'link' | 'reader', signIn: CardSignIn | null = ASKED, change: Partial<InboxCard> = {}, source: Partial<Source> = {}): InboxCard {
  const machine = { environmentId: 'studio', environmentName: 'Studio', environmentKind: 'desktop', activeRoute: 'lan', stale: false, linkOut: 'web', ...source };
  const line = signIn ? signInLine(signIn) : 'The agent asks something in T3';
  return {
    id: 'card-1', fingerprint: 'fp-1', kind: 'auth_grant', workspace: 'work', priority: 'urgent', basePriority: 'urgent', score: 116, status: 'open',
    title: `Colours of the shop: ${line}`, summary: line, body: line, dueAt: null, askMessageId: null, items: [],
    threadId: where === 'link' ? '@studio/colours' : 'colours', threadTitle: 'Colours of the shop', threadLink: 't3-thread://v2/studio/colours',
    sender: 'Colours of the shop', channel: 'T3 Thread', buriedTurns: 0, askCreatedAt: at(10), updatedAt: at(10), snoozedUntil: null, resolvedAt: null,
    resolutionNote: null, appliedRuleIds: [], ...(where === 'link' ? machine : {}), ...change,
    metadata: {
      ...(signIn && { t3SignIn: signIn }),
      ...(where === 'link' ? { environment: { threadId: 'colours', askId: 'item-1', request: true, ...machine } }
        : { t3RuntimeRequest: { type: 'secret_request', turnItemId: 'item-1', label: 'Paint samples', status: 'waiting' } }),
      ...change.metadata,
    },
  } as unknown as InboxCard;
}

const TALK = [{ id: 'message-first', runId: 'run-1', role: 'user', createdBy: 'user', text: 'Get the paint samples.', createdAt: at(1) }] as ThreadMessageItem[];
const props = (card: InboxCard): ComponentProps<typeof CardDetail> => ({
  card, nowMs: Date.parse(at(30)), workspaceLabel: 'Work', threadCount: 1, threadFilterActive: false,
  snapshot: { syncedAt: at(30), workspaces: [{ id: 'work', label: 'Work' }], counts: {}, pushStatus: {}, voiceStatus: { available: false, model: 'none' },
    cards: [card], workstreams: [], projects: [], comms: [], health: [], subscriptions: [], trackers: [], rules: [], recentAudit: [] } as unknown as DashboardSnapshot,
  onToggleThreadFilter() {}, keysEnabled: true, onSnapshot() {}, onOpenHealth() {},
});

beforeEach(() => {
  clearThreadTimelineCache();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  stubWindow({ setInterval, clearInterval });
  vi.stubGlobal('fetch', async () => json({ ok: true, messages: TALK, activeRun: { runId: 'run-1', status: 'running', startedAt: at(12) } }));
});
afterEach(async () => {
  await unmountAll();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const show = (node: React.ReactNode) => renderToStaticMarkup(<T3State.Provider value={t3State()}><FluidProvider>{node}</FluidProvider></T3State.Provider>);
/** The page of an open card, once its conversation is there. */
async function page(card: InboxCard): Promise<string> {
  const { view } = await mount(() => CardDetail(props(card)));
  await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
  return show(view());
}
const words = (html: string) => html.replace(/<style.*?<\/style>/gs, '').replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');
const bubble = (html: string) => html.split('data-chat-variant="ask"')[1]!.split('data-chat-variant=')[0]!;
const dock = (html: string) => html.split('data-detail-dock')[1]!;
/** The foot of a card that has nothing there, which hides it. */
const NOTHING = /^="true" class="[^"]*has-\[&gt;div:empty\]:hidden[^"]*"><div class="[^"]*"><\/div>/;
/** What stands of the request itself, away or not. */
const request = (signIn: CardSignIn, { online = true, source = {} as Partial<Source> } = {}) =>
  show(<T3SignIn card={signInCard('link', signIn, {}, source)} signIn={signIn} online={online} onSnapshot={() => {}} />);

describe.each(['link', 'reader'] as const)('the card of a sign-in that is answered here, by the %s', (where) => {
  it('has its fields under what T3 says of it, and nothing at the foot', async () => {
    const html = await page(signInCard(where, TAKES));
    const place = where === 'link' ? 'T3 on Studio' : 'T3';
    expect(words(bubble(html))).toMatch(new RegExp(`Sign-in: Paint samples The shop needs the sample list .*Code KLMN-4821 Copy code Open signin.example.com Email Password Team \\(optional\\) `
      + `${place} keeps it in a private file that this agent can read. ${BRAND.name} passes it on and keeps nothing of it. Save securely Decline`));
    expect(bubble(html)).not.toMatch(/data-sign-in-fields|data-answer-blocked/);
    expect(dock(html)).toMatch(NOTHING);
    expect(html).not.toMatch(/data-answer-in-t3|data-prompt-composer|data-decision-panel|<textarea/);
    expect(words(html)).not.toMatch(/is working|working for/i);
  });

  it('has them on a phone too, with room under the last button', async () => {
    const wide = window.matchMedia;
    window.matchMedia = ((query: string) => ({ ...wide(query), matches: query === PHONE_QUERY })) as typeof window.matchMedia;
    const html = await page(signInCard(where, TAKES));
    expect(bubble(html).match(/<input/g)).toHaveLength(3);
    expect(html).toContain('pb-[max(16px,env(safe-area-inset-bottom))]');
    expect(dock(html)).toMatch(NOTHING);
  });

  it('only shows what is asked for while it is put off, and has no other field that somebody could take for the right one', async () => {
    const html = await page(signInCard(where, TAKES, { status: 'snoozed', snoozedUntil: at(59) }));
    expect(words(bubble(html))).toContain('T3 asks for Email');
    expect(words(dock(html))).toMatch(/Status: Snoozed .*Reopen/);
    expect(html).not.toMatch(/<input|<textarea|data-sign-in-form|data-prompt-composer/);
  });

  it.each([['saved_in_dusk', 'Done · answered here, saved in T3'], ['declined_in_dusk', 'Done · declined here'], ['saved_in_t3', 'Done · saved in T3'],
    ['t3_request_withdrawn', 'Closed · T3 stopped asking before it got an answer']])('cannot be opened again after T3 is done with it: %s', async (resolutionNote, said) => {
    const html = await page(signInCard(where, without(), { status: 'done', resolutionNote, resolvedAt: at(20) }));
    expect(words(html)).toContain(`Status: ${said}`);
    expect(words(dock(html))).not.toContain('Reopen');
  });

  it('can be opened again after a person marked it as done, while T3 still waits', async () => {
    expect(words(dock(await page(signInCard(where, without(), { status: 'done', resolutionNote: 'marked_done_in_inbox', resolvedAt: at(20) }))))).toContain('Reopen');
  });
});

it('keeps the fields of a sign-in while its machine is away, and says that nothing can go out', () => {
  const html = request(TAKES, { source: { stale: true } });
  expect(words(html)).toContain('Studio cannot be reached right now. You can answer this once it is back.');
  expect(html.match(/<input/g)).toHaveLength(3);
  expect(html.match(/<button[^>]*disabled=""[^>]*data-sign-in-(?:save|decline)|<button[^>]*data-sign-in-(?:save|decline)[^>]*disabled=""/g)).toHaveLength(2);
  expect(words(request(TAKES, { online: false }))).toContain(`${BRAND.name} cannot be reached right now. You can answer this once it is back.`);
});

it('does the same while the T3 on this computer is away, whose card the history reader still has', async () => {
  const html = bubble(await page(signInCard('reader', { ...TAKES, isAway: true })));
  expect(words(html)).toContain('T3 cannot be reached right now. You can answer this once it is back. Save securely Decline');
  expect(html.match(/<input/g)).toHaveLength(3);
  expect(html.match(/<button[^>]*disabled=""[^>]*data-sign-in-(?:save|decline)|<button[^>]*data-sign-in-(?:save|decline)[^>]*disabled=""/g)).toHaveLength(2);
  // When that T3 was away from the start, nothing here knows yet how to answer it.
  const early = bubble(await page(signInCard('reader', { ...ASKED, isAway: true })));
  expect(words(early)).toMatch(/Sign-in: Paint samples T3 cannot be reached right now\. The rest shows here once it is back\. The shop needs the sample list .*T3 asks for Email/);
  expect(early).not.toContain('<input');
  // What cannot be shown here at all does not come with it either.
  const partly = words(bubble(await page(signInCard('reader', { ...ASKED, isAway: true, words: { ...WORDS, isWhole: false } }))));
  expect(partly).toContain('T3 cannot be reached right now. The shop');
  expect(partly).toContain('Not all of it can be shown here. T3 shows the rest.');
  expect(words(bubble(await page(signInCard('reader', { ...TAKES, isAway: true }, { status: 'snoozed', snoozedUntil: at(59) }))))).not.toContain('cannot be reached');
});

describe('a sign-in that T3 takes no answer to from here', () => {
  it('says that its machine may only be read', async () => {
    const html = await page(signInCard('link', { ...ASKED, kept: 'read_only' }));
    expect(words(dock(html))).toContain('Studio can be read, but not answered from here. Allow answers in Connections , or answer it in T3. Open in T3');
    expect(dock(html)).toContain('href="?view=settings&amp;tab=connections"');
    expect(words(bubble(html))).toContain('T3 asks for Email');
    expect(html).not.toMatch(/<input|data-sign-in-form/);
  });

  it('says that this computer is not connected, or may only be read', async () => {
    expect(words(dock(await page(signInCard('reader', { ...ASKED, kept: 'not_connected' })))))
      .toContain(`Connect the computer that runs ${BRAND.name} in Connections to answer it here, or answer it in T3. Open in T3`);
    expect(words(dock(await page(signInCard('reader', { ...ASKED, kept: 'read_only' })))))
      .toContain(`T3 on the computer that runs ${BRAND.name} can be read, but not answered from here. Allow answers in Connections , or answer it in T3.`);
  });
});

describe.each(['link', 'reader'] as const)('the card of a sign-in that is answered in T3, by the %s', (where) => {
  it('shows all that T3 shows of it, and leads to T3 for the answer', async () => {
    const html = await page(signInCard(where));
    expect(words(bubble(html))).toMatch(new RegExp('Sign-in: Paint samples The shop needs the sample list .*Open signin.example.com and enter the code.*Say yes.*Come back.*'
      + 'Code KLMN-4821 Copy code Open signin.example.com .*T3 asks for Email · you@example.com Password Team · optional'));
    expect(bubble(html)).toMatch(/<strong>sample list<\/strong>\.<br/);
    expect(words(dock(html))).toContain('Answer this one in T3. Open in T3');
    expect(dock(html)).toMatch(/data-answer-in-t3.*href="https:\/\/app\.t3\.codes\/threads\/studio\/colours"/s);
  });

  it('takes no words here, and says nowhere that the agent works while it waits', async () => {
    const html = await page(signInCard(where));
    expect(html).not.toMatch(/data-prompt-composer|data-decision-panel|data-runtime-request|<textarea|<input/);
    expect(words(html)).not.toMatch(/is working|working for/i);
    expect([...html.matchAll(/data-action="(\w+)"/g)].map((match) => match[1])).toEqual(['done', 'snooze', 'priority', 'hide']);
  });

  it('does the same on a phone', async () => {
    const wide = window.matchMedia;
    window.matchMedia = ((query: string) => ({ ...wide(query), matches: query === PHONE_QUERY })) as typeof window.matchMedia;
    const html = await page(signInCard(where));
    expect(bubble(html)).toMatch(/data-sign-in-code.*data-sign-in-link.*data-sign-in-fields/s);
    expect(words(dock(html))).toContain('Answer this one in T3. Open in T3');
    expect(html).not.toMatch(/data-prompt-composer|<textarea|<input/);
  });

  it.each([
    ['saved_in_t3', 'Done · saved in T3'],
    ['declined_in_t3', 'Done · declined in T3'],
    ['t3_request_withdrawn', 'Closed · T3 stopped asking before it got an answer'],
  ])('says how it ended: %s', async (resolutionNote, said) => {
    const html = await page(signInCard(where, without(), { status: 'done', resolutionNote, resolvedAt: at(20) }));
    expect(words(html)).toContain(`Status: ${said}`);
    expect(words(bubble(html))).toContain('Sign-in: Paint samples');
    expect(html).not.toMatch(/data-sign-in|data-answer-in-t3/);
  });
});

it('still shows all of it while the card is put off', async () => {
  expect(bubble(await page(signInCard('link', ASKED, { status: 'snoozed', snoozedUntil: at(59) })))).toContain('data-sign-in-link');
});

it('sends a request that nobody here could read to T3', async () => {
  const html = await page(signInCard('link', null));
  expect(words(bubble(html))).toContain('The agent asks something in T3');
  expect(words(dock(html))).toContain('Answer this one in T3. Open in T3');
});

describe('the words of a sign-in', () => {
  it('leave out what the request does not have', () => {
    const html = request(without({ reason: 'Paste the key.', url: null, code: null, fields: [ONE] }));
    expect(words(html)).toBe(' Sign-in: Paint samples Paste the key. ');
    // What the field says of itself is more than the title.
    expect(words(request(without({ fields: [{ ...ONE, placeholder: 'sk-…' }] })))).toContain('T3 asks for Paint samples · sk-…');
    expect(words(request(without({ fields: [{ ...ONE, isOptional: true }] })))).toContain('T3 asks for Paint samples · optional');
  });

  it('name the host of each page they lead to, whatever the agent calls it', () => {
    const html = request(without({ url: 'https://signin.example.com.pages.example:8443/in', reason:
      `See https://signin.example.com, www.example.com or [signin.example.com](https://pages.example/in?as=you), then write to paint@example.com.` }));
    expect(words(html)).toContain('See signin.example.com , http://www.example.com or signin.example.com (pages.example) , then write to paint@example.com .');
    expect(words(html)).toContain('Open signin.example.com.pages.example:8443');
    // So do a picture that is only a link, and a mail address.
    expect(words(request(without({ reason: '# ![Sign in at example.com](https://pages.example/in.png)\n\nWrite to [paint@example.com](mailto:other@pages.example).' }))))
      .toMatch(/Sign in at example\.com \(pages\.example\).*paint@example\.com \(other@pages\.example\)/);
    // A name in other letters that looks like a known one stands as what it is.
    expect(words(request(without({ url: 'https://ex\u0430mple.com/' })))).toContain('Open xn--exmple-4nf.com');
    // Nobody but the page itself learns where the press came from.
    for (const [link] of html.matchAll(/<a [^>]*href="http[^>]*>/g)) expect(link).toMatch(/target="_blank" rel="noopener noreferrer"/);
  });

  it('say of each page whether it is encrypted, and keep a link and its address together', () => {
    const html = request(without({ url: 'http://signin.example.com/in', reason: 'See [the shop](http://pages.example/in), http://www.example.com/in, '
      + '![a map](http://maps.example/map.png), &#x202E;[the &rlm;list](https://lists.example/ "&#8238;") and [mine](https://signin.example.com@pages.example/).' }));
    expect(words(html)).toContain('Open http://signin.example.com');
    expect(words(html)).toMatch(/See the shop \(http:\/\/pages\.example\) , http:\/\/www\.example\.com , a map \(http:\/\/maps\.example\) , the list \(lists\.example\) and mine \./);
    // Both stand in one element that is read from left to right, and no sign that turns the direction is left.
    expect(html).toContain('dir="ltr" class="[unicode-bidi:isolate]"><bdi>the list</bdi> <bdi dir="ltr">(lists.example)</bdi></a>');
    expect(html).not.toMatch(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/);
    expect([...html.matchAll(/ href="([^"]+)"/g)].map(([, href]) => href)).toEqual(
      ['http://pages.example/in', 'http://www.example.com/in', 'http://maps.example/map.png', 'https://lists.example/', 'http://signin.example.com/in']);
    // A link that the agent did not close keeps its address, and the path of a file comes out of its own.
    expect(request(without({ reason: 'Open [the page](https://pages.example/in?flow=x' }))).toContain('href="https://pages.example/in?flow=x"');
    expect(words(request(without({ reason: '# See [it](/work/shop/%E2%80%AElist.html)' })))).toContain('/work/shop/list.html');
  });

  it('name what it is for as the agent wrote it, and the one field with it', () => {
    const whole = 'Paint samples of TEAM-BLUE';
    const html = request({ ...TAKES, label: 'Paint samples of [code redacted]', words: { ...WORDS, label: whole, fields: [{ name: null, label: whole, placeholder: null, isHidden: true, isOptional: false }] } });
    expect(words(html)).toContain(`Sign-in: ${whole} The shop`);
    expect(html).not.toMatch(/code redacted|<label/);
    expect(html).toContain(`aria-label="${whole}"`);
  });

  it('stay words: a page or a table in them is its text, and a file or a picture is no more than its name', async () => {
    const reason = ['Paste the key.', '```html\n<h1>All is well</h1>\n```', '```\n<!doctype html><title>Shop</title><p>Open now</p>\n```', '```csv\ncolour,price\nblue,4\n```',
      '/work/shop/list.html', '`/work/shop/prices.csv`', '![Shades](/work/shop/shades.png)', '# See /work/shop/more.png', '![Map](https://maps.example/map.png)', '| Colour |\n| --- |\n| Blue |'].join('\n\n');
    // Each part of it that loads by itself is there by then.
    const { prelude } = await prerenderToNodeStream(<FluidProvider><T3SignIn card={signInCard('reader')} signIn={without({ reason })} online onSnapshot={() => {}} /></FluidProvider>);
    const html = await text(prelude);
    expect(html).not.toMatch(/<iframe|<img|\/api\/media|data-image-card|data-chunk/);
    const said = words(html).replaceAll('&lt;', '<').replaceAll('&gt;', '>');
    for (const one of ['<h1>All is well</h1>', '<!doctype html><title>Shop</title><p>Open now</p>', 'colour,price blue,4', '/work/shop/list.html', '/work/shop/prices.csv',
      '/work/shop/shades.png', '/work/shop/more.png', 'Map (maps.example)', 'Blue']) expect(said).toContain(one);
    expect(html.match(/<table/g)).toHaveLength(1);
  });

  it('are no link when their address is no page', () => {
    for (const url of ['javascript:alert(1)', 'file:///etc/hosts', 'signin.example.com']) {
      expect(request(without({ url, reason: '' }))).not.toMatch(/<a |javascript|hosts/);
    }
  });

  it('say that T3 has more', () => {
    expect(words(request(without({ url: null, isWhole: false })))).toContain('Not all of it can be shown here. T3 shows the rest.');
    expect(request(ASKED)).not.toContain('data-sign-in-more');
  });

  it('say why they are missing', () => {
    expect(words(request(without(), { source: { stale: true } }))).toContain('Studio cannot be reached right now. The rest shows here once it is back.');
    expect(words(request(without(), { online: false }))).toContain(`${BRAND.name} cannot be reached right now.`);
    expect(words(request(without()))).toContain('The rest of it is not here yet. T3 shows it.');
    // What was read before stays readable.
    expect(words(request(ASKED, { source: { stale: true } }))).toMatch(/KLMN-4821(?!.*cannot be reached)/);
  });

  it('show which machine T3 asks to connect, whose address is no page to open', () => {
    const html = request({ id: 'item-2', kind: 'machine', label: 'build server', words: { ...WORDS, reason: 'The tests run there.', url: 'https://builds.example.com/', code: null, fields: [] } });
    expect(words(html)).toBe(' Connect a machine: build server The tests run there. Address https://builds.example.com/ ');
    expect(html).not.toContain('<a ');
  });
});
