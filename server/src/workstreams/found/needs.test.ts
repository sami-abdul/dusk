import { workstreamNeedSchema } from '@dusk/shared/schemas';
import { describe, expect, it } from 'vitest';
import { ask, facts, NOW, pull, row } from '../../__tests__/made-up-work.js';
import type { InboxCard, Needed, NeedsOperatorItem, WorkstreamNeed } from '../../types.js';
import { gather } from './facts.js';
import { moreOfCard, needOfCard, needsIn, notBefore } from './needs.js';
import { People } from './people.js';
import type { Now } from './standing.js';

const question = (text: string, more: Partial<NeedsOperatorItem> = {}): NeedsOperatorItem => ({ ask: text, defaultAction: '', reversible: true, deadlinePkt: null, ...more });
const needed = (day: string, more: Partial<Needed> = {}): Needed => ({ day, at: null, is: 'by', quote: '', messageId: null, saidBy: 'agent', ...more });
const card = (items: NeedsOperatorItem[], more: Partial<InboxCard> = {}) => ({
  id: 'card-1', kind: 'decision', priority: 'high', status: 'open', title: 'App', summary: 'Which colour?', items, threadId: 'app', metadata: { closingState: 'NEEDS YOU' }, ...more,
}) as InboxCard;
const NOTHING = { now: false, day: null, at: null, is: 'by', card: null, about: null, url: null };

describe('when a card needs the person', () => {
  const need = (items: NeedsOperatorItem[], more: Partial<InboxCard> = {}, zone = 'Asia/Karachi') => workstreamNeedSchema.parse(needOfCard(card(items, more), NOW, zone));
  const tuesday = question('File the grant', { needed: needed('2026-12-29', { at: '2026-12-29T03:00:00.000Z' }) });

  it.each<[string, NeedsOperatorItem[], Partial<InboxCard>, Partial<WorkstreamNeed>]>([
    ['its agent has stopped', [question('Pick a colour')], {}, { what: 'Pick a colour', now: true }],
    ['it has a time', [tuesday], {}, { what: 'File the grant', day: '2026-12-29', at: '2026-12-29T03:00:00.000Z' }],
    ['only the day is known', [question('Sign the lease', { needed: needed('2026-12-29') })], {}, { what: 'Sign the lease', day: '2026-12-29' }],
    ['it cannot begin before a day', [question('Sign the lease', { needed: needed('2026-12-29', { is: 'from' }) })], {}, { what: 'Sign the lease', day: '2026-12-29', is: 'from' }],
    ['the agent wrote "Now"', [question('Pick a colour', { deadlinePkt: 'Now' })], {}, { what: 'Pick a colour', now: true }],
    ['one of three is for today', [tuesday, question('Call the bank', { needed: needed('2026-12-24') }), question('Buy stamps', { needed: needed('2026-12-25') })], {}, { what: 'Call the bank', day: '2026-12-24' }],
    ['one without a day stands beside a later one', [tuesday, question('Pick a colour')], {}, { what: 'Pick a colour', now: true }],
    ['it has no list of questions', [], {}, { what: 'Which colour?', now: true }],
    ['its agent goes on and only names a review', [question('Review #12')], { kind: 'pr_review', metadata: { closingState: 'RUNNING' } }, { what: 'Review #12' }],
    ['its words are only marks', [question('**')], { summary: '', title: '' }, { what: 'Reply requested', now: true }],
  ])('says so when %s', (_when, items, more, says) => {
    expect(need(items, more)).toEqual({ ...NOTHING, card: 'card-1', ...says });
  });

  it('says of its other questions what has a time of its own', () => {
    const more = (items: NeedsOperatorItem[]) => moreOfCard(card(items), NOW, 'Asia/Karachi').map((one) => workstreamNeedSchema.parse(one)).map(({ what, now, day, card: of }) => [what, now ? 'now' : day, of]);
    const lease = question('Sign the lease', { needed: needed('2026-11-24') });
    expect(more([lease, tuesday, question('Pick a colour')])).toEqual([['File the grant', '2026-12-29', 'card-1'], ['Pick a colour', 'now', 'card-1']]);
    expect(more([tuesday, question('Pick a colour')])).toEqual([['File the grant', '2026-12-29', 'card-1']]);
    expect([more([lease]), more([])]).toEqual([[], []]);
  });

  it('names the day of the person and not that of the server', () => {
    const late = [question('Call the bank', { needed: needed('2026-12-24', { at: '2026-12-24T20:30:00.000Z' }) })];
    expect([need(late).day, need(late, {}, 'UTC').day]).toEqual(['2026-12-25', '2026-12-24']);
  });

  it('says it in one line without the marks around the words, and cuts only the words', () => {
    const what = (text: string) => need([question(text)]).what;
    const link = `[#12](https://github.com/northwind/app/pull/12/files/${'a'.repeat(120)})`;
    expect(what(`**Approve ${link}** and run \`pnpm release\`, *not* 2 * 3 * 4\n${link}`)).toBe('Approve #12 and run pnpm release, not 2 * 3 * 4');
    expect(what(`## ${'Is this right? '.repeat(9)}`)).toBe(`${'Is this right? '.repeat(7)}Is this right?…`);
    expect(what('Delete `*.log`, `tmp/*` and **`**/old`**?')).toBe('Delete *.log, tmp/* and **/old?');
  });

  it('needs them for what they put off from the time that they gave', () => {
    const until = Date.parse('2026-12-27T20:00:00.000Z');
    expect(notBefore(need([tuesday]), until, 'Asia/Karachi')).toEqual({ ...NOTHING, what: 'File the grant', card: 'card-1', day: '2026-12-28', at: '2026-12-27T20:00:00.000Z', is: 'from' });
  });
});

describe('what needs the person in one place', () => {
  const own = { by: 'Dana Reyes' };
  function needs(issues: Parameters<typeof row>[3], asked: Parameters<typeof needsIn>[1] = [], more: Partial<Now> = {}) {
    const work = gather(facts({ board: [row('linear:linearProjects', 'App', null, issues)] }));
    const at: Now = { me: { names: ['Dana Reyes'], logins: ['danareyes'] }, people: new People([]), now: NOW, today: '2026-12-24', zone: 'UTC', putOff: new Map(), ...more };
    return needsIn({ tasks: [...work.tasks.values()], pulls: [...work.pulls.values()] }, asked, at).map((one) => workstreamNeedSchema.parse(one));
  }
  const whats = (...all: Parameters<typeof needs>) => needs(...all).map(({ what }) => what);

  it('has in front what is first, then what has no day', () => {
    const asked = [ask('c1', 'Studio:app', 'Sign the lease', { day: '2026-12-29' }), ask('c2', 'Studio:app', 'Pick a colour'), ask('c3', 'Studio:app', 'Have a look some time', {})];
    expect(whats([
      ['NW-1', 'Order the signs', { ...own, due: '2026-12-29' }], ['NW-2', 'Pay the printer', { ...own, due: '2026-12-22' }], ['NW-3', 'Call the bank', { ...own, due: '2026-12-25' }],
      ['NW-4', 'Carries a review', { pulls: [pull('northwind/app', 3, 'Correct the footer', true)] }],
    ], asked)).toEqual(['Pay the printer', 'Pick a colour', 'Call the bank', 'Sign the lease', 'Order the signs', 'Have a look some time', 'Review “Correct the footer”']);
  });

  it('has what waits now before an hour that is still to come, and behind what is overdue', () => {
    const later = { ...ask('c1', 'Studio:app', 'Look at the numbers', { day: '2026-12-24', at: '2026-12-24T23:00:00.000Z' }) };
    const asked = [later, ask('c2', 'Studio:app', 'Pick a colour')];
    expect(whats([['NW-1', 'Pay the printer', { ...own, due: '2026-12-22' }], ['NW-2', 'Call the bank', { ...own, due: '2026-12-24' }]], asked)).toEqual(['Pay the printer', 'Pick a colour', 'Look at the numbers', 'Call the bank']);
    // The other questions of a card stand each at their own time
    expect(whats([], [{ ...later, more: [ask('c1', 'Studio:app', 'Sign the lease', { day: '2026-12-22' }).need] }, asked[1]])).toEqual(['Sign the lease', 'Pick a colour', 'Look at the numbers']);
  });

  it('counts the own open tasks that have a day, the more urgent one first', () => {
    const due = '2026-12-29';
    expect(needs([
      ['NW-1', 'No day', own], ['NW-2', 'Done', { ...own, due, state: 'completed' }], ['NW-3', 'Of somebody else', { by: 'Theo Lindqvist', due }], ['NW-4', 'Of nobody', { due }], ['NW-5', 'Order the signs', { ...own, due }],
    ])).toEqual([{ ...NOTHING, what: 'Order the signs', day: due, about: 'task:NW-5', url: 'https://example.com/NW-5' }]);
    expect(whats([['NW-1', 'Order the signs', { ...own, due }], ['NW-2', 'Sign the lease', { ...own, due, priority: 'urgent' }]])).toEqual(['Sign the lease', 'Order the signs']);
  });

  it('leaves out a task that waits for the review of others', () => {
    const waiting = { ...pull('northwind/app', 4, 'New start page'), reviewers: ['theo'], pills: [{ kind: 'blocked_on_reviewer' as const, label: 'PR open · Code review blocked on theo' }] };
    expect(needs([['NW-1', 'Start page', { ...own, due: '2026-12-22', pulls: [waiting] }]])).toEqual([]);
  });

  it('has a task that they put off at the time that they gave, and at its own day once that is over', () => {
    const at = (until: string) => needs([['NW-1', 'Pay the printer', { ...own, due: '2026-12-22' }]], [], { putOff: new Map([['linear:NW-1', Date.parse(until)]]) })[0];
    expect(at('2026-12-28T04:00:00.000Z')).toMatchObject({ day: '2026-12-28', at: '2026-12-28T04:00:00.000Z', is: 'from' });
    expect(at('2026-12-24T08:00:00.000Z')).toMatchObject({ day: '2026-12-22', at: null, is: 'by' });
  });

  it('gives no address that is none of the web', () => {
    const [need] = needs([['NW-1', 'Pay the printer', { ...own, due: '2026-12-22' }]]);
    expect(need.url).toBe('https://example.com/NW-1');
    const work = gather(facts({ board: [row('linear:linearProjects', 'App', null, [['NW-1', 'Pay the printer', { ...own, due: '2026-12-22' }]])] }));
    const [task] = work.tasks.values();
    const at: Now = { me: { names: ['Dana Reyes'], logins: [] }, people: new People([]), now: NOW, today: '2026-12-24', putOff: new Map() };
    expect(needsIn({ tasks: [{ ...task, issue: { ...task.issue, url: 'javascript:alert(1)' } }], pulls: [] }, [], at)[0].url).toBeNull();
  });
});
