/**
 * Made-up people for the Comms screen, one for every case it has to show: a draft an agent wrote,
 * a reply in a linked account, WhatsApp on the Mac, and a conversation one can only read. Every
 * name, address and sentence is invented.
 */

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const link = (threadId) => `t3-thread://v2/env-e2e/${threadId}`;

/** Builds the messages of one conversation from `[minutes ago, who, text]`, oldest first. */
function messagesOf(id, contact, nowMs, rows) {
  return rows.map(([agoMs, who, text, extra], i) => ({
    id: `${id}-m${i + 1}`,
    sender: who === 'me' ? 'Operator' : who === 'them' ? contact : who,
    isOperator: who === 'me',
    sentAt: new Date(nowMs - agoMs).toISOString(),
    text,
    ...(extra ?? {}),
  }));
}

function conversation(nowMs, spec) {
  const messages = messagesOf(spec.id, spec.contact, nowMs, spec.rows);
  const last = messages[messages.length - 1];
  const lastInbound = [...messages].reverse().find((m) => !m.isOperator);
  return {
    id: spec.id,
    workspace: spec.workspace,
    channel: spec.channel,
    direction: spec.waiting ? 'inbound' : (spec.direction ?? 'waiting_external'),
    state: spec.waiting ? 'needs_reply' : 'waiting',
    waitReason: spec.waiting ? null : (spec.waitReason ?? 'operator_replied'),
    conversationKey: spec.conversationKey ?? `fixture:${spec.id}`,
    sourceMessageId: last.id,
    lastInboundAt: lastInbound?.sentAt ?? null,
    lastActivityAt: last.sentAt,
    contact: spec.contact,
    subject: spec.subject ?? spec.contact,
    preview: `${last.sender}: ${last.text}`.slice(0, 220),
    fullText: messages.map((m) => `${m.sender}: ${m.text}`).join('\n'),
    messages,
    sourceFile: null,
    threadId: null,
    threadLink: null,
    ...(spec.linkedReply ? { linkedReply: spec.linkedReply } : {}),
    createdAt: messages[0].sentAt,
    updatedAt: last.sentAt,
  };
}

function draft(nowMs, spec) {
  const at = new Date(nowMs - spec.agoMs).toISOString();
  return {
    id: spec.id,
    workspace: spec.workspace,
    channel: spec.channel,
    direction: 'outbound_draft',
    state: 'pending_review',
    contact: spec.contact,
    subject: spec.subject ?? `Draft reply for ${spec.contact}`,
    preview: spec.text.slice(0, 160),
    fullText: spec.text,
    sourceMessageId: null,
    sourceFile: null,
    threadId: spec.threadId,
    threadLink: link(spec.threadId),
    createdAt: at,
    updatedAt: at,
  };
}

export const DANA_DRAFT = [
  'Hi Dana, Thursday works for us. We will move the launch to Thursday at 10:00 and keep Friday free as a buffer.',
  '',
  'The export button is back on the invoices page. Could you check it once more before Wednesday evening?',
].join('\n');

/** The people of the main pictures, in the shape the server stores. */
export function commsPeople(nowMs) {
  return [
    // Three channels, waiting, and an agent already wrote an answer
    conversation(nowMs, {
      id: 'comm_dana_whatsapp',
      workspace: 'ws-alpha',
      channel: 'WhatsApp',
      contact: 'Dana Reyes',
      waiting: true,
      rows: [
        [2 * DAY + 5 * HOUR, 'them', 'Hi, did the staging build go out?'],
        [2 * DAY + 5 * HOUR - 4 * MINUTE, 'me', 'Yes, it went out at four. The release notes are in the shared doc.'],
        [2 * DAY + 5 * HOUR - 9 * MINUTE, 'them', 'Great, looking at it now.'],
        [1 * DAY + 7 * HOUR, 'me', 'Tell me if anything looks off and we fix it before the review.'],
        [1 * DAY + 6 * HOUR, 'them', 'The new invoice page is much clearer. The team likes it.'],
        [1 * DAY + 6 * HOUR - 2 * MINUTE, 'them', 'One question: who gets the reminder emails, us or our customers?'],
        [1 * DAY + 5 * HOUR, 'me', 'Your customers. You get one summary a day.'],
        [3 * HOUR + 12 * MINUTE, 'them', 'Two things from the review. The export button is missing on the invoices page.'],
        [3 * HOUR + 11 * MINUTE, 'them', 'And can we move the launch to Thursday? Our support lead is away on Tuesday.'],
      ],
    }),
    conversation(nowMs, {
      id: 'comm_dana_email',
      workspace: 'ws-alpha',
      channel: 'Email',
      contact: 'Dana Reyes',
      subject: 'Launch timeline',
      rows: [
        [6 * DAY, 'them', 'Hello,\n\nHere is the signed order for the second phase. Which day do you suggest for the launch?\n\nDana'],
        [5 * DAY + 20 * HOUR, 'me', 'Thank you, Dana. We suggest Tuesday at 10:00. Please send us the final logo files by Friday.'],
      ],
    }),
    conversation(nowMs, {
      id: 'comm_dana_call',
      workspace: 'ws-alpha',
      channel: 'Calls',
      contact: 'Dana Reyes',
      subject: 'Weekly call with Northwind',
      waitReason: 'call',
      direction: 'inbound',
      rows: [
        [8 * DAY, 'them', 'Agreed on the invoice page and the order of the launch. Dana sends the logo files. We send a date for the launch.'],
      ],
    }),
    draft(nowMs, {
      id: 'draft_dana',
      workspace: 'ws-alpha',
      channel: 'WhatsApp',
      contact: 'Dana Reyes',
      threadId: 'thread-e2e-1',
      agoMs: 2 * HOUR + 20 * MINUTE,
      text: DANA_DRAFT,
    }),
    // A linked account: the answer goes out from here
    conversation(nowMs, {
      id: 'comm_mira',
      workspace: 'ws-alpha',
      channel: 'Slack',
      contact: 'Mira Solberg',
      subject: '#launch-room',
      waiting: true,
      conversationKey: 'C0FIXTURE1',
      linkedReply: { connectorId: 'slack', generation: 1, recipient: '#launch-room', subject: '#launch-room', from: 'Northwind workspace' },
      rows: [
        [4 * HOUR, 'me', 'The banner text is ready. Do you want it in two languages?'],
        [55 * MINUTE, 'them', 'Yes please, English and German. Can you send both before five?'],
      ],
    }),
    // Outlook keeps a draft, the person sends it there
    conversation(nowMs, {
      id: 'comm_theo',
      workspace: 'ws-beta',
      channel: 'Outlook',
      contact: 'Theo Marchetti',
      subject: 'Contract for the second year',
      waiting: true,
      linkedReply: {
        connectorId: 'outlook-zoho',
        generation: 1,
        recipient: 'theo.marchetti@harbor.example',
        subject: 'Contract for the second year',
        from: 'studio@team.example',
      },
      rows: [
        [2 * DAY + 3 * HOUR, 'them', 'Good morning,\n\nour legal team has one change in section 4. The new text is in the shared folder. Can you confirm it this week?\n\nTheo'],
      ],
    }),
    // WhatsApp on the Mac: a person, a group
    conversation(nowMs, {
      id: 'comm_elif',
      workspace: 'ws-alpha',
      channel: 'WhatsApp',
      contact: 'Elif Aksoy',
      waiting: true,
      conversationKey: 'whatsapp-mac:900000000001@s.whatsapp.net',
      rows: [
        [1 * DAY + 2 * HOUR, 'me', 'The shelves arrive on Monday between nine and twelve.'],
        [1 * DAY + 1 * HOUR, 'them', '[Photo] The room before the move'],
        [5 * HOUR + 30 * MINUTE, 'them', '[Document]'],
        [5 * HOUR + 29 * MINUTE, 'them', 'That is the floor plan. It is also here: https://files.northwind.example/plans/2026/12/ground-floor-with-all-measurements-final-version.pdf'],
        [5 * HOUR + 20 * MINUTE, 'them', 'Do the shelves fit left of the door?'],
      ],
    }),
    conversation(nowMs, {
      id: 'comm_group',
      workspace: 'ws-beta',
      channel: 'WhatsApp',
      contact: 'Harbor office move',
      waiting: true,
      conversationKey: 'whatsapp-mac:900000000002-1700000000@g.us',
      rows: [
        [9 * HOUR, 'Lina Berg', 'The van is booked for Saturday at eight.'],
        [8 * HOUR + 50 * MINUTE, 'Theo Marchetti', 'Who has the keys for the back door?'],
        [8 * HOUR + 40 * MINUTE, 'Lina Berg', 'I thought the studio has them. Is that right?'],
      ],
    }),
    // A draft with no earlier conversation
    draft(nowMs, {
      id: 'draft_jonas',
      workspace: 'ws-beta',
      channel: 'Email',
      contact: 'Jonas Weber',
      subject: 'Invoice 1042',
      threadId: 'thread-e2e-5',
      agoMs: 95 * MINUTE,
      text: 'Hi Jonas, the invoice export is fixed. You can download last month again from the billing page. Tell me if one amount still looks wrong.',
    }),
    // The other side has the next move
    conversation(nowMs, {
      id: 'comm_kofi',
      workspace: 'ws-beta',
      channel: 'Email',
      contact: 'Kofi Mensah',
      subject: 'Photos for the website',
      rows: [
        [3 * DAY, 'them', 'Which size do you need for the photos?'],
        [2 * DAY + 22 * HOUR, 'me', 'At least 2400 pixels wide, please. Ten photos are enough.'],
      ],
    }),
    conversation(nowMs, {
      id: 'comm_priya',
      workspace: 'ws-alpha',
      channel: 'Missive',
      contact: 'Priya Raman',
      subject: 'Refund for order 5521',
      waiting: true,
      rows: [
        [1 * DAY + 8 * HOUR, 'them', 'My order arrived twice. How do I send one back?', { external: true }],
        [1 * DAY + 7 * HOUR, 'Lina Berg', 'I checked it. Both parcels left on Monday.', { external: false }],
        [1 * DAY + 6 * HOUR, 'me', 'Sorry about that. I am sending you a return label today.', { external: true }],
        [7 * HOUR, 'them', 'The label did not arrive yet. Can you send it again?', { external: true }],
      ],
    }),
    // Nothing to do
    conversation(nowMs, {
      id: 'comm_parcel',
      workspace: 'ws-alpha',
      channel: 'Email',
      contact: 'Parcel notices',
      subject: 'Your parcel is on its way',
      waitReason: 'automated',
      direction: 'inbound',
      rows: [[11 * HOUR, 'them', 'Your parcel is on its way and arrives tomorrow. This is an automated message, please do not reply.']],
    }),
    conversation(nowMs, {
      id: 'comm_ines',
      workspace: 'ws-beta',
      channel: 'WhatsApp',
      contact: 'Ines Duarte',
      waitReason: 'acknowledged',
      direction: 'inbound',
      rows: [
        [1 * DAY + 9 * HOUR, 'them', 'Can you resend the floor plan?'],
        [1 * DAY + 8 * HOUR, 'me', 'Sent it again just now.'],
        [1 * DAY + 8 * HOUR - 3 * MINUTE, 'them', 'Got it, thanks!'],
      ],
    }),
    conversation(nowMs, {
      id: 'comm_long_name',
      workspace: 'ws-beta',
      channel: 'Email',
      contact: 'Bartholomew Featherstonehaugh-Cholmondeley van der Westhuizen',
      subject: 'Question about the accessibility statement of the new website for the northern region',
      waiting: true,
      rows: [
        [4 * DAY + 2 * HOUR, 'them', 'Dear team, who signs the accessibility statement for the northern region?'],
      ],
    }),
  ];
}

const FIRST = ['Ada', 'Bruno', 'Chiara', 'Dmitri', 'Esra', 'Farid', 'Greta', 'Hugo', 'Ivana', 'Joao', 'Keiko', 'Luca', 'Marta', 'Nils', 'Olga', 'Pablo', 'Quinn', 'Rosa', 'Sven', 'Tara'];
const LAST = ['Andersen', 'Bauer', 'Castro', 'Dietrich', 'Eriksen', 'Ferrari', 'Gomes', 'Haddad', 'Ito', 'Jansen', 'Kowalski', 'Lindgren', 'Moreau', 'Novak', 'Okafor'];
const LINES = [
  'Can you send me the latest version?',
  'We need the new date by Friday.',
  'The second invoice has the wrong address.',
  'Who should I ask about the training?',
  'Is the meeting still at three?',
];

/** Up to 300 people with a short conversation each. Every third one waits. */
export function manyPeople(nowMs, count) {
  return Array.from({ length: count }, (_, i) => {
    const contact = `${FIRST[i % FIRST.length]} ${LAST[Math.floor(i / FIRST.length) % LAST.length]}`;
    const agoMs = (i + 1) * 17 * MINUTE;
    const waiting = i % 3 === 0;
    return conversation(nowMs, {
      id: `comm_many_${i}`,
      workspace: i % 2 === 0 ? 'ws-alpha' : 'ws-beta',
      channel: ['WhatsApp', 'Email', 'Slack', 'Missive'][i % 4],
      contact,
      waiting,
      rows: waiting
        ? [[agoMs + HOUR, 'me', 'Tell me if you need anything else.'], [agoMs, 'them', LINES[i % LINES.length]]]
        : [[agoMs + HOUR, 'them', LINES[i % LINES.length]], [agoMs, 'me', 'I sent it just now.']],
    });
  });
}

/** One conversation of `count` messages over many days, the newest from the person. */
export function longConversation(nowMs, count) {
  const rows = Array.from({ length: count }, (_, i) => {
    const agoMs = (count - i) * 47 * MINUTE;
    const who = i === count - 1 || i % 3 === 0 ? 'them' : 'me';
    const text = i === count - 1 ? 'Which of the two dates do you prefer?' : `Message ${i + 1}. ${LINES[i % LINES.length]}`;
    return [agoMs, who, text];
  });
  return conversation(nowMs, {
    id: 'comm_long',
    workspace: 'ws-alpha',
    channel: 'WhatsApp',
    contact: 'Lina Berg',
    waiting: true,
    rows,
  });
}

/** What the panel's endpoint answers for a person, in the contract's shape. Keyed by name. */
export function aboutAnswers(nowMs) {
  const ago = (ms) => new Date(nowMs - ms).toISOString();
  const ahead = (ms) => new Date(nowMs + ms).toISOString();
  const none = { facts: [], waitingOnYou: [], waitingOnThem: [], draft: null, calls: { next: null, last: null }, work: [], summary: null };
  return {
    'Dana Reyes': {
      ...none,
      status: { line: 'Dana asked for a new launch date. She has no answer yet.', since: ago(3 * HOUR + 12 * MINUTE), tone: 'attention' },
      facts: [
        { label: 'Works at', value: 'Northwind' },
        { label: 'Email', value: 'dana@northwind.example', href: 'mailto:dana@northwind.example' },
        { label: 'First contact', value: '12 Nov' },
        { label: 'Usual answer time', value: 'About 4 hours', tone: 'attention' },
      ],
      waitingOnYou: [
        { id: 'p1', text: 'The export button is missing on the invoices page.', at: ago(3 * HOUR + 12 * MINUTE), itemId: 'comm_dana_whatsapp', messageId: 'comm_dana_whatsapp-m8' },
        { id: 'p2', text: 'Can the launch move to Thursday?', at: ago(3 * HOUR + 11 * MINUTE), itemId: 'comm_dana_whatsapp', messageId: 'comm_dana_whatsapp-m9' },
      ],
      waitingOnThem: [
        { id: 'p3', text: 'The final logo files.', at: ago(5 * DAY + 20 * HOUR), itemId: 'comm_dana_email', messageId: 'comm_dana_email-m2' },
      ],
      draft: { itemId: 'draft_dana', state: 'Not sent', madeAt: ago(2 * HOUR + 20 * MINUTE), line: 'Moves the launch to Thursday at 10:00.' },
      calls: {
        next: { itemId: null, title: 'Weekly call with Northwind', at: ahead(16 * HOUR), line: null },
        last: { itemId: 'comm_dana_call', title: 'Weekly call with Northwind', at: ago(8 * DAY), line: 'Agreed on the invoice page and the order of the launch.' },
      },
      work: [
        { kind: 'thread', title: 'Launch plan for Northwind', state: 'Waiting on you', link: link('thread-e2e-1'), at: ago(2 * HOUR + 20 * MINUTE) },
        { kind: 'issue', title: 'PAY-42 Export button on invoices', state: 'In review', link: 'https://linear.example.test/issue/PAY-42', at: ago(50 * MINUTE) },
        { kind: 'pull_request', title: '#87 Bring back the export button', state: 'Open', link: 'https://github.com/studio/core/pull/87', at: ago(40 * MINUTE) },
      ],
    },
  };
}
