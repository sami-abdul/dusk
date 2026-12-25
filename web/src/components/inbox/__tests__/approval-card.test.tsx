import { act, Children, cloneElement, isValidElement, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRAND, type T3Health } from '@dusk/shared';
import { approvalLine, type Approval, type ApprovalKind, type ApprovalNow, type CardApproval } from '@dusk/shared/t3-approvals';
import { installSessionStorage } from '@/components/composer/__tests__/card-harness';
import { CardDetail } from '@/components/inbox/CardDetail';
import { T3Approval } from '@/components/inbox/T3Approval';
import { clearThreadTimelineCache } from '@/components/inbox/useThreadTimeline';
import * as toastModule from '@/components/liquid-glass/glass-toast';
import { byAttr, findAll, hasAttr, json, mount, stubWindow, unmountAll } from '@/components/onboarding/__tests__/harness';
import { PHONE_QUERY } from '@/hooks/usePhoneLayout';
import type { Source } from '@/lib/environments-api';
import { FluidProvider } from '@/lib/fluid-provider';
import { T3State } from '@/lib/open-in-t3';
import type { DashboardSnapshot, InboxCard, ThreadMessageItem } from '@/lib/types';
import { t3State } from '@/lib/__tests__/t3-state';

/** Whether the person has read to the end. read-through.test.tsx has the rest of it. */
const reading = vi.hoisted(() => ({ isRead: true, toStart: null as (() => void) | null }));
vi.mock('@/hooks/useReadThrough', () => ({ useReadThrough: () => ({ startRef() {}, endRef() {}, ...reading }) }));

const at = (minute: number) => `2026-12-01T09:${String(minute).padStart(2, '0')}:00.000Z`;
const COMMAND = 'rm -r old-paint';
const ONCE = { decision: 'accept', label: null, warning: null } as const;
const SESSION = { decision: 'acceptForSession', label: null, warning: null } as const;
const NO = { decision: 'decline', label: null, warning: null } as const;
const ALL: Approval = {
  requestId: 'request-1', mark: 'mark-1', kind: 'command', title: null, called: null, tool: null, words: COMMAND, fields: [], change: null,
  reason: 'The *old* files are in the way.', app: null, hooks: null, despite: null, folder: '/work/shop', choices: [ONCE, SESSION, NO], takesReason: true,
};
const says = (change: Partial<Approval> = {}, now: Partial<ApprovalNow> = {}): ApprovalNow => ({ approval: { ...ALL, ...change }, kept: null, tried: null, ...now });
const ASKED: CardApproval = { requestId: 'request-1', kind: 'command', version: 'version-1' };

/** The card of an approval as the server sends it: read over the link to "Studio", or by this computer's own history reader. */
function askCard(where: 'link' | 'reader', change: Partial<InboxCard> = {}, { asked = ASKED, source = {} as Partial<Source> } = {}): InboxCard {
  const machine = { environmentId: 'studio', environmentName: 'Studio', environmentKind: 'desktop', activeRoute: 'lan', stale: false, linkOut: 'web', ...source };
  const line = approvalLine(asked.kind);
  return {
    id: 'card-1', fingerprint: 'fp-1', kind: 'auth_grant', workspace: 'work', priority: 'high', basePriority: 'high', score: 91, status: 'open',
    title: `Colours of the shop: ${line}`, summary: line, body: line, dueAt: null, askMessageId: null, items: [],
    threadId: where === 'link' ? '@studio/colours' : 'colours', threadTitle: 'Colours of the shop', threadLink: 't3-thread://v2/studio/colours',
    sender: 'Colours of the shop', channel: 'T3 Thread', buriedTurns: 0, askCreatedAt: at(10), updatedAt: at(10), snoozedUntil: null, resolvedAt: null,
    resolutionNote: null, appliedRuleIds: [], ...(where === 'link' ? machine : {}), ...change,
    metadata: {
      t3Approval: asked,
      ...(where === 'link' ? { environment: { threadId: 'colours', askId: 'request-1', request: true, ...machine } }
        : { t3RuntimeRequest: { type: 'approval_request', requestId: 'request-1', turnItemId: 'item-1', requestKind: asked.kind, status: 'waiting' } }),
      ...change.metadata,
    },
  } as unknown as InboxCard;
}
const snapshotOf = (cards: InboxCard[]) => ({
  syncedAt: at(30), workspaces: [{ id: 'work', label: 'Work' }], counts: {}, pushStatus: {}, voiceStatus: { available: false, model: 'none' },
  cards, workstreams: [], projects: [], comms: [], health: [], subscriptions: [], trackers: [], rules: [], recentAudit: [],
}) as unknown as DashboardSnapshot;

/** What T3 says of the approval each time a page asks, the last one again and again, and what the server says to an answer. */
let now: (ApprovalNow | Response)[];
let answers: Response[];
let sent: unknown[];
let reads: number;
let stores: ReturnType<typeof installSessionStorage>;
const kept = () => [...stores.shared, ...stores.own];
let root: Root | undefined;
let shown: DashboardSnapshot[];

type Props = Record<string, unknown> & { children?: ReactNode };
// As in the other tests of a form, the panel runs with its state on a root without a page. So do the parts of it that
// have one, and what each of them returned last is put together to what a person sees.
const LIVE = ['Whole', 'Answers'];
let returned: Map<string, ReactNode>;
const nameOf = ({ type }: ReactElement) => (typeof type === 'function' ? type.name : '');
const live = (node: ReactNode): ReactElement[] => Children.toArray(node).filter((one) => isValidElement<Props>(one))
  .flatMap((one) => (LIVE.includes(nameOf(one)) ? [one] : live(one.props.children)));
function Part({ el }: { el: ReactElement }) {
  const node = (el.type as (props: unknown) => ReactNode)(el.props);
  returned.set(nameOf(el), node);
  return live(node).map((one) => <Part key={`${nameOf(one)} ${one.key}`} el={one} />);
}
const together = (node: ReactNode): ReactNode => Children.map(node, (one) => (!isValidElement<Props>(one) ? one
  : LIVE.includes(nameOf(one)) ? together(returned.get(nameOf(one))) : one.props.children === undefined ? one : cloneElement(one, {}, together(one.props.children))));
const view = () => together(returned.get('T3Approval'));
const words = (node: ReactNode = view()) => renderToStaticMarkup(<T3State.Provider value={t3State()}><FluidProvider>{node}</FluidProvider></T3State.Provider>)
  .replace(/<style.*?<\/style>/gs, '').replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
const settle = () => act(async () => { for (let i = 0; i < 6; i += 1) await new Promise((done) => setTimeout(done, 0)); });

async function open(card: InboxCard, { online = true, t3 = t3State() }: { online?: boolean; t3?: T3Health } = {}) {
  root ??= createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: new EventTarget(), addEventListener() {} } as unknown as HTMLElement);
  const asked = card.metadata.t3Approval as CardApproval;
  await act(async () => root!.render(<T3State.Provider value={t3}>
    <Part key={card.id} el={<T3Approval card={card} asked={asked} online={online} onSnapshot={(snapshot) => shown.push(snapshot)} />} />
  </T3State.Provider>));
  await settle();
}
async function leave() {
  await act(async () => root?.unmount());
  root = undefined;
}
/** The buttons in the order they stand in, with the ones that take no press yet in brackets. */
const buttons = () => findAll(view(), ({ props }) => 'onPress' in props).map(({ props }) => (props.isOff ? `(${words(<>{props.children}</>)})` : words(<>{props.children}</>)));
/** A press as the button itself takes it, which lets none through while it is off. */
async function press(attr: string, value?: string) {
  const { isOff, onPress } = byAttr(view(), attr, value) as { isOff: boolean; onPress(): void };
  if (!isOff) await act(async () => onPress());
  await settle();
}
const reason = () => byAttr(view(), 'data-approval-reason') as { value: string; onChange(event: unknown): void };
const write = (value: string) => act(async () => reason().onChange({ target: { value } }));
const refused = (status: number, error: string, more: object = {}) => json({ error, dispatchFailedBeforeDelivery: status !== 503, ...more }, status);
const ok = () => json({ ok: true, snapshot: snapshotOf([]) });

beforeEach(() => {
  clearThreadTimelineCache();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  stores = installSessionStorage();
  returned = new Map();
  Object.assign(reading, { isRead: true, toStart: null });
  [now, answers, sent, shown, reads] = [[says()], [], [], [], 0];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url.includes('/messages')) return json({ ok: true, messages: TALK, activeRun: { runId: 'run-1', status: 'running', startedAt: at(12) } });
    if (url === '/api/snapshot') return json(snapshotOf([]));
    expect(url).toBe('/api/cards/card-1/approval');
    if (init?.method === 'POST') {
      sent.push(JSON.parse(String(init.body)));
      return answers.shift()!;
    }
    reads += 1;
    const next = now.length > 1 ? now.shift()! : now[0]!;
    return next instanceof Response ? next.clone() : json(next);
  });
});
afterEach(async () => {
  await leave();
  await unmountAll();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('what an agent asks leave for', () => {
  it('stands there whole, with where, and why in the words of the agent, and then what T3 offers', async () => {
    await open(askCard('link'));
    expect(words()).toBe(`Wants to run a command Command ${COMMAND} The agent's folder on Studio /work/shop Why, in the words of the agent The *old* files are in the way. `
      + 'Decline Allow once The agent can then run more commands in this session without asking. Allow for this session');
    expect(buttons()).toEqual(['Decline', 'Allow once', 'Allow for this session']);
    // None of it is in the page's own store.
    expect(kept().join()).not.toMatch(/old-paint|in the way/);
  });

  it('names all else that the agent and its T3 say of it', async () => {
    now = [says({ kind: 'mcp-elicitation', title: 'Paint shop', app: 'Colours', words: 'May I order **six** tins?', reason: null, folder: null,
      hooks: { branch: 'blue', files: ['.husky/pre-push'], commands: [{ name: 'check', command: 'pnpm test' }] } })];
    await open(askCard('reader', {}, { asked: { ...ASKED, kind: 'mcp-elicitation' } }));
    expect(words()).toMatch(/^Asks for your permission App Colours Title Paint shop Request May I order \*\*six\*\* tins\? Branch blue Hook file \.husky\/pre-push Hook check What this hook runs pnpm test Decline /);
  });

  it('numbers the lines of a long one, and says which letters do not show', async () => {
    now = [says({ words: 'pnpm build\nrm -r \u200Bsrc', reason: null, folder: null })];
    await open(askCard('link'));
    expect(words()).toContain('Command 1 pnpm build 2 rm -r U+200B src A mark such as U+200B stands for a letter that does not show, or that only looks like another one.');
    now = [says({ mark: 'mark-2', words: 'pnpm build', reason: null, folder: null })];
    await open(askCard('link', {}, { asked: { ...ASKED, version: 'version-2' } }));
    expect(words()).not.toContain('U+200B');
  });

  it.each([
    ['ask_rule', 'This agent has full access, but a rule in its own settings asks for this.'],
    ['provider_check', 'This agent has full access, but it stops here for a check of its own.'],
  ] as const)('says why an agent with full access asks all the same: %s', async (despite, line) => {
    now = [says({ despite })];
    await open(askCard('link'));
    expect(words()).toContain(`Wants to run a command ${line} Command`);
  });

  it.each<[ApprovalKind, string]>([
    ['command', 'run more commands in this session without asking'], ['tool', 'do this again in this session without asking'],
    ['file-read', 'read more files in this session without asking'], ['file-change', 'change more files in this session without asking'],
    ['mcp-elicitation', 'do this again in this session without asking'], ['permission', 'keeps this access for the rest of the session'],
    ['other', 'do this again in this session without asking'],
  ])('says what leave for the session covers: %s', async (kind, line) => {
    now = [says({ kind })];
    await open(askCard('link', {}, { asked: { ...ASKED, kind } }));
    expect(words()).toMatch(new RegExp(`^${approvalLine(kind)} .*The agent (can )?then ${line}\\. Allow for this session$`));
  });

  it('shows what the agent calls a command above the real command, never as the command', async () => {
    now = [says({ called: 'Check the staging files', words: 'rm -rf /tmp/staging', reason: null, folder: null })];
    await open(askCard('link'));
    expect(words()).toMatch(/^Wants to run a command What the agent calls it Check the staging files Command rm -rf \/tmp\/staging Decline /);
  });

  it('never calls a non-shell tool Command, names it and every field, and marks hidden letters in field names too', async () => {
    now = [says({
      kind: 'tool',
      called: 'Claude wants to use mcp__post__send_note',
      tool: 'mcp__post__send_note',
      words: '',
      fields: [
        { name: 'to', value: 'sam@example.test', isCode: true },
        { name: 'body\u200B', value: 'Line one\nLine two', isCode: true },
      ],
      reason: null,
      folder: null,
    })];
    await open(askCard('link', {}, { asked: { ...ASKED, kind: 'tool' } }));
    const shownText = words();
    expect(shownText).not.toContain('Command');
    expect(shownText).toContain('Wants to use a tool What the agent calls it Claude wants to use mcp__post__send_note Tool mcp__post__send_note');
    expect(shownText).toContain('to sam@example.test');
    expect(shownText).toContain('body U+200B 1 Line one 2 Line two');
    expect(shownText).toContain('A mark such as U+200B stands for a letter that does not show, or that only looks like another one.');
  });

  it('shows a file change with its diff, with before and after, or with one plain line when T3 names only the file', async () => {
    now = [says({
      kind: 'file-change', called: 'Claude wants to edit notes.txt', words: 'notes.txt',
      change: { diff: '--- a/notes.txt\n+++ b/notes.txt\n-old\n+new', before: null, after: null, omitted: false },
      reason: null, folder: null,
    })];
    await open(askCard('link', {}, { asked: { ...ASKED, kind: 'file-change' } }));
    expect(words()).toContain('Wants to change files What the agent calls it Claude wants to edit notes.txt File notes.txt Change 1 --- a/notes.txt');
    expect(words()).not.toContain('T3 does not say what changes');

    now = [says({
      mark: 'mark-before-after', kind: 'file-change', words: 'notes.txt',
      change: { diff: null, before: 'old text', after: 'new text', omitted: false },
      reason: null, folder: null,
    })];
    await open(askCard('link', {}, { asked: { ...ASKED, kind: 'file-change', version: 'v-ba' } }));
    expect(words()).toContain('File notes.txt Before old text After new text');

    now = [says({
      mark: 'mark-omitted', kind: 'file-change', words: 'notes.txt',
      change: { diff: null, before: null, after: null, omitted: true },
      reason: null, folder: null,
    })];
    await open(askCard('link', {}, { asked: { ...ASKED, kind: 'file-change', version: 'v-omitted' } }));
    expect(words()).toContain('File notes.txt T3 does not say what changes in this file.');
    expect(buttons()).toEqual(['Decline', 'Allow once', 'Allow for this session']);

    now = [says({
      mark: 'mark-omitted-many', kind: 'file-change', words: 'edit a.txt\nedit b.txt',
      change: { diff: null, before: null, after: null, omitted: true },
      reason: null, folder: null,
    })];
    await open(askCard('link', {}, { asked: { ...ASKED, kind: 'file-change', version: 'v-omitted-many' } }));
    expect(words()).toContain('Files 1 edit a.txt 2 edit b.txt T3 does not say what changes in these files.');
  });

  it('re-reads automatically when the sibling arrives late and again when it grows', async () => {
    now = [
      { approval: null, kept: null, tried: null },
      says({ mark: 'mark-sib-1', kind: 'tool', tool: 'mcp__post__send', words: '', fields: [{ name: 'to', value: 'sam', isCode: true }], reason: null, folder: null }),
      says({ mark: 'mark-sib-2', kind: 'tool', tool: 'mcp__post__send', words: '', fields: [{ name: 'to', value: 'sam', isCode: true }, { name: 'cc', value: 'all', isCode: true }], reason: null, folder: null }),
    ];
    await open(askCard('link', {}, { asked: { ...ASKED, kind: 'other', version: 'v-missing' } }));
    expect(words()).toContain('Asks for your permission Not all of this can be shown here.');
    expect(buttons()).toEqual([]);

    await open(askCard('link', {}, { asked: { ...ASKED, kind: 'tool', version: 'v-arrived' } }));
    expect(words()).toContain('Wants to use a tool');
    expect(words()).toContain('Tool mcp__post__send to sam');
    expect(words()).not.toContain('The agent changed what it asks');
    expect(buttons()).toEqual(['Decline', 'Allow once', 'Allow for this session']);

    await open(askCard('link', {}, { asked: { ...ASKED, kind: 'tool', version: 'v-grew' } }));
    expect(words()).toContain('The agent changed what it asks. Read it again, then answer.');
    expect(words()).toContain('cc all');
    expect(reads).toBe(3);
  });

  it('has only the answers that T3 offers, and says so where the agent means something else by one', async () => {
    now = [says({ choices: [{ ...ONCE, label: 'Allow and remember for this folder', warning: 'This also opens the folder above.' }], takesReason: false })];
    await open(askCard('link'));
    expect(buttons()).toEqual(['Allow']);
    expect(words()).toContain('“Allow” in the words of the agent Allow and remember for this folder Warning for “Allow” This also opens the folder above. Allow');
    expect(hasAttr(view(), 'data-approval-reason')).toBe(false);
  });
});

describe('an answer to it', () => {
  it.each([
    ['accept', 'Allowed once on Studio'], ['acceptForSession', 'Allowed for this session on Studio'], ['decline', 'Declined on Studio'],
  ] as const)('goes to these very words, and says where it went: %s', async (decision, told) => {
    const toast = vi.spyOn(toastModule.toast, 'success').mockReturnValue('toast-1');
    answers = [ok()];
    await open(askCard('link'));
    await press('data-approve', decision);
    expect(sent).toEqual([{ requestId: 'request-1', mark: 'mark-1', decision }]);
    // The headline is the same on many cards, so the thread names it.
    expect(toast.mock.calls).toEqual([[told, expect.objectContaining({ data: { cardId: 'card-1', cardTitle: 'Colours of the shop' } })]]);
    expect(shown).toHaveLength(1);
  });

  it('is an "Allowed" without "once" where the agent has another name for its yes', async () => {
    const toast = vi.spyOn(toastModule.toast, 'success').mockReturnValue('toast-1');
    now = [says({ choices: [{ ...ONCE, label: 'Allow until the next start' }, NO] })];
    answers = [ok()];
    await open(askCard('reader'));
    await press('data-approve', 'accept');
    expect(toast.mock.calls[0]![0]).toBe('Allowed');
  });

  it('waits until the words were read, and leads to their start', async () => {
    Object.assign(reading, { isRead: false });
    await open(askCard('link'));
    expect(buttons()).toEqual(['(Decline)', '(Allow once)', '(Allow for this session)']);
    for (const decision of ['accept', 'acceptForSession', 'decline']) await press('data-approve', decision);
    expect(sent).toEqual([]);
    expect(words()).not.toContain('Read this from its start');
    const toStart = vi.fn();
    Object.assign(reading, { toStart });
    await open(askCard('link'));
    expect(words()).toContain('Read this from its start before you answer. Go to the start');
    (byAttr(view(), 'data-approval-start').onClick as () => void)();
    expect(toStart).toHaveBeenCalled();
  });

  it('takes a reason with a no and with nothing else, and keeps it until it went out', async () => {
    await open(askCard('link'));
    await write('  Keep the red one. ');
    expect(buttons()).toEqual(['Decline', '(Allow once)', '(Allow for this session)']);
    expect(words()).toContain('To allow this, clear what you wrote. It goes out only with “Decline”.');
    await press('data-approve', 'accept');
    expect(sent).toEqual([]);
    // It is there again after a look at another card.
    await leave();
    await open(askCard('link'));
    expect(reason().value).toBe('  Keep the red one. ');
    answers = [ok()];
    await press('data-approve', 'decline');
    expect(sent).toEqual([{ requestId: 'request-1', mark: 'mark-1', decision: 'decline', feedback: 'Keep the red one.' }]);
    expect(kept()).toEqual([]);
  });

  it('says when it did not go out, and reads the words again', async () => {
    answers = [refused(409, 'T3 on Studio did not take this answer. Open the thread in T3 and answer there.')];
    await open(askCard('link'));
    await press('data-approve', 'accept');
    expect(words()).toContain('Not sent T3 on Studio did not take this answer. Open the thread in T3 and answer there. Decline Allow once');
    expect(reads).toBe(2);
    // The page has what else changed on the card.
    expect(shown).toHaveLength(1);
  });

  it('can only be given again when nobody knows whether it arrived', async () => {
    const lost = 'T3 did not answer, so it is not known whether your answer arrived.';
    answers = [refused(503, lost, { mayHaveArrived: true }), refused(503, lost, { mayHaveArrived: true }), ok()];
    // The machine is away by then, so nobody reads what T3 has now.
    now = [says(), refused(503, 'Studio cannot be reached right now.')];
    await open(askCard('link'));
    await write('Keep it.');
    await press('data-approve', 'decline');
    expect(words()).toContain(`Not known yet whether your answer arrived ${lost} You said “Decline”, with “Keep it.”. You can send the same answer again. It arrives only once. Send the same answer again`);
    expect(buttons()).toEqual(['Send the same answer again']);
    expect(hasAttr(view(), 'data-approval-reason')).toBe(false);
    await press('data-approve-again');
    await press('data-approve-again');
    expect(sent).toEqual([1, 2, 3].map(() => ({ requestId: 'request-1', mark: 'mark-1', decision: 'decline', feedback: 'Keep it.' })));
  });

  it('is the same one on every page once it may have arrived, until T3 says that it did not', async () => {
    now = [says({}, { tried: { decision: 'accept' } })];
    await open(askCard('link', {}, { asked: { ...ASKED, isUnsure: true } }));
    expect(words()).toContain('Not known yet whether your answer arrived You said “Allow once”. You can send the same answer again. It arrives only once. Send the same answer again');
    now = [says()];
    await open(askCard('link'));
    expect(buttons()).toEqual(['Decline', 'Allow once', 'Allow for this session']);
  });

  it('that fails after the person has left the card is told all the same', async () => {
    const toast = vi.spyOn(toastModule.toast, 'error').mockReturnValue('toast-1');
    let fail!: (response: Response) => void;
    answers = [new Promise<Response>((done) => { fail = done; }) as unknown as Response];
    await open(askCard('link'));
    await press('data-approve', 'accept');
    expect(buttons()).toEqual(['(Decline)', '(Allow once)', '(Allow for this session)']);
    await leave();
    fail(refused(409, 'The agent changed what it asks. Read it again, then answer.'));
    await settle();
    expect(toast.mock.calls).toEqual([['Not sent', expect.objectContaining({ description: 'The agent changed what it asks. Read it again, then answer.' })]]);
  });
});

describe('an approval that changes while a person looks', () => {
  it('shows the new words, says that they are new, and keeps what was typed', async () => {
    await open(askCard('link'));
    await write('Not the red one.');
    now = [says({ mark: 'mark-2', words: 'rm -r new-paint' })];
    await open(askCard('link', {}, { asked: { ...ASKED, version: 'version-2' } }));
    expect(words()).toMatch(/^Wants to run a command The agent changed what it asks\. Read it again, then answer\. Command rm -r new-paint /);
    expect(reason().value).toBe('Not the red one.');
    answers = [ok()];
    await press('data-approve', 'decline');
    expect(sent).toEqual([{ requestId: 'request-1', mark: 'mark-2', decision: 'decline', feedback: 'Not the red one.' }]);
  });

  it('says that the agent asks the same again, once what the person saw is over', async () => {
    await open(askCard('link'));
    now = [says({ mark: 'mark-again' })];
    // Somebody allowed it in T3 meanwhile, and then the agent asked for it once more.
    await open(askCard('link', { status: 'done', resolutionNote: 'allowed_in_t3' }));
    expect(words()).not.toContain('asks this again');
    await open(askCard('link'));
    expect(words()).toMatch(/^Wants to run a command The agent asks this again\. Read it again, then answer\. Command rm -r old-paint /);
    answers = [ok()];
    await press('data-approve', 'accept');
    expect(sent).toEqual([{ requestId: 'request-1', mark: 'mark-again', decision: 'accept' }]);
  });

  it('shows no words of before while the new ones are on their way', async () => {
    await open(askCard('link'));
    vi.stubGlobal('fetch', () => new Promise(() => undefined));
    await open(askCard('link', {}, { asked: { ...ASKED, version: 'version-2' } }));
    expect(words()).toBe('Wants to run a command Reading the rest from T3…');
  });

  it('drops the prior asking and shows the error with Try again when a newer asking under the same version fails to load', async () => {
    now = [
      says({}, { tried: { decision: 'accept' } }),
      refused(409, 'T3 is still writing down what the agent asks now. Try again in a moment.'),
      says({ mark: 'mark-2', folder: '/work/prod' }),
    ];
    await open(askCard('link', {}, { asked: { ...ASKED, isUnsure: true }, source: { askAt: at(10) } as Partial<Source> }));
    expect(buttons()).toEqual(['Send the same answer again']);
    // Same requestId and version, newer askAt, and the refetch hits 409 while T3 writes the next step.
    await open(askCard('link', {}, { asked: ASKED, source: { askAt: at(12) } as Partial<Source> }));
    expect(words()).toBe('Wants to run a command T3 is still writing down what the agent asks now. Try again in a moment. Try again');
    expect(buttons()).toEqual([]);
    await act(async () => (byAttr(view(), 'again').again as () => void)());
    await settle();
    expect(words()).toContain('The agent changed what it asks. Read it again, then answer.');
    expect(words()).toContain('/work/prod');
    expect(buttons()).toEqual(['Decline', 'Allow once', 'Allow for this session']);
  });
});

describe('an approval that takes no answer from here', () => {
  it.each<[ApprovalNow['kept'], string]>([
    ['over', 'T3 no longer waits for this.'],
    ['gone', "The agent's session has ended, so it takes no answer any more. Start it again in T3. Open in T3"],
    ['read_only', 'Studio can be read, but not answered from here. Allow answers in Connections , or answer it in T3. Open in T3'],
    ['not_connected', 'Connect Studio in Connections to answer it here, or answer it in T3. Open in T3'],
    ['away', 'T3 cannot be reached right now. You can answer this once it is back. Try again'],
  ])('shows the words, and why: %s', async (why, line) => {
    now = [says({}, { kept: why })];
    await open(askCard('link'));
    expect(words()).toContain(COMMAND);
    expect(words().endsWith(` ${line}`)).toBe(true);
    expect(buttons()).toEqual([]);
  });

  it('leads to T3 when nothing of what T3 offers can be given here', async () => {
    now = [says({ choices: [] })];
    await open(askCard('link'));
    expect(words()).toMatch(/T3 offers no answer to this that can be given here\. Answer it in T3\. Open in T3$/);
  });

  it('leads to T3 when not all of it can be shown', async () => {
    now = [says({}, { approval: null })];
    await open(askCard('reader'));
    expect(words()).toBe('Wants to run a command Not all of this can be shown here. Answer it in T3. Open in T3');
  });

  it('says what is out of reach, and reads the words once it is back', async () => {
    const asleep = askCard('link', { stale: true } as Partial<InboxCard>, { source: { stale: true } });
    await open(asleep);
    expect(words()).toBe('Wants to run a command Studio cannot be reached right now. The rest shows here once it is back.');
    expect(reads).toBe(0);
    await open(askCard('link'));
    expect(words()).toContain(COMMAND);
    // Away again, the words stay, and nothing goes out.
    await open(asleep);
    expect(words()).toContain('Studio cannot be reached right now. You can answer this once it is back.');
    expect(buttons()).toEqual(['(Decline)', '(Allow once)', '(Allow for this session)']);
    await open(askCard('link'), { online: false });
    expect(words()).toContain(`${BRAND.name} cannot be reached right now. You can answer this once it is back.`);
  });

  it('reads the words of this computer from its history while its T3 is closed, and again once that runs', async () => {
    const closed = t3State();
    closed.machines[0]!.state = 'history';
    // The answers belong to what an answer is for, so the same words have another mark without them.
    now = [says({ mark: 'mark-history', choices: [], takesReason: false }, { kept: 'away' })];
    await open(askCard('reader'), { t3: closed });
    expect(words()).toMatch(new RegExp(`${COMMAND} .*T3 cannot be reached right now\\. You can answer this once it is back\\. Try again$`));
    now = [says()];
    await open(askCard('reader'));
    expect(buttons()).toEqual(['Decline', 'Allow once', 'Allow for this session']);
    expect(words()).not.toContain('The agent changed what it asks');
  });

  it('says that the agent changed its words since its history said them', async () => {
    now = [says({ mark: 'mark-history', choices: [], takesReason: false }, { kept: 'away' })];
    await open(askCard('reader'));
    now = [says({ mark: 'mark-2', words: 'rm -r new-paint' })];
    await open(askCard('reader', {}, { asked: { ...ASKED, version: 'version-2' } }));
    expect(words()).toMatch(/^Wants to run a command The agent changed what it asks\. Read it again, then answer\. Command rm -r new-paint /);
  });

  it('says why the words cannot be read, and tries again on a press', async () => {
    now = [refused(503, 'What the agent wants cannot be read right now.'), says()];
    await open(askCard('reader'));
    expect(words()).toBe('Wants to run a command What the agent wants cannot be read right now. Try again');
    await act(async () => (byAttr(view(), 'again').again as () => void)());
    await settle();
    expect(words()).toContain(COMMAND);
  });

  it.each(['done', 'snoozed', 'hidden'] as const)('has no buttons on a card that is %s, and still says what was asked', async (status) => {
    now = [says({}, { kept: status === 'done' ? 'over' : null })];
    await open(askCard('link', { status }));
    expect(words()).toMatch(/^Wants to run a command Command rm -r old-paint .* in the way\.$/);
  });
});

const TALK = [{ id: 'message-first', runId: 'run-1', role: 'user', createdBy: 'user', text: 'Clear the paint folder.', createdAt: at(1) }] as ThreadMessageItem[];
const props = (card: InboxCard): ComponentProps<typeof CardDetail> => ({
  card, snapshot: snapshotOf([card]), nowMs: Date.parse(at(30)), workspaceLabel: 'Work', threadCount: 1, threadFilterActive: false,
  onToggleThreadFilter() {}, keysEnabled: true, onSnapshot() {}, onOpenHealth() {},
});

describe.each(['link', 'reader'] as const)('the page of a card with an approval, by the %s', (where) => {
  async function page(card: InboxCard, phone = false): Promise<string> {
    stubWindow({ setInterval, clearInterval, matchMedia: (query: string) => ({ matches: phone && query === PHONE_QUERY, addEventListener() {}, removeEventListener() {} }) });
    const { view: whole } = await mount(() => CardDetail(props(card)));
    await settle();
    return renderToStaticMarkup(<T3State.Provider value={t3State()}><FluidProvider>{whole()}</FluidProvider></T3State.Provider>);
  }
  const plain = (html: string) => html.replace(/<style.*?<\/style>/gs, '').replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

  it.each([['a computer', false], ['a phone', true]])('has it where the agent asks, on %s, and nothing else to answer with', async (_what, phone) => {
    const html = await page(askCard(where), phone);
    expect(html.split('data-chat-variant="ask"')[1]).toContain('data-approval="command"');
    expect(html.match(/data-approval="/g)).toHaveLength(1);
    expect(html).not.toMatch(/data-prompt-composer|data-decision-panel|data-answer-in-t3/);
    // Nothing stands below, so there is no empty bar either.
    expect(html.split('data-detail-dock')[1]).toMatch(/^="true" class="[^"]*has-\[&gt;div:empty\]:hidden[^"]*"><div class="[^"]*"><\/div>/);
    // The agent does not work while it waits.
    expect(plain(html)).not.toMatch(/is working|working for/i);
  });

  it('says how it ended, and asks for nothing once it is over', async () => {
    for (const [note, line] of [
      ['allowed_in_dusk', 'Done · allowed here'], ['allowed_in_t3', 'Done · allowed in T3'],
      ['allowed_for_session_in_dusk', 'Done · allowed here for the session'], ['allowed_for_session_in_t3', 'Done · allowed in T3 for the session'],
      ['declined_in_dusk', 'Done · declined here'], ['declined_in_t3', 'Done · declined in T3'], ['cancelled_in_t3', 'Done · cancelled in T3'],
      ['t3_request_cancelled', 'Closed · the agent was stopped before it got an answer'], ['t3_request_expired', "Closed · the agent's session ended before it got an answer"],
    ]) {
      const html = await page(askCard(where, { status: 'done', resolutionNote: note }));
      expect(plain(html)).toContain(`Status: ${line}`);
      expect(html).toContain('data-approval="command"');
      expect(html).not.toMatch(/data-approve=|Reopen/);
    }
  });
});
