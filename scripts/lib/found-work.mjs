/**
 * Made-up work for the Workstreams page: five groups and fourteen workstreams, in the words and the
 * shape that the finding answers with, and a stand-in for it that keeps what a person changes. Every
 * name is invented.
 */
import { addBuilds } from './found-builds.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const HOST = 'https://example.com';

const PILLS = {
  review_by_you: 'PR open · Review by you', review_required: 'PR open · Review required', changes_requested: 'PR open · Changes requested',
  checks_failing: 'PR open · Checks failing', conflicts: 'PR open · Merge conflict', ready_to_merge: 'PR open · Ready to merge',
  approved: 'PR open · Approved', draft: 'PR draft', open: 'PR open',
};

/** A pull request, with the labels it stands under. `waitsOn` is who has to review it. */
const pull = (repository, number, title, ...marks) => ({
  repository, number, title, url: `${HOST}/${repository}/pull/${number}`, reviewers: marks.filter((mark) => !(mark in PILLS)),
  pills: marks.map((mark) => (mark in PILLS
    ? { kind: mark, label: PILLS[mark] } : { kind: 'blocked_on_reviewer', label: `PR open · Code review blocked on ${mark}` })),
});

const STATES = { Backlog: 'backlog', 'To do': 'unstarted', 'In progress': 'started', 'In review': 'started', Blocked: 'started', Done: 'completed' };

/** What the server does not say yet of a workstream, of one that is open, and of a task. */
const UNTOLD = {
  row: { finished: [], progress: null, stages: { running: 0, held: 0, review: 0, ready: 0, idle: 0, landed: 0 } },
  detail: { modules: [], builds: [], older: null, finishedBefore: [] },
  task: { module: null, parent: null, createdAt: null, startedAt: null, doneAt: null },
};

export function foundWork(nowMs = Date.now()) {
  const ago = (ms) => new Date(nowMs - ms).toISOString();
  /** A day on this computer's calendar. */
  const day = (offset) => {
    const at = new Date(nowMs + offset * DAY);
    return [at.getFullYear(), at.getMonth() + 1, at.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
  };
  const task = (issueKey, title, stateName, assigneeName, moved, { mine = false, due = null, priority = 'normal' } = {}, ...pullRequests) => ({
    id: issueKey.toLowerCase(), issueKey, title, url: `${HOST}/${issueKey}`, stateName, stateGroup: STATES[stateName], stateColor: null, priority,
    assigneeName, labels: [], updatedAt: ago(moved), dueDate: due, pullRequests, mine, ...UNTOLD.task,
  });
  const place = (id, kind, name, part = null, shared = Boolean(part)) => ({ id, kind, name, url: `${HOST}/${name.replaceAll(' ', '-')}`, part, shared });
  const waits = (on, kind, text, ref, since, url) => ({ on, kind, text, ref, since, url: url ?? `${HOST}/${ref}`, about: kind === 'review' ? `pull:${url}` : `task:${ref.toLowerCase()}` });
  /** What the person is needed for next, on the day that is so many from today, or on none. */
  const needed = (what, offset, more = {}) => ({ what, now: false, day: offset === null ? null : day(offset), at: null, is: 'by', card: null, about: null, url: null, ...more });
  /** Something that an agent finished. `report` is what it wrote at the end. */
  const piece = (id, thread, what, look, url, moved, report) => ({
    id, threadId: `thread-${id}`, thread, link: `t3-thread://v2/local/thread-${id}`, machine: 'Studio', what, look, url, at: ago(moved), by: 'plan', report,
  });
  const stream = (id, groupId, name, about, standing, status, next, moved, rest = {}) => {
    const { tasks = [], pullRequests = [], ...more } = rest;
    const under = tasks.flatMap((one) => one.pullRequests.map((its) => ({ ...its, movedAt: one.updatedAt })));
    return {
      id, groupId, name, namedBy: 'plan', about, context: null, backSince: null, pinned: false, standing, apart: standing === 'needs_you' ? 'moving' : standing, nextNeeded: null, thenNeeded: [], status,
      next: next && { text: next[0], url: next[1] ?? null }, waitsOn: [], asks: 0, askCards: [], places: [], movedAt: ago(moved), waits: [],
      counts: { threads: 2, tasks: tasks.length, pullRequests: under.length + pullRequests.length }, ...UNTOLD.row, ...UNTOLD.detail,
      ...more, tasks, pullRequests: [...under, ...pullRequests.map((one) => ({ movedAt: ago(moved), ...one }))],
    };
  };

  const checkout = pull('northwind/shop-web', 214, 'Checkout in one step', 'review_by_you');
  const photos = pull('northwind/shop-web', 206, 'Faster product photos', 'review_by_you');
  const cards = pull('northwind/shop-web', 209, 'Gift cards', 'Theo Marchetti');
  const taxes = pull('lumen/billing', 77, 'Tax numbers on invoices', 'review_by_you');
  const teamPhotos = pull('harbor-studio/website', 61, 'Photos on the team page', 'Elif Aksoy');

  const workstreams = [
    stream('shop', 'northwind', 'Online shop', 'The shop where people order coffee and change their deliveries.', 'needs_you',
      'Two reviews wait for you, and one task is late.', ['Review the checkout in one step', checkout.url], 12 * MINUTE, {
        asks: 1, nextNeeded: needed('Return policy page', -2, { about: 'task:nw-131' }),
        context: 'The new shop, live since October. Everything about the checkout, the order emails and the product photos belongs here.\n\nPriya and Kofi build it, Theo reviews. The app for the baristas is a project of its own.',
        waits: [
          waits('you', 'review', checkout.title, '#214', ago(2 * HOUR), checkout.url),
          waits('you', 'review', photos.title, '#206', ago(DAY), photos.url),
          waits('you', 'late', 'Return policy page', 'NW-131', day(-2)),
          waits('Theo', 'review', cards.title, '#209', ago(3 * DAY), cards.url),
        ],
        places: [place('p1', 'repository', 'northwind/shop-web'), place('p2', 'repository', 'northwind/shop-api'), place('p3', 'linear', 'Shop 2.0')],
        tasks: [
          task('NW-142', 'Checkout in one step', 'In review', 'Priya Raman', 2 * HOUR, { priority: 'high' }, checkout),
          task('NW-127', 'Faster product photos', 'In review', 'Kofi Mensah', DAY, {}, photos),
          task('NW-131', 'Return policy page', 'To do', 'Alex Kim', 4 * DAY, { mine: true, due: day(-2), priority: 'high' }),
          task('NW-138', 'Gift cards', 'In review', 'Priya Raman', 3 * DAY, {}, cards),
          task('NW-145', 'Order again from an old order', 'In progress', 'Kofi Mensah', 12 * MINUTE),
          task('NW-147', 'Show the roast date on the bag', 'To do', null, 2 * DAY),
          task('NW-119', 'Old orders keep their prices', 'Backlog', null, 9 * DAY, { priority: 'low' }),
          task('NW-120', 'Say when a coffee is sold out', 'Backlog', null, 10 * DAY, { priority: 'low' }, pull('northwind/shop-web', 198, 'Say when a coffee is sold out', 'draft')),
        ],
        pullRequests: [
          { ...pull('northwind/shop-api', 88, 'Update the payment library', 'checks_failing'), movedAt: ago(5 * HOUR) },
          { ...pull('northwind/shop-web', 211, 'Shorter order emails', 'ready_to_merge'), movedAt: ago(2 * DAY) },
        ],
      }),
    stream('subscriptions', 'northwind', 'Subscriptions', 'Coffee that comes every month, with a pause whenever people want one.', 'done',
      'The reminder emails are being written.', ['Test the reminders with real dates'], 40 * MINUTE, {
        finished: [piece('pause', 'Pause a delivery', 'A delivery can be paused from the account page', 'Pause one with the test account, then start it again.',
          `${HOST}/northwind/subscriptions/preview`, 40 * MINUTE, [
            'Pausing works, on the phone too.', '**What changed**', '- A button “Pause” under each delivery, with the day on which it goes on',
            '- The next email says that a delivery is paused', '- Nobody pays for a month that they paused', 'The tests pass. The preview has a test account with two deliveries.',
          ].join('\n\n').replaceAll('\n\n- ', '\n- '))],
        places: [place('p4', 'repository', 'northwind/subscriptions'), place('p5', 'linear', 'Subscriptions')],
        tasks: [
          task('NW-150', 'Reminder two days before a delivery', 'In progress', 'Priya Raman', 40 * MINUTE, {},
            pull('northwind/subscriptions', 31, 'Reminder two days before a delivery', 'draft')),
          task('NW-151', 'Change the grind for the next bag', 'To do', 'Kofi Mensah', DAY),
        ],
      }),
    stream('prices', 'northwind', 'Price list', 'One list of prices for the shop, the cafés and the resellers.', 'waiting',
      'Everything waits for Dana\'s blocked task “January prices”.', null, 3 * DAY, {
        waitsOn: ['Dana'], waits: [waits('Dana', 'answer', 'January prices', 'NW-133', ago(3 * DAY))],
        places: [place('p6', 'repository', 'northwind/price-list'), place('p20', 'linear', 'Operations', { by: 'start', text: 'Prices' })],
        tasks: [task('NW-133', 'January prices', 'Blocked', 'Dana Reyes', 3 * DAY)],
      }),
    stream('stores', 'northwind', 'Store finder', 'A map of the cafés that sell the coffee.', 'quiet', 'Nothing is open.', null, 21 * DAY, {
      places: [place('p7', 'repository', 'northwind/store-finder')],
    }),

    stream('relaunch', 'harbor', 'Website relaunch', 'A new website for the architects, in English and German.', 'needs_you',
      'The launch waits for your yes to 12 January.', ['Answer the question about the launch date'], HOUR, {
        asks: 1, apart: 'done', nextNeeded: needed('Is 12 January right for the launch?', null, { now: true }),
        waits: [waits('Elif', 'review', teamPhotos.title, '#61', ago(3 * DAY), teamPhotos.url), waits('Elif', 'answer', 'Photos of the harbour house', 'WEB-27', ago(6 * DAY))],
        finished: [piece('team', 'The team page in German', 'The team page is there in German', 'Read the four short texts, above all the names of the jobs.',
          `${HOST}/harbor-studio/website/pull/58`, HOUR, 'All four texts are in German now, in the tone of the English ones.')],
        places: [place('p8', 'repository', 'harbor-studio/website'), place('p9', 'plane', 'Website')],
        tasks: [
          task('WEB-31', 'German texts for the team page', 'In progress', 'Noor Haddad', HOUR, { priority: 'high' },
            pull('harbor-studio/website', 58, 'German texts for the team page', 'approved')),
          task('WEB-33', 'Photos on the team page', 'In review', 'Noor Haddad', 3 * DAY, {}, teamPhotos),
          task('WEB-35', 'Search in both languages', 'In progress', 'Noor Haddad', 12 * MINUTE, {}, pull('harbor-studio/website', 62, 'Search in both languages', 'open')),
          task('WEB-24', 'Old addresses lead to the new pages', 'In progress', 'Noor Haddad', 27 * HOUR, {},
            pull('harbor-studio/website', 55, 'Old addresses lead to the new pages', 'checks_failing')),
          task('WEB-27', 'Photos of the harbour house', 'Blocked', 'Elif Aksoy', 6 * DAY),
          task('WEB-18', 'Print view for the project pages', 'To do', null, 12 * DAY, { priority: 'low' }, pull('harbor-studio/website', 49, 'Print view for the project pages', 'draft')),
        ],
      }),
    stream('archive', 'harbor', 'Project archive', 'All buildings since 1998 in one place, with plans and photos.', 'moving',
      '180 of 240 projects are moved over.', ['Check the photos from 2019'], 5 * HOUR, {
        nextNeeded: needed('Choose the photos for the first page', 4),
        waits: [waits('Noor', 'review', 'Read old plan files', '#12', ago(5 * HOUR), `${HOST}/harbor-studio/archive/pull/12`)],
        places: [place('p10', 'repository', 'harbor-studio/archive')],
        pullRequests: [pull('harbor-studio/archive', 12, 'Read old plan files', 'Noor Haddad')],
      }),
    stream('newsletter', 'harbor', 'Newsletter', 'A letter four times a year to clients and friends of the studio.', 'quiet',
      'The December letter went out on the 10th.', ['Collect ideas for March'], 14 * DAY, { places: [place('p11', 'plane', 'Newsletter')] }),

    stream('mobile', 'lumen', 'Mobile app', 'Lumen on the phone, for iPhone and Android.', 'moving',
      'Version 1.4 is with nine testers. Two faults are left.', ['Fix the sign-in on older phones'], 25 * MINUTE, {
        pinned: true, places: [place('p12', 'repository', 'lumen/mobile'), place('p13', 'linear', 'Mobile 1.4')],
        tasks: [
          task('LUM-88', 'Sign-in fails on older phones', 'In progress', 'Jonas Weber', 25 * MINUTE, { priority: 'urgent' },
            pull('lumen/mobile', 143, 'Sign-in on older phones', 'open')),
          task('LUM-91', 'Photos turn sideways', 'To do', 'Jonas Weber', DAY, { priority: 'high' }),
        ],
      }),
    stream('billing', 'lumen', 'Billing', 'Plans, payments and invoices.', 'moving',
      'Tests fail on the invoice export.', ['Repair the export'], 3 * HOUR, {
        nextNeeded: needed(`Review “${taxes.title}”`, null, { about: `pull:${taxes.url}`, url: taxes.url }),
        waits: [waits('you', 'review', taxes.title, '#77', ago(3 * HOUR), taxes.url)], places: [place('p14', 'repository', 'lumen/billing')],
        tasks: [
          task('LUM-73', 'Tax numbers on invoices', 'In review', 'Mira Olsen', 3 * HOUR, { priority: 'high' }, taxes),
          task('LUM-70', 'Export invoices for the accountant', 'In progress', 'Jonas Weber', 6 * HOUR, {},
            pull('lumen/billing', 74, 'Invoice export', 'checks_failing')),
        ],
      }),
    stream('welcome', 'lumen', 'First steps', 'What a new person sees in the first five minutes.', 'waiting',
      'Everything waits for Mira\'s blocked task “Pictures for the welcome screens”.', null, 2 * DAY, {
        context: 'Welcome, sign-up and the first project. Mira draws, Jonas builds.',
        waitsOn: ['Mira'], waits: [waits('Mira', 'answer', 'Pictures for the welcome screens', 'LUM-64', ago(6 * DAY))],
        places: [place('p15', 'repository', 'lumen/web-app'), place('p22', 'linear', 'First steps')],
        tasks: [
          task('LUM-64', 'Pictures for the welcome screens', 'Blocked', 'Mira Olsen', 2 * DAY),
          ...['Welcome screens in German', 'Skip the tour', 'Explain the first project', 'Fewer fields to sign up', 'Sign in with a passkey', 'Show an example project',
            'Say what happens to the data', 'A shorter first email', 'Ask what the team is called', 'Invite a colleague', 'Tips on the empty pages'].map((title, at) =>
            task(`LUM-${40 + at}`, title, at < 6 ? 'To do' : 'Backlog', null, (4 + at) * DAY)),
        ],
      }),
    stream('help', 'lumen', 'Help pages', 'Answers to the questions people ask most.', 'quiet', null, null, 26 * DAY, {
      places: [place('p16', 'repository', 'lumen/help')],
    }),

    stream('phone-orders', 'fern', 'Orders by phone', 'An assistant that takes plant orders when nobody can pick up the phone.', 'moving',
      'The first ten calls went well. Street names are still misheard.', ['Try the new address check'], 2 * HOUR, {
        places: [place('p17', 'repository', 'fern-field/phone-orders'), place('p18', 'plane', 'Phone orders')],
        tasks: [
          task('FF-22', 'Say the address back before the order ends', 'In progress', 'Kofi Mensah', 2 * HOUR, { priority: 'high' }),
          task('FF-24', 'Hours for the holidays', 'To do', null, 3 * DAY),
        ],
      }),
    stream('stock', 'fern', 'Stock count', 'Counts the plants in both greenhouses every night.', 'quiet', 'Runs every night. Nothing is open.', null, 6 * DAY, {
      places: [place('p19', 'repository', 'fern-field/stock')],
    }),

    stream('talk', 'personal', 'Talk in Lisbon', 'Forty minutes about small teams, on 16 January.', 'needs_you',
      'The slides are due today, and five are missing.', ['Write the last five slides'], DAY, {
        nextNeeded: needed('Last five slides', 0, { about: 'task:me-12' }),
        waits: [waits('you', 'due', 'Last five slides', 'ME-12', day(0))], places: [place('p21', 'plane', 'Talks')],
        tasks: [
          task('ME-12', 'Last five slides', 'In progress', 'Alex Kim', DAY, { mine: true, due: day(0), priority: 'high' }),
          task('ME-13', 'Book the train to the airport', 'To do', 'Alex Kim', 4 * DAY, { mine: true, due: day(9), priority: 'low' }),
        ],
      }),
  ];

  addBuilds(workstreams, nowMs);

  const loose = {
    northwind: {
      waits: [], tasks: [task('NW-140', 'Renew the certificate for the warehouse', 'To do', 'Kofi Mensah', 5 * DAY)],
      pullRequests: [{ ...pull('northwind/tools', 41, 'Newer version of the build tools', 'approved'), movedAt: null }],
    },
  };
  const group = (id, name, more = {}) => ({ id, name, hidden: false, context: null, askCards: [], nextNeeded: null, thenNeeded: [], ...more });
  const gone = (id, name, groupId, why, days, of = null) => ({ id, name, groupId, why, of, at: ago(days * DAY) });
  return {
    groups: [
      group('northwind', 'Northwind', { context: 'The coffee roasters. Dana decides about prices, Theo about the code. Invoices go to the office in Porto.' }),
      group('harbor', 'Harbor Studio'), group('lumen', 'Lumen'), group('fern', 'Fern & Field'), group('personal', 'Personal'),
      group('old', 'Old projects', { hidden: true }),
    ],
    workstreams, loose,
    dismissed: [
      gone('invoices', 'Invoices', 'lumen', 'duplicate', 1, 'billing'),
      gone('gift-app', 'Gift finder', 'northwind', 'out_of_date', 9),
      gone('fixes', 'Small fixes', 'fern', 'wrong', 12),
    ],
    finding: { state: 'done', by: 'plan', plan: 'Studio Max', reason: null, note: null, foundAt: ago(25 * MINUTE), unread: false, missing: [] },
    tools: { configured: ['github', 'linear', 'plane'], syncedAt: ago(3 * MINUTE), unavailable: [] },
    unsorted: 0,
  };
}

class Refused extends Error {
  constructor(message, statusCode = 404) {
    super(message);
    this.statusCode = statusCode;
  }
}

const RANK = ['needs_you', 'done', 'moving', 'waiting', 'quiet'];
/** A workstream that holds nothing yet. */
const bare = () => ({
  namedBy: 'plan', about: null, context: null, backSince: null, pinned: false, standing: 'quiet', apart: 'quiet', nextNeeded: null, thenNeeded: [], status: 'Nothing is open.', next: null, waitsOn: [],
  asks: 0, askCards: [], counts: { threads: 0, tasks: 0, pullRequests: 0 }, places: [], waits: [], tasks: [], pullRequests: [], ...UNTOLD.row, ...UNTOLD.detail,
});
const shortNote = ({ waits, tasks, pullRequests, modules, builds, older, finishedBefore, finished, ...row }) => ({ ...row, finished: finished.map(unread) });
/** The same without what the agent wrote, which only an open workstream has. */
const unread = ({ report, ...piece }) => piece;

/**
 * Answers in place of the server's own finding, from the made-up work above, and changes it as the person
 * says. `Finding` is the class that the server makes, before it is made.
 */
export function standInForFinding(Finding, work = foundWork()) {
  let now = structuredClone(work);
  const before = new Map();
  let token = 0;
  let made = 0;
  /** The names from before the person changed any. */
  const found = new Map(work.workstreams.map(({ id, name }) => [id, name]));
  const one = (id) => now.workstreams.find((row) => row.id === id) ?? refuse('This workstream is no longer in the list. Reload to see where it went.');
  const refuse = (words, code) => {
    throw new Refused(words, code);
  };
  const groupMade = (name) => {
    const there = now.groups.find((group) => group.name === name);
    if (there?.hidden) refuse('A hidden group has this name. Show it again first.', 409);
    if (there) return there.id;
    const id = `group-${++made}`;
    now.groups.push({ id, name, hidden: false, context: null, askCards: [], nextNeeded: null, thenNeeded: [] });
    return id;
  };
  /** What the person says about one, unless another window changed it since they began to write. */
  const contextOf = (own, { context, contextWas }) => {
    if (context === undefined) return {};
    if (contextWas !== undefined && (contextWas || null) !== own.context && (context || null) !== own.context) {
      refuse('Another window changed this text while you wrote. Yours was not saved.', 409);
    }
    return { context: context || null };
  };
  /** What the person said about one counts when the work is sorted, so that begins again a moment later. */
  const sortedAgain = (finding, { context }) => {
    if (context !== undefined) setTimeout(() => finding.find(), 300);
  };
  const looseOf = (id) => now.loose[id] ?? { waits: [], tasks: [], pullRequests: [] };
  const groups = () => now.groups.map((group) => {
    const { tasks, pullRequests } = looseOf(group.id);
    return { ...group, loose: { tasks: tasks.length, pullRequests: pullRequests.length } };
  });
  const answer = () => {
    const { dismissed, finding, tools, unsorted } = now;
    return structuredClone({ groups: groups(), workstreams: now.workstreams.map(shortNote), dismissed, finding, tools, unsorted });
  };
  /** Dismissed ones as they were, so that they can come back. */
  const away = new Map();
  /** Everything of one goes into the other. */
  const join = (from, to) => {
    for (const key of ['places', 'tasks', 'pullRequests', 'waits', 'askCards', 'finished']) to[key].push(...from[key]);
    to.asks += from.asks;
    to.pinned ||= from.pinned;
    for (const key of ['threads', 'tasks', 'pullRequests']) to.counts[key] += from.counts[key];
    if (RANK.indexOf(from.apart) < RANK.indexOf(to.apart)) to.apart = from.apart;
    // One that waits already stands before a day, and a day before none
    const first = ({ nextNeeded: need }) => (!need ? '3' : need.now ? '0' : need.day ?? '3');
    if (first(from) < first(to)) to.nextNeeded = from.nextNeeded;
    if (RANK.indexOf(from.standing) < RANK.indexOf(to.standing)) for (const key of ['standing', 'status', 'next']) to[key] = from[key];
    to.waitsOn = to.standing === 'waiting' ? [...new Set([...to.waitsOn, ...from.waitsOn])] : [];
  };
  const dismiss = (id, { why, of = null }) => {
    const row = one(id);
    away.set(id, { row: structuredClone(row), into: of && structuredClone(one(of)) });
    if (of) join(row, one(of));
    now.workstreams = now.workstreams.filter((other) => other !== row);
    now.dismissed.unshift({ id, name: row.name, groupId: row.groupId, why, of, at: new Date().toISOString() });
  };
  /** One change, told to every open window, with the way back. */
  const change = (finding, work) => {
    const kept = structuredClone(now);
    const madeId = work();
    before.clear();
    before.set(`undo-${++token}`, kept);
    finding.announce();
    return { ...answer(), ...(madeId && { made: madeId }), undo: `undo-${token}` };
  };
  Object.assign(Finding.prototype, {
    answer,
    detail: (id) => structuredClone(one(id)),
    /** For a window that opens the list. The dot in the sidebar counts from then on. */
    look() {
      if (this.done !== now.workstreams.filter(({ standing }) => standing === 'done').length) setTimeout(() => this.announce());
      return answer();
    },
    groupDetail: (id) => structuredClone({ ...(groups().find((group) => group.id === id) ?? refuse('This group is no longer in the list.')), ...looseOf(id) }),
    find() {
      now.finding = { ...now.finding, state: 'asking' };
      this.announce();
      setTimeout(() => {
        now.finding = { ...now.finding, state: 'done', foundAt: new Date().toISOString() };
        now.unsorted = 0;
        this.announce();
      }, 1500);
      return answer();
    },
    change(id, { name, groupId, newGroup, pinned, ...words }) {
      const described = contextOf(one(id), words);
      sortedAgain(this, described);
      return change(this, () => {
        const row = one(id);
        const to = newGroup ? groupMade(newGroup) : groupId;
        if (name === null) Object.assign(row, { name: found.get(id) ?? row.name, namedBy: 'plan' });
        Object.assign(row, described, name && { name, namedBy: 'person' }, to && { groupId: to }, pinned !== undefined && { pinned });
        return newGroup && to;
      });
    },
    merge(id, into) {
      one(id);
      one(into);
      return change(this, () => dismiss(id, { why: 'duplicate', of: into }));
    },
    dismiss(id, how) {
      // Another window was faster
      if (now.dismissed.some((entry) => entry.id === id)) return answer();
      one(id);
      if (how.of) one(how.of);
      return change(this, () => dismiss(id, how));
    },
    looksGood(id) {
      const row = now.workstreams.find(({ finished }) => finished.some((entry) => entry.id === id));
      // It is over already
      if (!row) return answer();
      return change(this, () => {
        const own = one(row.id);
        own.finishedBefore.unshift(unread(own.finished.find((entry) => entry.id === id)));
        own.finished = own.finished.filter((entry) => entry.id !== id);
        if (own.apart === 'done' && own.finished.length === 0) {
          own.apart = own.tasks.some(({ stateGroup }) => stateGroup === 'started') ? 'moving' : 'quiet';
          if (own.standing === 'done') own.standing = own.apart;
        }
      });
    },
    restore(id) {
      if (!now.dismissed.some((entry) => entry.id === id)) return void one(id) ?? answer();
      return change(this, () => {
        const { name, groupId, of } = now.dismissed.find((entry) => entry.id === id);
        now.dismissed = now.dismissed.filter((entry) => entry.id !== id);
        const { row, into } = away.get(id) ?? { row: { ...bare(), id, name, groupId, movedAt: new Date().toISOString() } };
        if (into && now.workstreams.some((other) => other.id === of)) Object.assign(one(of), into);
        now.workstreams.push({ ...row, pinned: false });
      });
    },
    move(placeId, to) {
      const from = now.workstreams.find((row) => row.places.some((place) => place.id === placeId))
        ?? refuse('This repository or project is no longer in the list. Reload to see where it went.');
      if (to.workstreamId) one(to.workstreamId);
      return change(this, () => {
        const row = one(from.id);
        const place = row.places.find((entry) => entry.id === placeId);
        row.places = row.places.filter((entry) => entry !== place);
        if (to.workstreamId) return void one(to.workstreamId).places.push(place);
        const id = `made-${++made}`;
        now.workstreams.push({
          ...bare(), id, groupId: to.newGroup ? groupMade(to.newGroup) : to.groupId, name: to.newName, namedBy: 'person', places: [place], movedAt: new Date().toISOString(),
        });
        return id;
      });
    },
    moveBuild(id, to) {
      return change(this, () => {
        const row = now.workstreams.find((one) => one.builds?.some((build) => build.id === id));
        const build = row.builds.find((one) => one.id === id);
        const task = row.tasks.find((one) => one.id === to.task);
        Object.assign(build, to.asFound ? work.workstreams.find((one) => one.id === row.id).builds.find((one) => one.id === id)
          : { module: task?.module ?? to.module ?? null, taskId: task?.id ?? null, task: task?.issueKey ?? null, taskBy: 'person' });
      });
    },
    undo(key) {
      const kept = before.get(key) ?? refuse('This can no longer be taken back.');
      now = kept;
      before.clear();
      this.announce();
      return answer();
    },
    makeGroup(name) {
      return change(this, () => groupMade(name));
    },
    changeGroup(id, { name, hidden, ...words }) {
      const own = now.groups.find((group) => group.id === id) ?? refuse('This group is no longer in the list. Reload to see the groups there are.');
      const described = contextOf(own, words);
      sortedAgain(this, described);
      return change(this, () => {
        Object.assign(now.groups.find((group) => group.id === id), described, name && { name }, hidden !== undefined && { hidden });
      });
    },
  });
  return {
    /** What the page would hear of, such as a plan that is asked: changes the list and tells the open windows. */
    set: (finding, next) => {
      now = { ...now, ...next };
      finding?.announce();
    },
    get now() {
      return now;
    },
  };
}
