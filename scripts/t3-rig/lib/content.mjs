// The made-up threads a rig starts with: one of each state Dusk has to show. Every one is made by
// T3 itself, from commands T3's page sends and turns the rig's agent plays. All names are invented.
const block = (state, needs, fallback) => `\n\n${state}\nNeeds operator: ${needs}\nDefault: ${fallback}`;
export const closing = (state, needs = 'none', fallback = 'none') => block(state, needs, fallback).trimStart();

export const PROJECTS = { laptop: ['Website', 'Mobile app', 'Invoices'], studio: ['Data pipeline', 'Docs'], office: ['Backups'], attic: ['Photos'] };

/**
 * What a rig starts with. `key` names a thread for the guide and the tests. `shows` is what Dusk has to
 * show of it: a `card`, the `thread` without one, or `nothing`. A person starts it, unless `by` names
 * T3's `command` or another `agent`.
 */
export const CONTENT = [
  {
    key: 'one-ask', shows: 'card', machine: 'laptop', project: 'Website', title: 'Pick the headline for the home page',
    text: 'Write two headlines for the home page and tell me which one you prefer.',
    steps: [
      { command: 'git log --oneline -3', output: 'a1b2c3d Start Website' },
      { say: `I wrote two headlines.\n\n1. **Everything your shop needs, in one place**\n2. **Run your shop from your phone**\n\nI prefer the second one. It says what a person can do.${block('NEEDS YOU', 'Pick headline 1 or headline 2', 'headline 2 goes live at 18:00')}` },
    ],
  },
  {
    key: 'three-asks', shows: 'card', machine: 'studio', project: 'Data pipeline', title: 'Move the nightly import to the new server',
    text: 'Move the nightly import to the new server.',
    steps: [
      { say: `The import runs on the new server. Three things are yours.${block('NEEDS YOU', '\n1. Say how long to keep the old copies: 30 or 90 days\n2. Say who gets the mail when an import fails\n3. Choose the start time: 02:00 or 04:00', '\n1. 30 days\n2. Dana Reyes\n3. 02:00')}` },
    ],
  },
  {
    key: 'done', shows: 'thread', machine: 'laptop', project: 'Website', title: 'Fix the broken links in the footer',
    text: 'Fix the broken links in the footer.',
    steps: [{ command: 'npm test', output: '14 passed' }, { say: `All four footer links work again. The tests pass.${block('DONE', 'none', 'none')}` }],
  },
  {
    key: 'failed-block', shows: 'card', machine: 'studio', project: 'Docs', title: 'Publish the help pages',
    text: 'Publish the help pages.',
    steps: [{ say: `The upload stopped because the disk of the test server is full. The old pages are still up.${block('FAILED', 'Free some space on the test server, then tell me to go on', 'I try again tomorrow at 09:00')}` }],
  },
  {
    key: 'failed-run', shows: 'card', machine: 'laptop', project: 'Mobile app', title: 'Build the app for the store',
    text: 'Build the app for the store.',
    steps: [{ say: 'Building now.' }, { fail: 'The build tool stopped with code 137.' }],
  },
  {
    key: 'approval', shows: 'card', machine: 'laptop', project: 'Mobile app', title: 'Clean up the old test files', approvals: true,
    text: 'Clean up the old test files.',
    steps: [{ say: 'I found 212 old files. I want to delete them.' }, { approve: { command: 'rm -r build/old-tests' } }],
  },
  {
    key: 'question', shows: 'card', machine: 'studio', project: 'Data pipeline', title: 'Add a report for March',
    text: 'Add a report for March.',
    steps: [{ ask: { question: 'Which currency should the report use?', options: ['Euro', 'US dollar', 'Pound'] } }],
  },
  {
    key: 'settled', shows: 'nothing', machine: 'laptop', project: 'Invoices', title: 'Check the totals of the January invoices',
    text: 'Check the totals of the January invoices.', state: 'settled',
    steps: [{ say: `All 41 totals are right.${block('DONE', 'none', 'none')}` }],
  },
  {
    key: 'archived', shows: 'nothing', machine: 'studio', project: 'Docs', title: 'Old notes about the first version', state: 'archived',
    text: 'Collect the old notes about the first version.',
    steps: [{ say: `The notes are in one file.${block('DONE', 'none', 'none')}` }],
  },
  {
    key: 'snoozed', shows: 'thread', machine: 'laptop', project: 'Invoices', title: 'Send the reminder for invoice 1042', state: 'snoozed',
    text: 'Prepare the reminder for invoice 1042.',
    steps: [{ say: `The reminder is ready to send.${block('NEEDS YOU', 'Read the reminder and say if it can go out', 'it waits')}` }],
  },
  {
    // The agent hands work to a subagent with T3's own tool.
    key: 'parent', shows: 'thread', machine: 'studio', project: 'Data pipeline', title: 'Speed up the search', text: 'Speed up the search. Get help if you need it.',
    steps: [
      {
        tool: 'delegate_task',
        input: { task: 'Read the search code and list its slow parts.' },
        script: [{ say: `The index is read twice for each search.${block('DONE', 'none', 'none')}` }],
      },
      { say: `The search reads its index once now. It takes a third of the time.${block('DONE', 'none', 'none')}` },
    ],
  },
  {
    key: 'command-ask', by: 'command', shows: 'card', machine: 'laptop', project: 'Website', title: 'Check the words on the start page',
    text: 'Check the words on the start page.',
    steps: [{ say: `One word is used in two ways.${block('NEEDS YOU', 'Choose the word for the button: "Sign in" or "Log in"', '"Sign in"')}` }],
  },
  {
    key: 'command-failed', by: 'command', shows: 'card', machine: 'studio', project: 'Data pipeline', title: 'Copy the orders to the archive',
    text: 'Copy the orders of last year to the archive.',
    steps: [{ say: 'Copying now.' }, { fail: 'The archive did not answer.' }],
  },
  {
    // This one speaks to the agent that started it.
    key: 'agent-ask', by: 'agent', shows: 'nothing', machine: 'studio', project: 'Data pipeline', title: 'Measure the search on real pages',
    text: 'Measure the search on 200 pages and write down the times.',
    steps: [{ say: `Half of the searches take over a second.${block('NEEDS YOU', 'Say if one second is fast enough', 'I aim for half a second')}` }],
  },
  {
    // For these two T3 itself waits, and only a person can answer.
    key: 'agent-question', by: 'agent', shows: 'card', machine: 'laptop', project: 'Mobile app', title: 'Try the app on an old phone',
    text: 'Try the app on an old phone and note what is slow.',
    steps: [{ ask: { question: 'Which phone should I try first?', options: ['The small one', 'The large one'] } }],
  },
  {
    key: 'agent-approval', by: 'agent', shows: 'card', machine: 'studio', project: 'Docs', title: 'Delete the pages nobody reads', approvals: true,
    text: 'Delete the pages nobody reads.',
    steps: [{ say: 'Nobody opened these 14 pages this year.' }, { approve: { command: 'rm -r pages/unread' } }],
  },
  {
    key: 'office-ask', shows: 'card', machine: 'office', project: 'Backups', title: 'Sort the backups by date',
    text: 'Sort the backups by date.',
    steps: [{ say: `The backups are sorted. The oldest ones take 40 GB.${block('NEEDS YOU', 'Say if backups older than a year may go', 'they stay')}` }],
  },
  {
    key: 'attic-ask', shows: 'card', machine: 'attic', project: 'Photos', title: 'Find the double photos',
    text: 'Find the double photos.',
    steps: [{ say: `I found 312 double photos.${block('NEEDS YOU', 'Choose which copy to keep: the newest or the largest', 'the largest')}` }],
  },
  {
    key: 'running', shows: 'thread', machine: 'studio', project: 'Docs', title: 'Translate the guide to Spanish', wait: false,
    text: 'Translate the guide to Spanish.',
    steps: [{ say: 'I am on page 3 of 40.' }, { wait: 24 * 3_600_000 }],
  },
];

/** Makes the threads that are not there yet. Returns the thread ID of each key. */
export async function addContent(rig, say = () => undefined) {
  const made = { ...(rig.info.threads ?? {}) };
  for (const machine of rig.machines) for (const title of PROJECTS[machine]) await rig.project(machine, title);
  const missing = CONTENT.filter(({ key, machine }) => !made[key] && rig.machines.includes(machine));
  if (missing.length) say('Adding made-up threads');
  for (const { key, machine, state, ...one } of missing) {
    made[key] = await rig.thread(machine, one);
    if (state) await rig.mark(machine, made[key], state);
    rig.save({ threads: made });
    say(`  ${one.title}`);
  }
  return made;
}

const TITLES = [
  'Update the price list', 'Check the sign-up form', 'Shorten the welcome mail', 'Look at the slow report', 'Rename the old folders',
  'Test the search box', 'Fix the date on the receipt', 'Compare two map services', 'Write the release notes', 'Clean the customer list',
  'Draw the new menu', 'Read the error log', 'Move the pictures', 'Count the open orders', 'Translate the error messages',
];
const task = (n) => ({
  tool: 'delegate_task', input: { task: `Read part ${n} of the old code and list what it does.` },
  script: [{ command: `wc -l part-${n}.js`, output: '412' }, { say: `Part ${n} reads the orders and sorts them by date.${block('DONE', 'none', 'none')}` }],
});

/**
 * Gives a machine about `count` threads, as T3 has after months: most are settled or are subagents,
 * some are open and quiet, and one in a hundred waits on the person.
 */
export async function addMany(rig, machine, count, say = () => undefined) {
  const project = 'Old work';
  const done = { say: `That is finished.${block('DONE', 'none', 'none')}` };
  const kinds = [
    { share: 0.8, days: 120, state: 'settled', steps: [task(1), task(2), task(3), task(4), done] },
    { share: 0.14, days: 120, state: 'settled', steps: [{ command: 'npm test', output: '14 passed' }, done] },
    { share: 0.05, days: 20, steps: [done] },
    { share: 0.01, days: 6, steps: [{ say: `I need one thing before I go on.${block('NEEDS YOU', 'Say yes or no', 'I go on tomorrow')}` }] },
  ];
  const families = [];
  for (const [i, { share, days, state, steps }] of kinds.entries()) {
    const title = `Old thread ${'ABCD'[i]}`;
    const root = await rig.thread(machine, { title, project, text: `${title}: do this, please.`, steps });
    // The subagents end after the thread that started them, and T3 then wakes that thread once more.
    if (steps.length > 2) await rig.quiet(machine);
    if (state) await rig.mark(machine, root, state);
    families.push({ root, share, days });
  }
  say(`Filling ${machine} with ${count} threads`);
  await rig.stopT3(machine);
  try {
    await rig.exec(machine, ['node', '--disable-warning=ExperimentalWarning', '/rig/many.mjs', JSON.stringify({ count, families, titles: TITLES })]);
  } finally {
    await rig.startT3(machine);
  }
}
