import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import {
  classifyCommsAttention, classifyStoredCommsItem, collectVaultComms, extractLastMessages, type CommsAttention,
} from '../collectors/comms.js';
import { loadConfig } from '../config.js';
import { Store } from '../db.js';
import type { CommsItem, RuntimeConfig } from '../types.js';

const approval = 'The budget is approved.';
const operator = (text: string) => `**Operator**: ${text}`;

function classify(...lines: string[]) {
  const operatorNames = ['Operator'];
  const parsed = extractLastMessages(lines.join('\n'), 'WhatsApp', operatorNames)!;
  return classifyCommsAttention({ channel: 'WhatsApp', parsed, operatorNames, teamMemberNames: ['Teammate'] });
}

const needsReply: CommsAttention = { direction: 'inbound', state: 'needs_reply', waitReason: null };
const handledByTeam: CommsAttention = { direction: 'inbound', state: 'waiting', waitReason: 'handled_by_team' };
const operatorReplied: CommsAttention = { direction: 'waiting_external', state: 'waiting', waitReason: 'operator_replied' };
const acknowledged: CommsAttention = { direction: 'inbound', state: 'waiting', waitReason: 'acknowledged' };

const approvalQuestion = 'Operator, will you approve the budget today?';
const demoQuestion = 'When is the next demo?';
const teamMemberNames = ['Teammate', 'Team North', 'Team Blue'];
type Turn = [sender: string, text: string];

function transcript(channel: 'WhatsApp' | 'Missive', turns: Turn[]) {
  return channel === 'WhatsApp'
    ? turns.map(([sender, text]) => `**${sender}**: ${text}`).join('\n')
    : `~~~json\n${JSON.stringify({
        external_messages: turns.map(([name, body], index) => ({
          from_field: { name }, body, delivered_at: index + 1,
        })),
      })}\n~~~`;
}

function classifyTurns(channel: 'WhatsApp' | 'Missive', ...turns: Turn[]) {
  const operatorNames = ['Operator'];
  const parsed = extractLastMessages(transcript(channel, turns), channel, operatorNames)!;
  const result = classifyCommsAttention({ channel, parsed, operatorNames, teamMemberNames });
  const expected = channel === 'Missive' ? turns.map(([name, body]) => [name, body.replace(/\s+/g, ' ')]) : turns;
  expect(parsed.messages.map(({ sender, text }) => [sender, text])).toEqual(expected);
  return result;
}


describe('Email headers and automatic replies', () => {
  const parse = (text: string) => extractLastMessages(text, 'Email', ['Operator'])!;

  it.each([
    'From:\nSubject: Launch\n\nCan we talk?',
    '- **Sender**:\t\r\n- **Subject**: Launch\r\n\r\n~~~json\r\n{"body":"Can we talk?"}\r\n~~~',
  ])('keeps an empty sender separate from the subject in "%s"', (email) => {
    const parsed = parse(email);
    expect(parsed.lastSender).toBe('Email');
    expect(parsed.subjectOverride).toBe('Launch');
    expect(classifyCommsAttention({ channel: 'Email', parsed }).waitReason).toBe('unparsed');
  });

  it.each([
    'From: Client A\nSubject:\n\nCan we talk?',
    '- Sender: Client A\n- Subject: \t\n- To: Operator\n\n~~~json\n{"body":"Can we talk?"}\n~~~',
  ])('keeps an empty subject separate from the next line in "%s"', (email) => {
    const parsed = parse(email);
    expect(parsed.lastSender).toBe('Client A');
    expect(parsed.subjectOverride).toBeUndefined();
    expect(parsed.attentionText).toContain('Can we talk?');
    expect(classifyCommsAttention({ channel: 'Email', parsed })).toEqual(needsReply);
  });

  it('does not fill empty headers on the newest JSON block from an earlier message', () => {
    const parsed = parse([
      'From: Operator', 'Subject: Old topic', '~~~json', '{"body":"Hello."}', '~~~',
      'From:', 'Subject:', 'To: Operator', '~~~json', '{"body":"Can we talk?"}', '~~~',
    ].join('\n'));
    expect(parsed.lastSender).toBe('Email');
    expect(parsed.subjectOverride).toBeUndefined();
    expect(parsed.attentionText).toBe('Can we talk?');
  });

  it.each([
    ['Automatic reply: Launch', 'Thank you for your email. I am out of the office until Monday.'],
    ['Out of Office', 'I am currently out of office. For urgent requests, please contact my team.'],
    ['OOO: Launch', 'I’m away until Friday. I will respond when I return.'],
  ])('requires an absence notice under "%s" and keeps human requests visible', (subject, body) => {
    const check = (text: string) => classifyCommsAttention({
      channel: 'Email', parsed: parse('From: Client A\nSubject: ' + subject + '\n\n' + text),
    });
    expect(check(body).waitReason).toBe('automated');
    expect(check('Can you review the budget?')).toEqual(needsReply);
    expect(check('I am out of the office tomorrow. Can you cover the call?')).toEqual(needsReply);
    expect(check('I am out of the office tomorrow. Please review the budget.')).toEqual(needsReply);
    expect(check('I am out of the office tomorrow, but I have approved the budget.')).toEqual(needsReply);
  });
});


function fixtureVault(channel: 'WhatsApp' | 'Missive') {
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'comms-depth-'));
  onTestFinished(() => fs.rmSync(vaultDir, { recursive: true, force: true }));
  const meetings = path.join(vaultDir, 'meetings');
  fs.mkdirSync(meetings);
  const config: RuntimeConfig = {
    port: 0, host: '', tailscaleUrl: '', apiToken: null, t3EnvironmentId: '',
    t3HistoryBin: '', t3CliBin: '', t3WatchEntry: '', wattsonDir: '',
    linearEnvFile: '', linearEnvVar: '', planeEnvFile: '', planeBaseUrl: '', planeWorkspaceSlug: '',
    excludeThreadTitlePatterns: [], metaThreadTitlePatterns: [], prReviewerRules: [],
    quietHours: { enabled: false, start: '22:00', end: '08:00', timezone: null },
    vaultDir, operatorNames: ['Operator'], operatorEmail: '',
    workspaces: [{
      id: 'test', label: 'Test', commsFilePatterns: [], threadTitlePatterns: [],
      trackerSources: [], teamMemberNames,
    }],
  };
  const write = (name: string, ...turns: Turn[]) => {
    const file = `${name}-${channel.toLowerCase()}.md`;
    fs.writeFileSync(path.join(meetings, file), transcript(channel, turns));
    return file;
  };
  const scan = () => {
    const result = collectVaultComms(config);
    expect(result.scannedOk).toBe(true);
    return result.items;
  };
  return { write, scan };
}

describe.each(['WhatsApp', 'Missive'] as const)('%s attention beyond the display window', (channel) => {
  const request: Turn = ['Client A', 'Can you approve the budget?'];
  const answer: Turn = channel === 'Missive' ? ['Teammate', approval] : ['Operator', approval];
  const resolved: CommsAttention = acknowledged;
  const chatter: Turn = ['Client B', 'Thanks!'];
  const tail = Array<Turn>(45).fill(chatter);

  it.each([
    { status: 'unanswered', replies: [], expected: needsReply },
    { status: 'answered', replies: [answer], expected: resolved },
  ])('keeps an $status request classified after 45 acknowledgments', ({ replies, expected }) => {
    const { write, scan } = fixtureVault(channel);
    const turns = [request, ...replies, ...tail];
    write('group', ...turns);
    const [item] = scan();
    expect(item).toMatchObject(expected);
    expect(item.messages).toHaveLength(40);
    if (expected.state === 'needs_reply') {
      expect(item.preview).toBe('Client A: Can you approve the budget?');
      expect(item.messages![0]).toMatchObject({ sender: request[0], text: request[1] });
    } else {
      expect(item.messages!.every((message) => message.text === 'Thanks!')).toBe(true);
      expect(item.preview).toBe('Client B: Thanks!');
    }
    expect(item.messages!.at(-1)).toMatchObject({ sender: chatter[0], text: chatter[1], id: item.sourceMessageId });
    const stored = { ...item, messages: JSON.parse(JSON.stringify(item.messages)) };
    expect(classifyStoredCommsItem(stored, ['Operator'], teamMemberNames)).toEqual(expected);
    expect(classifyTurns(channel, ...turns)).toEqual(expected);
  });

  it('shows still-open older requests and keeps the most recent turns in order', () => {
    const { write, scan } = fixtureVault(channel);
    const older: Turn = ['Client North', 'Operator, can you approve the budget today?'];
    const other: Turn = ['Client C', 'Where is the recording?'];
    write('group', older, ['Client D', 'Who is on call?'], ['Client D', 'Never mind.'], other, ...tail, ['Client E', 'Thanks!']);
    const [item] = scan();
    expect(item).toMatchObject(needsReply);
    expect(item.messages).toHaveLength(40);
    expect(item.messages!.slice(0, 2).map(({ sender, text }) => [sender, text])).toEqual([older, other]);
    expect(item.messages!.at(-1)).toMatchObject({ sender: 'Client E', id: item.sourceMessageId });
    expect(item.preview).toContain('Client North: Operator, can you approve the budget today?');
    expect(item.preview).toContain('Client C: Where is the recording?');
    expect(item.preview).not.toMatch(/on call|Thanks/);
  });

  it('keeps a compound source message once in the 40-message window', () => {
    const { write, scan } = fixtureVault(channel);
    const combined: Turn = ['Client A', `${approvalQuestion} ${demoQuestion}`];
    write('group', combined, ...tail);
    const [both] = scan();
    expect(both.messages!.filter((message) => message.sender === 'Client A')).toHaveLength(1);
    expect(both.preview).toContain(approvalQuestion);
    expect(both.preview).toContain(demoQuestion);
  });

  it('retains a second question that would otherwise be displaced at the window boundary', () => {
    const { write, scan } = fixtureVault(channel);
    const second: Turn = ['Client C', demoQuestion];
    write('group', request, chatter, second, ...tail.slice(0, 39));
    const [item] = scan();
    expect(item.messages).toHaveLength(40);
    expect(item.messages!.slice(0, 2).map(({ sender, text }) => [sender, text])).toEqual([request, second]);
    expect(item.messages!.at(-1)!.text).toBe(chatter[1]);
  });

  it('leaves the complete 40-message preview intact even with an open question', () => {
    const { write, scan } = fixtureVault(channel);
    const turns = [request, ...tail.slice(0, 39)];
    write('group', ...turns);
    const [item] = scan();
    expect(item.messages!.map(({ sender, text }) => [sender, text])).toEqual(turns);
    expect(item.preview).toBe('Client B: Thanks!');
  });

  it('can reclassify a complete conversation of exactly 40 messages', () => {
    const { write, scan } = fixtureVault(channel);
    write('group', request, answer, ...tail.slice(0, 38));
    const [item] = scan();
    expect(item.messages).toHaveLength(40);
    expect(classifyStoredCommsItem({ ...item, ...needsReply }, ['Operator'], ['Teammate'])).toEqual(resolved);
  });

  it('keeps an open request and its subsequent resolution behind 45 newer conversations', () => {
    const { write, scan } = fixtureVault(channel);
    const file = write('2026-12-01-group', request);
    for (let i = 0; i < 45; i++) write(`2026-12-02-chat-${i}`, chatter);
    const open = scan().filter((item) => item.state === 'needs_reply');
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ sourceFile: file, ...needsReply });
    write('2026-12-01-group', request, answer);
    expect(scan().find((item) => item.id === open[0].id)).toMatchObject(channel === 'Missive' ? handledByTeam : operatorReplied);
  });

  it('retains all 50 waiting conversations', () => {
    const { write, scan } = fixtureVault(channel);
    for (let i = 0; i < 50; i++) write(`chat-${i}`, request);
    const open = scan().filter((item) => item.state === 'needs_reply');
    expect(new Set(open.map((item) => item.id)).size).toBe(50);
  });
});

it('merges an earlier WhatsApp question even when the latest day fills the preview', () => {
  const { write, scan } = fixtureVault('WhatsApp');
  write('2026-12-01-group', ['Client A', demoQuestion]);
  write('2026-12-02-group', ...Array<Turn>(45).fill(['Client B', 'Thanks!']));
  const [item] = scan();
  expect(item).toMatchObject(needsReply);
  expect(item.messages).toHaveLength(40);
  expect(item.messages![0]).toMatchObject({ sender: 'Client A', text: demoQuestion });
  expect(item.preview).toBe(`Client A: ${demoQuestion}`);
});

it('prioritizes open requests and answers over a full window of newer chatter', () => {
  const { write, scan } = fixtureVault('WhatsApp');
  const request: Turn = ['Client A', approvalQuestion];
  const chatter: Turn = ['Client B', 'Thanks!'];
  const open = write('2026-12-01-open', request);
  const team = write('2026-12-01-team', request, ['Teammate', approval]);
  const replied = write('2026-12-01-answered', request, ['Operator', approval], chatter);
  for (let i = 0; i < 501; i++) write(`2026-12-02-chat-${i}`, chatter);
  const items = scan();
  expect(items).toHaveLength(502);
  expect(items.find((item) => item.sourceFile === open)).toMatchObject(needsReply);
  expect(items.find((item) => item.sourceFile === team)).toMatchObject(needsReply);
  expect(items.find((item) => item.sourceFile === replied)).toMatchObject(acknowledged);
});

describe('Adverbial operator answers and self-authored withdrawals', () => {
  it('treats "Sent it again just now." followed by thanks as acknowledged', () => {
    expect(
      classify(
        '**Contact B**: Can you resend the invoice?',
        operator('Sent it again just now.'),
        '**Contact B**: thanks 👍'
      )
    ).toEqual(acknowledged);
  });

  const selfCancellations = [
    'Never mind.',
    'No reply needed.',
    'Never mind, sorted it. No reply needed.',
    'Never mind, I found it.',
    'Please disregard.',
    'Sorted it, thank you. No response needed.',
    'Never mind, I figured it out.',
    'No action required, this is resolved.',
    'No reply needed, thanks!',
    'No need to reply, I worked it out.',
  ];

  describe.each([
    { role: 'client', author: 'Client A' },
    { role: 'teammate', author: 'Teammate' },
  ])('$role cancellations', ({ author }) => {
    const ask = `**${author}**: Operator, will you approve the budget today?`;

    it.each(selfCancellations)('clears same-author withdrawal "%s"', (text) => {
      expect(classify(ask, `**${author}**: ${text}`)).toEqual(acknowledged);
    });

    it('keeps open when a different participant withdraws', () => {
      expect(classify(ask, '**Client B**: Never mind, no response needed.')).toEqual(needsReply);
    });

    it('keeps open when followed by a new question or reopened ask', () => {
      expect(
        classify(ask, `**${author}**: Never mind about the budget. Where is the signed contract?`)
      ).toEqual(needsReply);
      expect(
        classify(ask, `**${author}**: Never mind.`, `**${author}**: Operator, actually, can you still approve it today?`)
      ).toEqual(needsReply);
    });
  });
});

describe('Vault message repeats, headers, Missive contacts, and durability', () => {
  it('message-repeats, mail-headers & mail-depth: preserves distinct repeated replies across daily files and deep email threads while deduping replayed IDs', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-comms-repeats-'));
    onTestFinished(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
    const meetingsDir = path.join(tmpDir, 'meetings');
    fs.mkdirSync(meetingsDir, { recursive: true });
    const yesterday = new Date(Date.now() - 19 * 3600e3).toISOString().slice(0, 10);
    const today = new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10);

    // 1. WhatsApp rollover across two daily files with identical short replies ("Yes.") but distinct event IDs
    const waPairs: [string, [string, string][], [string, string][], 'needs_reply' | 'waiting', number][] = [
      ['yes', [['Client North', 'Can you approve the budget?'], ['Operator', 'Yes.']], [['Client North', 'Can we meet on Tuesday?'], ['Operator', 'Yes.']], 'waiting', 4],
      ['sent', [['Client North', 'Can you send me the invoice?'], ['Operator', 'Sent.']], [['Client North', 'Can you send me the export?'], ['Operator', 'Sent.']], 'waiting', 4],
      ['withdraw', [['Client North', 'Can you approve the budget?'], ['Client North', 'Never mind.']], [['Client North', 'Can you send me the invoice?'], ['Client North', 'Never mind.']], 'waiting', 4],
      ['repeat-id', [['Client North', 'Can you send me the invoice?'], ['Operator', 'Your invoice is attached.']], [['Client North', 'Can you send me the invoice?'], ['Operator', 'Your invoice is attached.']], 'waiting', 2],
    ];
    for (const [key, early, later] of waPairs) {
      const fmt = (rows: [string, string][], isToday: boolean) =>
        rows.map(([sender, text], idx) => {
          const day = isToday ? today : yesterday;
          const time = isToday ? '00:31' : '23:45';
          const id = key === 'repeat-id' ? `ev-${key}-prev-${idx}` : `ev-${key}-${isToday ? 'now' : 'prev'}-${idx}`;
          return `[${day} ${time}:${String(idx + 10)} +05:00] [id ${id}] ${sender}: ${text}`;
        }).join('\n');
      fs.writeFileSync(
        path.join(meetingsDir, `${yesterday}-roll-${key}-whatsapp.md`),
        `---\ntitle: "Sample ${key} on WhatsApp, ${yesterday}"\n---\n# ${key}\n\n~~~text\n${fmt(early, false)}\n~~~\n`
      );
      fs.writeFileSync(
        path.join(meetingsDir, `${today}-roll-${key}-whatsapp.md`),
        `---\ntitle: "Sample ${key} on WhatsApp, ${today}"\n---\n# ${key}\n\n~~~text\n${fmt(later, true)}\n~~~\n`
      );
    }

    // 2. Email thread with repeated "Yes." replies + replay dedup + 10-message depth preserving unanswered budget ask
    const writeEmail = (key: string, idx: number, msgIdNum: number, fromClient: boolean, body: string) => {
      const from = fromClient ? 'Client North <client@example.test>' : 'Operator <operator@team.example>';
      const to = fromClient ? 'Operator <operator@team.example>' : 'Client North <client@example.test>';
      const stamp = `${String(idx + 2).padStart(2, '0')}:01:00`;
      const fname = `${today}-mailbox-${key}-zoho-${String(idx + 2).padStart(2, '0')}0100.md`;
      fs.writeFileSync(
        path.join(meetingsDir, fname),
        `---\nsource: zoho-mail\naccount: Demo\ntitle: "Sample ${key} email"\n---\n# ${key}\n\n- From: ${from}\n- To: ${to}\n- Subject: ${idx ? 'Re: ' : ''}Design report ${key}\n- Received: ${today}T${stamp}+05:00\n- Message ID: msg-${key}-${msgIdNum}\n\n${body}\n`
      );
    };
    ['Can you approve the budget?', 'Yes.', 'Can we meet on Tuesday?', 'Yes.'].forEach((t, i) =>
      writeEmail('short', i, i, i % 2 === 0, t)
    );
    ['Can you send me the invoice?', 'Sent.', 'Sent.'].forEach((t, i) =>
      writeEmail('replay', i, i === 2 ? 1 : i, i === 0, t)
    );
    const deepUpdates = Array.from({ length: 8 }, (_, i) => `Update ${i + 1}. The diagrams are still being reviewed.`);
    ['Can you approve the budget?', 'I will check the cost later.', ...deepUpdates].forEach((t, i) =>
      writeEmail('held10', i, i, i === 0, t)
    );
    ['Can you approve the budget?', 'Budget approved.', ...deepUpdates].forEach((t, i) =>
      writeEmail('done10', i, i, i === 0, t)
    );

    const cfg: RuntimeConfig = {
      ...loadConfig(),
      port: 0,
      host: '127.0.0.1',
      tailscaleUrl: 'http://127.0.0.1',
      apiToken: null,
      t3DataDir: tmpDir,
      t3HistoryBin: 'true',
      t3CliBin: 'true',
      vaultDir: tmpDir,
      wattsonDir: tmpDir,
      operatorNames: ['Operator'],
      operatorEmail: 'operator@team.example',
      excludeThreadTitlePatterns: [],
      metaThreadTitlePatterns: [],
      workspaces: [
        {
          id: 'ws-group',
          label: 'Group',
          threadTitlePatterns: [],
          commsFilePatterns: ['roll-', 'mailbox-'],
          trackerSources: [],
          teamMemberNames: ['Team West'],
        },
      ],
    };
    const res = collectVaultComms(cfg);
    expect(res.scannedOk).toBe(true);
    for (const [key, , , wantState, wantCount] of waPairs) {
      const item = res.items.find((c) => c.sourceFile?.includes(`-roll-${key}-whatsapp.md`));
      expect(item?.state, `wa:${key}`).toBe(wantState);
      expect(item?.messages?.length, `wa:${key} count`).toBe(wantCount);
    }
    const emailShort = res.items.find((c) => c.sourceFile?.includes('-mailbox-short-zoho'));
    expect(emailShort?.state).toBe('waiting');
    expect(emailShort?.messages?.length).toBe(4);
    const emailReplay = res.items.find((c) => c.sourceFile?.includes('-mailbox-replay-zoho'));
    expect(emailReplay?.state).toBe('waiting');
    expect(emailReplay?.messages?.length).toBe(2);
    const emailHeld10 = res.items.find((c) => c.sourceFile?.includes('-mailbox-held10-zoho'));
    // Exact first look settles on the operator's later replies; the plan restores deferrals, while all 10 messages stay kept.
    expect(emailHeld10?.state).toBe('waiting');
    expect(emailHeld10?.messages?.length).toBe(10);
    const emailDone10 = res.items.find((c) => c.sourceFile?.includes('-mailbox-done10-zoho'));
    expect(emailDone10?.state).toBe('waiting');
    expect(emailDone10?.messages?.length).toBe(10);
  });

  it('missive-contacts.mjs: separates internal comments from external replies and classifies complete current body over truncated preview', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-missive-contacts-'));
    onTestFinished(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
    const meetingsDir = path.join(tmpDir, 'meetings');
    fs.mkdirSync(meetingsDir, { recursive: true });
    const today = new Date(Date.now() + 5 * 3600e3).toISOString().slice(0, 10);
    const baseEpoch = Math.floor(Date.now() / 1000) - 4500;

    const C = 'Client North';
    const O = 'Operator';
    const T = 'Team West';
    const B = 'Team South';
    const ask = 'When is the next demo?';
    const answer = 'The next demo starts at 3pm.';
    const intro = 'Thanks for the update.';
    const next = 'Could you approve the design before Friday?';

    type Ev = [sender: string, body: string, isExternal: boolean, preview?: string];
    const q: Ev = [C, ask, true];
    const supervisor: Ev = [T, 'Operator, when is the next demo?', false];
    const external: Ev = [O, answer, true];
    const privateOp: Ev = [O, answer, false];
    const privateTeam: Ev = [T, answer, false];
    const replyTeam: Ev = [T, answer, true];

    const cases: [string, boolean, Ev[]][] = [
      ['external', false, [q, external]],
      ['external-team', false, [q, replyTeam]],
      ['comment', true, [q, privateOp]],
      ['comment-team', true, [q, privateTeam]],
      ['only-private', false, [supervisor, privateOp]],
      ['internal-first', true, [supervisor, privateOp, q]],
      ['public-last', false, [q, privateOp, external]],
      ['private-last', false, [q, external, [T, 'Thanks!', false]]],
      ['comment-handoff', true, [q, [T, 'The demo is at 3pm. Please send the client our answer.', false]]],
      ['comment-handoff-replied', false, [q, [T, 'The demo is at 3pm. Please send the client our answer.', false], external]],
      ['separate', true, [q, external, [B, 'Operator, can you approve the new budget?', false]]],
      ['ask', true, [q]],
      ['preview', true, [[C, `${intro} ${next}`, true, intro]]],
      ['preview-html', true, [[C, `<p>${intro}</p><p>${next}</p>`, true, intro]]],
      ['body', true, [[C, `${intro} ${next}`, true]]],
      ['withdrawal', false, [[C, `${ask} Never mind, I found it. No reply needed.`, true, ask]]],
      ['message-body', false, [[C, `${ask} Never mind, I found it. No reply needed.`, true]]],
      ['long', true, [[C, `I am sending the notes for reference. ${'These changes were checked in the review. '.repeat(13)}${next}`, true, 'I am sending the notes for reference.']]],
      ['no-change', false, [[C, intro, true, intro]]],
    ];

    for (const [name, , events] of cases) {
      const data: { external_messages: unknown[]; internal_comments: unknown[] } = {
        external_messages: [],
        internal_comments: [],
      };
      events.forEach(([sender, body, isExternal, preview], idx) => {
        if (isExternal) {
          data.external_messages.push({
            id: `${name}-${idx}`,
            body,
            preview,
            delivered_at: baseEpoch + idx * 60,
            from_field: {
              name: sender,
              address: sender === O ? 'operator@team.example' : `${sender.toLowerCase().replace(/ /g, '-')}@example.test`,
            },
          });
        } else {
          data.internal_comments.push({
            id: `${name}-${idx}`,
            created_at: baseEpoch + idx * 60,
            body,
            author: { name: sender },
          });
        }
      });
      fs.writeFileSync(
        path.join(meetingsDir, `${today}-missive-scope-${name}-0100.md`),
        `---\nsource: missive\ntitle: "Sample ${name} on Missive"\n---\n# ${name}\n\n~~~json\n${JSON.stringify(data)}\n~~~\n`
      );
    }

    const cfg: RuntimeConfig = {
      ...loadConfig(),
      port: 0,
      host: '127.0.0.1',
      tailscaleUrl: 'http://127.0.0.1',
      apiToken: null,
      t3DataDir: tmpDir,
      t3HistoryBin: 'true',
      t3CliBin: 'true',
      vaultDir: tmpDir,
      wattsonDir: tmpDir,
      operatorNames: ['Operator'],
      operatorEmail: 'operator@team.example',
      excludeThreadTitlePatterns: [],
      metaThreadTitlePatterns: [],
      workspaces: [
        {
          id: 'ws-group',
          label: 'Group',
          threadTitlePatterns: [],
          commsFilePatterns: ['missive-scope-'],
          trackerSources: [],
          teamMemberNames: [T, B],
        },
      ],
    };
    const collected = collectVaultComms(cfg);
    expect(collected.scannedOk).toBe(true);
    for (const [name, expectedNeedsReply, events] of cases) {
      const row = collected.items.find((c) => c.sourceFile?.includes(`-scope-${name}-0100.md`));
      expect(row, `missive:${name} present`).toBeTruthy();
      expect(row?.state === 'needs_reply', `missive:${name} needs_reply`).toBe(expectedNeedsReply);
      events.forEach((ev, idx) => {
        if (ev[1].includes(next)) {
          expect(row?.messages?.[idx]?.text, `missive:${name} preserves full body`).toContain(next);
        }
      });
      // Reclassifying the stored row after reload preserves the exact verdict!
      const storedVerdict = classifyStoredCommsItem(row!, ['Operator'], [T, B]);
      expect(storedVerdict.state === 'needs_reply', `missive:${name} stored`).toBe(expectedNeedsReply);
    }

    // Distinct same-day mailbox emails (sharing -team-zoho-inbox-HHMMSS.md prefix) MUST all persist in Store
    const store = new Store(path.join(tmpDir, 'comms-mailbox.db'));
    onTestFinished(() => store.close());
    const distinctMailDir = path.join(tmpDir, 'distinct-mail', 'meetings');
    fs.mkdirSync(distinctMailDir, { recursive: true });
    const writeInbox = (hhmmss: string, sender: string, subj: string, body: string) =>
      fs.writeFileSync(
        path.join(distinctMailDir, `${today}-team-zoho-inbox-${hhmmss}.md`),
        `---\nsource: zoho-mail\ntitle: Team Inbox\n---\n- Sender: ${sender}\n- Subject: ${subj}\n\n${body}\n`
      );
    writeInbox('112939', 'Tracker <notifications@tracker.example>', 'Issue assigned to you', 'Issue 42 assigned.');
    writeInbox('102939', 'Partner One <partner.one@client.example>', 'Launch timeline', 'Can we move the launch to Thursday?');
    writeInbox('092939', 'Vendor News <hello@vendor.example>', 'December product news', 'Product digest.\nUnsubscribe from these emails');
    const distinctCollected = collectVaultComms({ ...cfg, vaultDir: path.join(tmpDir, 'distinct-mail') });
    for (const item of distinctCollected.items) store.upsertCommsItem(item);
    const storedEmails = store.listComms().filter((c) => c.channel === 'Email');
    expect(storedEmails.map((c) => c.contact).sort()).toEqual(['Partner One', 'Tracker', 'Vendor News']);
    expect(storedEmails.find((c) => c.contact === 'Partner One')?.state).toBe('needs_reply');
  });

  it('Codex R7 Medium #7, Low #1 & Peer QA trailing-mail, customer-request, reconcile-audience, reconcile-long, changed-inbound', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-r7-comms-'));
    onTestFinished(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
    const meetingsDir = path.join(tmpDir, 'meetings');
    fs.mkdirSync(meetingsDir, { recursive: true });
    const today = new Date().toISOString().slice(0, 10);
    const baseCfg = loadConfig();
    const cfg: RuntimeConfig = {
      ...baseCfg,
      vaultDir: tmpDir,
      operatorNames: ['Operator'],
      operatorEmail: 'operator@team.example',
      workspaces: [
        {
          id: 'ws-qa',
          label: 'QA',
          threadTitlePatterns: [],
          commsFilePatterns: ['r7-'],
          trackerSources: [],
          teamMemberNames: ['Team West', 'Team South'],
        },
      ],
    };
    const ts = Math.floor(Date.now() / 1000) - 1800;

    // 1. R7 Medium #7: substantive external operator reply clears preceding generic client-reply handoff
    fs.writeFileSync(
      path.join(meetingsDir, `${today}-r7-missive-handoff-0100.md`),
      `---\nsource: missive\ntitle: "Handoff on Missive"\n---\n# Handoff\n\n~~~json\n${JSON.stringify({
        external_messages: [
          { id: 'h-1', body: 'When can we launch the feature?', delivered_at: ts, from_field: { name: 'Client North', address: 'client@example.test' } },
          { id: 'h-3', body: 'We can launch on Friday at 10am.', delivered_at: ts + 120, from_field: { name: 'Operator', address: 'operator@team.example' } },
        ],
        internal_comments: [
          { id: 'h-2', body: 'Operator, please reply to the client on this.', created_at: ts + 60, author: { name: 'Team West' } },
        ],
      })}\n~~~\n`
    );

    // 2. Peer QA trailing-mail: automated ticketing reply after human question must NOT clear human ask
    fs.writeFileSync(
      path.join(meetingsDir, `${today}-r7-missive-trailing-0100.md`),
      `---\nsource: missive\ntitle: "Trailing auto on Missive"\n---\n# Trailing\n\n~~~json\n${JSON.stringify({
        external_messages: [
          { id: 't-1', body: 'When is the next demo?', delivered_at: ts, from_field: { name: 'Client North', address: 'client@example.test' } },
          { id: 't-2', body: 'Your request has been recorded.', delivered_at: ts + 60, from_field: { name: 'Ticketing Service', address: 'noreply@example.test' } },
        ],
        internal_comments: [],
      })}\n~~~\n`
    );

    // 3. Peer QA customer-request: real human ask mentioning "Unsubscribe from this list" stays needs_reply,
    //    and budget ask above forwarded newsletter stays needs_reply, while pure newsletter stays waiting.
    fs.writeFileSync(
      path.join(meetingsDir, `${today}-r7-zoho-unsub-bug-0100.md`),
      `---\nsource: zoho-mail\ntitle: Support Bug\n---\n- Sender: Customer Jane <jane@client.example>\n- Subject: Broken unsubscribe link\n\nCould you please fix the Unsubscribe from this list link? I am unable to unsubscribe from alerts.\n`
    );
    fs.writeFileSync(
      path.join(meetingsDir, `${today}-r7-zoho-forwarded-news-0100.md`),
      `---\nsource: zoho-mail\ntitle: Forwarded Digest\n---\n- Sender: Customer Bob <bob@client.example>\n- Subject: Fwd: Weekly Digest\n\nCan you approve the Q1 budget before Friday?\n\n---------- Forwarded message ---------\nFrom: Digest <news@vendor.example>\nUnsubscribe from this list at any time.\n`
    );
    fs.writeFileSync(
      path.join(meetingsDir, `${today}-r7-zoho-pure-news-0100.md`),
      `---\nsource: zoho-mail\ntitle: Pure Digest\n---\n- Sender: Digest <news@vendor.example>\n- Subject: Weekly Digest\n\nHere is our weekly summary.\nUnsubscribe from this list.\n`
    );

    // 4. R7 Low #1: WhatsApp explicit wa_ replay ID dedup
    fs.writeFileSync(
      path.join(meetingsDir, `${today}-r7-wa-replay-whatsapp.md`),
      `---\ntitle: "Client East on WhatsApp, ${today}"\n---\n# Chat\n\n~~~text\n[${today} 01:45:00 +05:00] [id wa_dup_1] Client East: Can you approve the budget?\n[${today} 01:45:00 +05:00] [id wa_dup_1] Client East: Can you approve the budget?\n~~~\n`
    );

    const res = collectVaultComms(cfg);
    expect(res.items.find((c) => c.sourceFile?.includes('missive-handoff'))?.state).toBe('waiting');
    expect(res.items.find((c) => c.sourceFile?.includes('missive-trailing'))?.state).toBe('needs_reply');
    expect(res.items.find((c) => c.sourceFile?.includes('zoho-unsub-bug'))?.state).toBe('needs_reply');
    expect(res.items.find((c) => c.sourceFile?.includes('zoho-forwarded-news'))?.state).toBe('needs_reply');
    expect(res.items.find((c) => c.sourceFile?.includes('zoho-pure-news'))?.state).toBe('waiting');
    const waReplay = res.items.find((c) => c.sourceFile?.includes('wa-replay'));
    expect(waReplay?.messages?.length).toBe(1);
    expect(waReplay?.messages?.[0]?.id).toBe('wa_dup_1');

    // 5. Exact first-look audience checks (internal comment after external ask; internal team ask after external reply)
    const makeComms = (messages: CommsItem['messages']): CommsItem => ({
      id: 'c-aud', workspace: 'ws-qa', channel: 'Missive', direction: 'inbound', state: 'needs_reply',
      contact: 'Client North', subject: 'Demo', preview: '', fullText: '', sourceFile: 'f.md',
      threadId: null, threadLink: null, createdAt: '2026-12-20T01:00:00Z', updatedAt: '2026-12-20T01:10:00Z',
      messages,
    });
    // Private operator comment after external client question -> stays needs_reply in exact first look
    expect(classifyStoredCommsItem(makeComms([
      { id: '1', sender: 'Client North', isOperator: false, external: true, sentAt: '2026-12-20T01:00:00Z', text: 'When is the next demo?' },
      { id: '2', sender: 'Operator', isOperator: true, external: false, sentAt: '2026-12-20T01:01:00Z', text: 'The next demo starts at 3pm.' },
    ]), ['Operator'], ['Team West']).state).toBe('needs_reply');
    // External client ask answered externally, then internal team member asks operator -> stays needs_reply
    expect(classifyStoredCommsItem(makeComms([
      { id: '1', sender: 'Client North', isOperator: false, external: true, sentAt: '2026-12-20T01:00:00Z', text: 'When is the next demo?' },
      { id: '2', sender: 'Operator', isOperator: true, external: true, sentAt: '2026-12-20T01:01:00Z', text: 'The next demo starts at 3pm.' },
      { id: '3', sender: 'Team West', isOperator: false, external: false, sentAt: '2026-12-20T01:02:00Z', text: 'Operator, can you approve the budget?' },
    ]), ['Operator'], ['Team West']).state).toBe('needs_reply');

    // 6. Peer QA changed-inbound: material text edit at stable ID & timestamp reopens archived item; whitespace-only stays archived
    const store = new Store(path.join(tmpDir, 'changed-inbound.db'));
    onTestFinished(() => store.close());
    const baseInbound: CommsItem = {
      id: 'ci-edit', workspace: 'ws-qa', channel: 'WhatsApp', direction: 'inbound', state: 'needs_reply',
      contact: 'Client East', subject: 'Logo', preview: 'Can you look at the draft logo?', fullText: 'Can you look at the draft logo?',
      sourceFile: `${today}-changes-revision-whatsapp.md`, threadId: null, threadLink: null,
      createdAt: '2026-12-20T01:45:00+05:00', updatedAt: '2026-12-20T01:45:00+05:00',
      sourceMessageId: 'rev-orig', lastInboundAt: '2026-12-20T01:45:00+05:00', lastActivityAt: '2026-12-20T01:45:00+05:00',
      messages: [{ id: 'rev-orig', sender: 'Client East', isOperator: false, sentAt: '2026-12-20T01:45:00+05:00', text: 'Can you look at the draft logo?' }],
    };
    store.upsertCommsItem(baseInbound);
    store.updateCommsState('ci-edit', 'archived');
    store.upsertCommsItem({ ...baseInbound, fullText: 'Can you look at the draft logo?  ', messages: [{ ...baseInbound.messages![0], text: 'Can you look at the draft logo?  ' }] });
    expect(store.getCommsById('ci-edit')?.state).toBe('archived');
    store.upsertCommsItem({ ...baseInbound, fullText: 'Could you please approve the new budget before Friday?', messages: [{ ...baseInbound.messages![0], text: 'Could you please approve the new budget before Friday?' }] });
    expect(store.getCommsById('ci-edit')?.state).toBe('needs_reply');

    // 7. Codex R8 H11, M4, L1: 2,116-char Missive message preserved without clipping; >4,000-char marks truncated -> incomplete;
    //    explicit hex wa_0123456789ab dedups cleanly; editing an earlier inbound message before an operator reply reopens archived row!
    const text2116 = 'When is the next demo? ' + 'I shared the release notes in the workspace. '.repeat(45) + 'Operator, will you approve the budget?';
    expect(text2116.length).toBeGreaterThan(2050);
    fs.writeFileSync(
      path.join(meetingsDir, `${today}-r7-missive-2116-0100.md`),
      `---\nsource: missive\ntitle: "Long 2116 on Missive"\n---\n# Long\n\n~~~json\n${JSON.stringify({
        external_messages: [
          { id: 'l-1', body: text2116, delivered_at: ts, from_field: { name: 'Client North', address: 'client@example.test' } },
          { id: 'l-2', body: 'The next demo starts at 3pm.', delivered_at: ts + 60, from_field: { name: 'Operator', address: 'operator@team.example' } },
        ],
        internal_comments: [],
      })}\n~~~\n`
    );
    const text4500 = 'When is the next demo? ' + 'I shared the release notes in the workspace. '.repeat(100) + 'Operator, will you approve the budget?';
    fs.writeFileSync(
      path.join(meetingsDir, `${today}-r7-missive-4500-0100.md`),
      `---\nsource: missive\ntitle: "Long 4500 on Missive"\n---\n# Ultra\n\n~~~json\n${JSON.stringify({
        external_messages: [
          { id: 'u-1', body: text4500, delivered_at: ts, from_field: { name: 'Client North', address: 'client@example.test' } },
          { id: 'u-2', body: 'The next demo starts at 3pm.', delivered_at: ts + 60, from_field: { name: 'Operator', address: 'operator@team.example' } },
        ],
        internal_comments: [],
      })}\n~~~\n`
    );
    fs.writeFileSync(
      path.join(meetingsDir, `${today}-r7-wa-hex-replay-whatsapp.md`),
      `---\ntitle: "Client Hex on WhatsApp, ${today}"\n---\n# Chat\n\n~~~text\n[${today} 01:45:00 +05:00] [id wa_0123456789ab] Client Hex: Can you approve the budget?\n[${today} 01:45:00 +05:00] [id wa_0123456789ab] Client Hex: Can you approve the budget?\n~~~\n`
    );
    const res2 = collectVaultComms(cfg);
    const item2116 = res2.items.find((c) => c.sourceFile?.includes('missive-2116'))!;
    expect(item2116.messages?.[0]?.text).toContain('approve the budget');
    expect(item2116.messages?.[0]?.truncated).toBeUndefined();
    const item4500 = res2.items.find((c) => c.sourceFile?.includes('missive-4500'))!;
    expect(item4500.messages?.[0]?.truncated).toBe(true);
    const hexWa = res2.items.find((c) => c.sourceFile?.includes('wa-hex-replay'))!;
    expect(hexWa.messages?.length).toBe(1);
    expect(hexWa.messages?.[0]?.id).toBe('wa_0123456789ab');

    // M4: editing an earlier inbound message when an operator replied to a later message still reopens archived row
    const multiInbound: CommsItem = {
      ...baseInbound,
      id: 'ci-m4',
      sourceFile: `${today}-changes-m4-whatsapp.md`,
      messages: [
        { id: 'm4-1', sender: 'Client East', isOperator: false, sentAt: '2026-12-20T01:40:00+05:00', text: 'Can you check the logo?' },
        { id: 'm4-2', sender: 'Client East', isOperator: false, sentAt: '2026-12-20T01:42:00+05:00', text: 'When is the demo?' },
        { id: 'm4-3', sender: 'Operator', isOperator: true, sentAt: '2026-12-20T01:45:00+05:00', text: 'The demo is at 3pm.' },
      ],
    };
    store.upsertCommsItem(multiInbound);
    store.updateCommsState('ci-m4', 'archived');
    store.upsertCommsItem({
      ...multiInbound,
      messages: [
        { ...multiInbound.messages![0], text: 'Could you please approve the urgent payment request?' },
        multiInbound.messages![1],
        multiInbound.messages![2],
      ],
    });
    expect(store.getCommsById('ci-m4')?.state).toBe('needs_reply');
  });

  it('keeps an earlier budget approval question open when a later withdrawal scopes to another topic', () => {
    for (const author of ['Client A', 'Teammate']) {
      const ask = `**${author}**: Operator, will you approve the budget today?`;
      expect(
        classify(ask, `**${author}**: When is the next demo?`, `**${author}**: No reply needed on the demo.`)
      ).toEqual(needsReply);
      expect(
        classify(ask, `**${author}**: No response needed on the travel itinerary.`)
      ).toEqual(needsReply);
      expect(
        classify(ask, `**${author}**: Never mind, no response needed.`)
      ).toEqual(acknowledged);
    }
  });
});
