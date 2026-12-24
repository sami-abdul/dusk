/**
 * What is being built in the made-up work of `found-work.mjs`: pull requests with the threads that work on
 * them, threads at work without one, the modules they are in, how far each is, and what was written about it.
 * "Website relaunch" has a build in every stage, "Online shop" has modules, "Billing" has no tracker, and the
 * tracker of "First steps" gave only a part of its tasks. Every name is invented.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const HOST = 'https://example.com';
const STAGES = ['running', 'held', 'review', 'ready', 'idle', 'landed'];

export function addBuilds(workstreams, nowMs) {
  const ago = (ms) => (ms === null ? null : new Date(nowMs - ms).toISOString());
  const work = (id) => workstreams.find((row) => row.id === id);
  const idOf = (where) => {
    const [repository, number] = where.split('#');
    return number ? `pull:${HOST}/${repository}/pull/${number}`.toLowerCase() : `thread:${where}`;
  };
  const agent = (id, title, { model = 'Opus 5.6', machine = 'Studio Mac', running = false, ran = 2 * HOUR } = {}) => ({
    ref: `made-up:${id}`, title, link: `t3-thread://v2/made-up/${id}`, machine, model, running, ranAt: ago(ran),
  });
  const hold = (kind, on, since, card = null) => ({ kind, on, since: ago(since), url: null, card });
  const said = (by, what, at) => ({ by, agent: false, said: what, at: ago(at), url: null, rounds: null });
  const rounds = (count, found, fixed, at) => ({ by: 'Review agent', agent: true, said: 'rounds', at: ago(at), url: null, rounds: { count, found, fixed } });
  /** `where` is `northwind/shop-web#214`, or the ID of a thread that has no pull request yet. */
  const build = (where, title, stage, moved, more = {}) => {
    const [repository, number] = where.split('#');
    const { draft = false, author = null, ...rest } = more;
    return {
      id: idOf(where), title, stage, holds: [], checks: number ? 'passing' : null, reviews: [], reviewers: [], agents: [], task: null, taskId: null, module: null,
      pull: number ? { repository, number: Number(number), url: `${HOST}/${repository}/pull/${number}`, draft, author } : null,
      startedAt: ago(moved + 2 * DAY), movedAt: ago(moved), landedAt: stage === 'landed' ? ago(moved) : null, ...rest, taskId: rest.task?.toLowerCase() ?? null, taskBy: rest.task ? 'name' : null,
    };
  };
  const landed = (repository, list) => list.map(([number, title, days, more]) => build(`${repository}#${number}`, title, 'landed', days * DAY, more));
  const counts = (builds) => Object.fromEntries(STAGES.map((stage) => [stage, builds.filter((one) => one.stage === stage).length]));
  const progress = ([all, done, review, moving]) => ({ all, done, review, moving });
  const say = (id, { far = null, modules = [], builds = [], older = null, inModule = {}, about = {} }) => {
    const row = work(id);
    const open = builds.filter(({ pull, stage }) => pull && stage !== 'landed').length;
    Object.assign(row, {
      progress: far && progress(far), builds, older, stages: counts(builds), counts: { ...row.counts, pullRequests: Math.max(open, row.counts.pullRequests) },
      modules: modules.map(([key, name, share]) => ({
        id: key, kind: 'milestone', name, ref: null, url: `${HOST}/milestone/${key}`, progress: share && progress(share),
        stages: counts(builds.filter(({ module }) => module === key)),
      })),
    });
    for (const task of row.tasks) task.module = inModule[task.issueKey] ?? null;
    for (const wait of row.waits) wait.about = wait.ref?.startsWith('#') ? idOf(about[wait.ref]) : wait.ref && `task:${wait.ref.toLowerCase()}`;
  };

  say('shop', {
    far: [22, 14, 3, 1],
    modules: [['checkout', 'Checkout', [9, 6, 2, 1]], ['pages', 'Product pages', [8, 5, 1, 0]], ['emails', 'Order emails', [3, 3, 0, 0]]],
    inModule: { 'NW-142': 'checkout', 'NW-138': 'checkout', 'NW-145': 'checkout', 'NW-127': 'pages', 'NW-147': 'pages', 'NW-120': 'pages' },
    about: { '#214': 'northwind/shop-web#214', '#206': 'northwind/shop-web#206', '#209': 'northwind/shop-web#209' },
    older: { landed: 31, before: ago(30 * DAY) },
    builds: [
      build('northwind/shop-web#214', 'Checkout in one step', 'review', 2 * HOUR, {
        holds: [hold('review', 'you', 2 * HOUR)], reviewers: ['you'], reviews: [rounds(3, 12, 11, 3 * HOUR)], task: 'NW-142', module: 'checkout',
        agents: [agent('checkout', 'Checkout: one step', { ran: 2 * HOUR })],
      }),
      build('northwind/shop-web#206', 'Faster product photos', 'review', 26 * HOUR, {
        holds: [hold('review', 'you', 26 * HOUR)], reviewers: ['you'], reviews: [rounds(2, 4, 4, 27 * HOUR)], task: 'NW-127', module: 'pages',
        agents: [agent('photos', 'Product photos', { model: 'Sonnet 5.5', ran: 26 * HOUR })],
      }),
      build('northwind/shop-web#209', 'Gift cards', 'review', 3 * DAY, {
        holds: [hold('review', 'Theo', 3 * DAY)], reviewers: ['Theo'], reviews: [rounds(3, 9, 9, 3 * DAY + HOUR), said('Dana', 'approved', 3 * DAY + 5 * HOUR)],
        task: 'NW-138', module: 'checkout', agents: [agent('gift-cards', 'Checkout: gift cards', { ran: 3 * DAY })],
      }),
      build('northwind/shop-api#88', 'Update the payment library', 'held', 28 * HOUR, {
        holds: [hold('checks', null, 28 * HOUR)], checks: 'failing', agents: [agent('payment', 'Payment library', { model: 'Sonnet 5.5', machine: 'Linux box', ran: 28 * HOUR })],
      }),
      build('order-again', 'Order again from an old order', 'running', 12 * MINUTE, {
        task: 'NW-145', module: 'checkout', agents: [agent('order-again', 'Checkout: order again', { running: true, ran: 12 * MINUTE })],
      }),
      build('northwind/shop-web#211', 'Shorter order emails', 'ready', 20 * HOUR, {
        reviews: [said('Theo', 'approved', 20 * HOUR)], agents: [agent('emails', 'Order emails', { ran: 22 * HOUR })],
      }),
      build('northwind/shop-web#198', 'Say when a coffee is sold out', 'idle', 10 * DAY, {
        draft: true, task: 'NW-120', module: 'pages', agents: [agent('sold-out', 'Sold out', { ran: 10 * DAY })],
      }),
      ...landed('northwind/shop-web', [
        [212, 'Save the address for the next order', 3, { module: 'checkout', reviews: [said('Dana', 'approved', 3 * DAY + HOUR)] }], [208, 'Pay with a saved card', 5, { module: 'checkout', reviews: [said('Theo', 'approved', 5 * DAY + HOUR), rounds(2, 3, 3, 5 * DAY + 2 * HOUR)] }],
        [205, 'New look for the order emails', 8, { module: 'emails', reviews: [said('Dana', 'approved', 8 * DAY + HOUR)] }], [203, 'Bigger photos on phones', 9, { module: 'pages', reviews: [rounds(1, 0, 0, 9 * DAY + HOUR)] }],
        [199, 'The invoice comes with the order', 13, { module: 'emails' }], [195, 'Search finds the origin too', 18, { module: 'pages' }],
      ]),
    ],
  });
  say('relaunch', {
    far: [27, 21, 2, 3],
    about: { '#61': 'harbor-studio/website#61' },
    older: { landed: 14, before: ago(30 * DAY) },
    builds: [
      build('launch', 'Launch on 12 January', 'held', 50 * MINUTE, {
        holds: [hold('ask', 'you', 50 * MINUTE, 'made-up-card')], agents: [agent('launch', 'Relaunch: the last steps', { ran: 50 * MINUTE })],
      }),
      build('harbor-studio/website#55', 'Old addresses lead to the new pages', 'held', 27 * HOUR, {
        holds: [hold('checks', null, 27 * HOUR)], checks: 'failing', task: 'WEB-24', agents: [agent('redirects', 'Relaunch: old addresses', { model: 'Sonnet 5.5', ran: 27 * HOUR })],
      }),
      build('harbor-studio/website#61', 'Photos on the team page', 'review', 3 * DAY, {
        holds: [hold('review', 'Elif', 3 * DAY)], reviewers: ['Elif'], reviews: [rounds(2, 5, 5, 3 * DAY + HOUR)], task: 'WEB-33',
        agents: [agent('team-photos', 'Relaunch: team page', { ran: 3 * DAY })],
      }),
      build('harbor-studio/website#62', 'Search in both languages', 'running', 12 * MINUTE, {
        checks: 'running', task: 'WEB-35', agents: [agent('search', 'Relaunch: search', { running: true, ran: 12 * MINUTE })],
      }),
      build('speed', 'Make the pages faster', 'running', 40 * MINUTE, {
        agents: [agent('speed', 'Relaunch: speed', { model: 'Sonnet 5.5', machine: 'Linux box', running: true, ran: 40 * MINUTE })],
      }),
      build('harbor-studio/website#58', 'German texts for the team page', 'ready', 25 * HOUR, {
        reviews: [said('Noor', 'approved', 25 * HOUR)], task: 'WEB-31', agents: [agent('german', 'Relaunch: German texts', { ran: 27 * HOUR })],
      }),
      build('harbor-studio/website#49', 'Print view for the project pages', 'idle', 12 * DAY, {
        draft: true, task: 'WEB-18', agents: [agent('print', 'Relaunch: print view', { ran: 12 * DAY })],
      }),
      ...landed('harbor-studio/website', [
        [60, 'New front page', 1, { reviews: [said('Noor', 'approved', 30 * HOUR)] }], [59, 'Team page in two columns', 4, { reviews: [rounds(2, 3, 3, 4 * DAY)] }], [57, 'Smaller photos on phones', 6, { reviews: [said('Elif', 'approved', 6 * DAY + HOUR)] }], [56, 'Contact form without cookies', 8, { reviews: [rounds(3, 8, 8, 8 * DAY + HOUR)] }], [54, 'Plans on the project pages', 11],
        [53, 'English texts for the services', 13], [52, 'New typeface', 17], [51, 'Menu for phones', 21], [50, 'Map of all projects', 24],
      ]),
    ],
  });
  say('billing', {
    about: { '#77': 'lumen/billing#77' },
    builds: [
      build('lumen/billing#77', 'Tax numbers on invoices', 'review', 3 * HOUR, {
        holds: [hold('review', 'you', 3 * HOUR)], reviewers: ['you'], reviews: [rounds(2, 6, 6, 4 * HOUR)], agents: [agent('tax', 'Billing: tax numbers')],
      }),
      build('lumen/billing#74', 'Invoice export', 'held', 6 * HOUR, { holds: [hold('checks', null, 6 * HOUR)], checks: 'failing', agents: [agent('export', 'Billing: export', { ran: 6 * HOUR })] }),
      ...landed('lumen/billing', [[76, 'Invoices in two languages', 2], [73, 'Yearly plans', 7], [71, 'A receipt for each payment', 11], [70, 'Change the plan any day', 16], [66, 'Fewer emails about cards', 22]]),
    ],
  });
  say('archive', {
    about: { '#12': 'harbor-studio/archive#12' },
    builds: [
      build('harbor-studio/archive#12', 'Read old plan files', 'review', 5 * HOUR, { holds: [hold('review', 'Noor', 5 * HOUR)], reviewers: ['Noor'], agents: [agent('plans', 'Archive: plan files', { ran: 5 * HOUR })] }),
      ...landed('harbor-studio/archive', [[11, 'Move the projects from 2018', 4], [10, 'Move the projects from 2017', 9], [8, 'One page for each building', 19], [7, 'Bigger plans on screen', 25]]),
    ],
  });
  say('mobile', {
    far: [20, 18, 0, 1],
    builds: [
      build('lumen/mobile#143', 'Sign-in on older phones', 'running', 25 * MINUTE, { task: 'LUM-88', checks: 'running', agents: [agent('sign-in', 'Mobile: sign-in', { running: true, ran: 25 * MINUTE })] }),
      ...landed('lumen/mobile', [[141, 'Shorter sign-up', 2], [139, 'Dark icons', 5], [136, 'Keep the draft of a message', 9]]),
    ],
  });
  say('subscriptions', {
    far: [8, 6, 0, 1],
    builds: [
      build('northwind/subscriptions#31', 'Reminder two days before a delivery', 'running', 40 * MINUTE, {
        draft: true, checks: 'running', task: 'NW-150', agents: [agent('reminders', 'Subscriptions: reminders', { running: true, ran: 40 * MINUTE })],
      }),
      ...landed('northwind/subscriptions', [[30, 'Pause a delivery', 2], [28, 'Change the address of one delivery', 8]]),
    ],
  });
  say('prices', { far: [5, 4, 0, 1] });
  say('newsletter', { far: [12, 12, 0, 0] });
  say('talk', { far: [7, 5, 0, 1] });
  say('phone-orders', {
    far: [11, 9, 0, 1],
    builds: [build('address-check', 'Say the address back before the order ends', 'running', 2 * HOUR, { task: 'FF-22', agents: [agent('address-check', 'Phone orders: address', { running: true, ran: 2 * HOUR })] })],
  });
}

/** `GET /api/workstreams/:id/messages`, for the two that wait on somebody. */
export function messagesOf(id, nowMs = Date.now()) {
  const at = (days, hour, minute) => {
    const day = new Date(nowMs - days * DAY);
    day.setHours(hour, minute, 0, 0);
    return day.toISOString();
  };
  const message = (key, about, channel, person, direction, text, when, why) => ({
    id: key, about, channel, direction, person, text, at: when, conversation: `made-up-${key}`, url: null, link: 'certain', why,
  });
  const cards = `pull:${HOST}/northwind/shop-web/pull/209`;
  const checkout = `pull:${HOST}/northwind/shop-web/pull/214`;
  const photos = `pull:${HOST}/harbor-studio/website/pull/61`;
  return {
    messages: {
      shop: [
        message('m6', checkout, 'WhatsApp', 'Priya', 'in', 'The checkout is ready for your eyes. Only the question about guests is left.', at(0, 9, 48), 'Names pull request 214'),
        message('m5', cards, 'Slack', 'Theo', 'in', 'I am at the roastery today. I look at it on Friday.', at(1, 9, 2), 'Answers your message'),
        message('m2', cards, 'Slack', 'Theo', 'out', 'Could you look at the gift cards before the weekend? The link is below.', at(2, 16, 10), 'Written by Checkout: gift cards'),
        message('m1', cards, 'Slack', 'Theo', 'out', 'Yes, up to 200 letters.', at(3, 11, 2), 'Answers a message about pull request 209'),
        message('m0', cards, 'Slack', 'Theo', 'in', 'Nice. Can people write a few words on them?', at(3, 10, 40), 'Answers your message'),
        message('m', cards, 'Slack', 'Theo', 'out', 'The gift cards come in three sizes now.', at(3, 10, 5), 'Names pull request 209'),
      ],
      relaunch: [
        message('m4', photos, 'Email', 'Elif', 'in', 'Two of the photos are from last year. I send you the new ones.', at(1, 11, 25), 'Names pull request 61'),
        message('m3', photos, 'Email', 'Elif', 'out', 'The team page is ready for you to look at.', at(3, 15, 40), 'Written by Relaunch: team page'),
      ],
    }[id] ?? [],
  };
}
