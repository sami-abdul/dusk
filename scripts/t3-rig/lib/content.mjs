// The made-up threads a rig starts with: one of each state Dusk has to show. Every one is made by
// T3 itself, from commands T3's page sends and turns the rig's agent plays. All names are invented.
const block = (state, needs, fallback) => `\n\n${state}\nNeeds operator: ${needs}\nDefault: ${fallback}`;
export const closing = (state, needs = 'none', fallback = 'none') => block(state, needs, fallback).trimStart();
const hours = (n) => new Date(Date.now() + n * 3_600_000).toISOString();

export const PROJECTS = { laptop: ['Website', 'Mobile app', 'Invoices'], studio: ['Data pipeline', 'Docs'] };

/** What a rig starts with. `key` names a thread for the guide and the tests. */
export const CONTENT = [
  {
    key: 'one-ask', machine: 'laptop', project: 'Website', title: 'Pick the headline for the home page',
    text: 'Write two headlines for the home page and tell me which one you prefer.',
    steps: [
      { command: 'git log --oneline -3', output: 'a1b2c3d Start Website' },
      { say: `I wrote two headlines.\n\n1. **Everything your shop needs, in one place**\n2. **Run your shop from your phone**\n\nI prefer the second one. It says what a person can do.${block('NEEDS YOU', 'Pick headline 1 or headline 2', 'headline 2 goes live at 18:00')}` },
    ],
  },
  {
    key: 'three-asks', machine: 'studio', project: 'Data pipeline', title: 'Move the nightly import to the new server',
    text: 'Move the nightly import to the new server.',
    steps: [
      { say: `The import runs on the new server. Three things are yours.${block('NEEDS YOU', '\n1. Say how long to keep the old copies: 30 or 90 days\n2. Say who gets the mail when an import fails\n3. Choose the start time: 02:00 or 04:00', '\n1. 30 days\n2. Dana Reyes\n3. 02:00')}` },
    ],
  },
  {
    key: 'done', machine: 'laptop', project: 'Website', title: 'Fix the broken links in the footer',
    text: 'Fix the broken links in the footer.',
    steps: [{ command: 'npm test', output: '14 passed' }, { say: `All four footer links work again. The tests pass.${block('DONE', 'none', 'none')}` }],
  },
  {
    key: 'failed-block', machine: 'studio', project: 'Docs', title: 'Publish the help pages',
    text: 'Publish the help pages.',
    steps: [{ say: `The upload stopped because the disk of the test server is full. The old pages are still up.${block('FAILED', 'Free some space on the test server, then tell me to go on', 'I try again tomorrow at 09:00')}` }],
  },
  {
    key: 'failed-run', machine: 'laptop', project: 'Mobile app', title: 'Build the app for the store',
    text: 'Build the app for the store.',
    steps: [{ say: 'Building now.' }, { fail: 'The build tool stopped with code 137.' }],
  },
  {
    key: 'approval', machine: 'laptop', project: 'Mobile app', title: 'Clean up the old test files', approvals: true,
    text: 'Clean up the old test files.',
    steps: [{ say: 'I found 212 old files. I want to delete them.' }, { approve: { command: 'rm -r build/old-tests' } }],
  },
  {
    key: 'question', machine: 'studio', project: 'Data pipeline', title: 'Add a report for March',
    text: 'Add a report for March.',
    steps: [{ ask: { question: 'Which currency should the report use?', options: ['Euro', 'US dollar', 'Pound'] } }],
  },
  {
    key: 'settled', machine: 'laptop', project: 'Invoices', title: 'Check the totals of the January invoices',
    text: 'Check the totals of the January invoices.', state: 'settled',
    steps: [{ say: `All 41 totals are right.${block('DONE', 'none', 'none')}` }],
  },
  {
    key: 'archived', machine: 'studio', project: 'Docs', title: 'Old notes about the first version', state: 'archived',
    text: 'Collect the old notes about the first version.',
    steps: [{ say: `The notes are in one file.${block('DONE', 'none', 'none')}` }],
  },
  {
    key: 'snoozed', machine: 'laptop', project: 'Invoices', title: 'Send the reminder for invoice 1042', state: 'snoozed',
    text: 'Prepare the reminder for invoice 1042.',
    steps: [{ say: `The reminder is ready to send.${block('NEEDS YOU', 'Read the reminder and say if it can go out', 'it waits')}` }],
  },
  {
    // The agent starts a thread and hands work to a subagent with T3's own tools.
    key: 'parent', machine: 'studio', project: 'Data pipeline', title: 'Speed up the search', text: 'Speed up the search. Get help if you need it.',
    steps: [
      {
        tool: 't3_thread_launch',
        input: { title: 'Measure the search on real pages', message: 'Measure the search on 200 pages and write down the times.' },
        script: [{ say: `Half of the searches take over a second.${block('NEEDS YOU', 'Say if one second is fast enough', 'I aim for half a second')}` }],
      },
      {
        tool: 'delegate_task',
        input: { task: 'Read the search code and list its slow parts.' },
        script: [{ say: `The index is read twice for each search.${block('DONE', 'none', 'none')}` }],
      },
      { say: `The search reads its index once now. It takes a third of the time.${block('DONE', 'none', 'none')}` },
    ],
  },
  {
    key: 'running', machine: 'studio', project: 'Docs', title: 'Translate the guide to Spanish', wait: false,
    text: 'Translate the guide to Spanish.',
    steps: [{ say: 'I am on page 3 of 40.' }, { wait: 24 * 3_600_000 }],
  },
];

/** Makes the threads that are not there yet. Returns the thread ID of each key. */
export async function addContent(rig, say = () => undefined) {
  const made = { ...(rig.info.threads ?? {}) };
  for (const [machine, projects] of Object.entries(PROJECTS)) for (const title of projects) await rig.project(machine, title);
  for (const { key, machine, state, ...one } of CONTENT) {
    if (made[key]) continue;
    const id = made[key] = await rig.thread(machine, one);
    const client = await rig.client(machine);
    if (state === 'settled') await client.command({ type: 'thread.settle', threadId: id });
    if (state === 'archived') await client.command({ type: 'thread.archive', threadId: id });
    if (state === 'snoozed') await client.command({ type: 'thread.snooze', threadId: id, snoozedUntil: hours(72) });
    rig.save({ threads: made });
    say(`  ${one.title}`);
  }
  return made;
}
