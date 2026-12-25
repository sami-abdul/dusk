import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import {
  classifyCommsAttention, classifyStoredCommsItem, collectVaultComms, extractLastMessages, type CommsAttention,
} from '../collectors/comms.js';
import { loadConfig } from '../config.js';
import { Store } from '../db.js';
import { packTurnQuestions, prepareTurnChat } from '../comms/turn-question.js';
import { checkTurnAnswer } from '../comms/turn-reading.js';
import type { CommsItem, RuntimeConfig } from '../types.js';

const budget = '**Client A**: Can you approve the budget?';
const po = '**Client A**: Can you approve the PO?';
const demo = '**Client A**: When is the demo?';
const otherDemo = '**Client B**: When is the demo?';
const thanks = '**Client A**: Thanks!';
const approval = 'The budget is approved.';
const schedule = 'The demo starts at 3pm.';
const teammate = (text: string) => `**Teammate**: ${text}`;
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

describe.each([
  { ending: 'without thanks', tail: [] },
  { ending: 'with trailing thanks', tail: [thanks] },
])('Teammate approvals $ending', ({ tail }) => {
  it.each([
    'The budget is approved if the client agrees.',
    'The budget was approved if the client signed off.',
    'The budget would have been approved if the report was ready.',
    'The budget would have been approved.',
    'We will mark the budget approved after review.',
    'We will send the budget once approved.',
    'If the budget is approved, we can proceed.',
    'The budget is approved pending confirmation.',
    'The budget has not been approved yet.',
    'The budget is signed off only if the client agrees.',
    'I have approved the budget only if the client agrees.',
    'The budget is approved, provided the client agrees.',
    'We would have sent it had the PO been approved.',
  ])('keeps the budget request open for "%s"', (reply) => {
    expect(classify(budget, teammate(reply), ...tail)).toEqual(needsReply);
  });

  it.each([
    'The budget was already approved.',
    'The budget was approved after review.',
    'The budget is approved. If the client agrees, we will send the PO.',
    'Approved.',
  ])('accepts a completed approval for "%s"', (reply) => {
    expect(classify(budget, teammate(reply), ...tail)).toEqual(handledByTeam);
  });

  it.each([
    'I had already approved the PO. It will be sent at 5pm.',
    'The PO had already been approved. It will be sent at 5pm.',
    'The PO had  already been approved. It will be sent at 5pm.',
    'The PO had since been approved. It will be sent at 5pm.',
  ])('keeps the completed approval separate from future delivery for "%s"', (reply) => {
    expect(classify(budget, teammate(reply), ...tail)).toEqual(handledByTeam);
    expect(classify(po, teammate(reply), ...tail)).toEqual(handledByTeam);
  });

  it.each([
    'We would have sent it had the PO been approved.',
    'We would have sent it had the PO been signed off.',
    'Had the PO been approved, we would have sent it.',
    'The PO will be sent once finance has approved it.',
  ])('keeps the PO request open for "%s"', (reply) => {
    expect(classify(po, teammate(reply), ...tail)).toEqual(needsReply);
  });
});

describe('Replies across topics', () => {
  it.each([
    `${approval} ${schedule}`,
    `${schedule} ${approval}`,
    `Approved. ${schedule}`,
    `${schedule} Approved.`,
  ])('matches both answers in one message in either order for "%s"', (reply) => {
    expect(classify(budget, otherDemo, teammate(reply))).toEqual(handledByTeam);
    expect(classify(budget, otherDemo, teammate(reply), thanks)).toEqual(handledByTeam);
    expect(classify(budget, demo, operator(reply))).toEqual(operatorReplied);
  });

  it.each([
    [budget, demo, operator(schedule)],
    [demo, budget, operator(approval)],
    [demo, budget, teammate(approval)],
    [budget, otherDemo, teammate(schedule)],
    [budget, otherDemo, '**Client B**: Never mind the demo.'],
    [budget, otherDemo, teammate(`The budget is approved if the client agrees. ${schedule}`)],
    [budget, otherDemo, teammate(`${schedule} The budget is approved pending confirmation.`)],
    [budget, otherDemo, teammate(`${approval} The demo time is unknown.`)],
    [budget, otherDemo, teammate(`${approval} The demo is not scheduled.`)],
    [budget, otherDemo, teammate(`${approval} ${schedule} Operator, can you confirm?`)],
    [budget, demo, operator(`${schedule} Thanks!`)],
    [budget, demo, operator(`${schedule} The demo is on Friday.`)],
  ])('keeps an unanswered topic open after %s, %s and %s', (...lines) => {
    expect(classify(...lines)).toEqual(needsReply);
    expect(classify(...lines, thanks)).toEqual(needsReply);
  });

  it.each([[budget, demo], [demo, budget]])('keeps %s and %s separate across repeated direct replies', (first, second) => {
    const partial = [first, second, operator(schedule), operator('The demo will be on Friday.')];
    expect(classify(...partial)).toEqual(needsReply);
    expect(classify(...partial, thanks)).toEqual(needsReply);
    expect(classify(...partial, operator(approval))).toEqual(operatorReplied);
  });

  it.each(['Thanks!', 'Thank you very much!'])('preserves a team answer before another sender says "%s"', (text) => {
    expect(classify(demo, teammate(schedule), `**Client B**: ${text}`)).toEqual(handledByTeam);
  });

  it('does not apply an ambiguous approval to both requests', () => {
    const invoice = '**Client B**: Can you approve the invoice?';
    expect(classify(budget, invoice, teammate('The budget is approved. Approved.'))).toEqual(needsReply);
  });

  it('does not count thanks alone as a reply', () => {
    expect(classify(demo, thanks)).toEqual(needsReply);
  });

  it('matches separate team answers out of order before thanks', () => {
    expect(classify(budget, otherDemo, teammate(schedule), teammate(approval), thanks)).toEqual(handledByTeam);
  });
});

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

describe.each(['WhatsApp', 'Missive'] as const)('%s budget decisions and scheduling', (channel) => {
  const client: Turn = ['Client A', 'Can you approve the budget?'];
  const addressed: Turn = ['Team North', approvalQuestion];

  it.each([
    'Yes, 14:00 works for me.',
    'The budget meeting is confirmed for Monday.',
    'The budget meeting is approved for Monday.',
    'I approve the budget review call.',
    'The budget call is confirmed.',
    'The budget review call is confirmed for 14:00.',
    'Yes, Monday works.',
    'Yes, Tuesday at 3pm works for me.',
    'Confirmed for 14:00.',
    'The budget sync is set for Thursday.',
    'Monday is fine, and I approve the invoice.',
    'The budget meeting is confirmed for Monday, and I approve the invoice.',
    'The budget call is confirmed and the invoice is approved.',
    'Monday is fine, and I approve the budget if finance agrees.',
  ])('keeps the budget open after "%s"', (text) => {
    for (const ask of [client, addressed]) {
      expect(classifyTurns(channel, ask, ['Operator', text])).toEqual(needsReply);
      expect(classifyTurns(channel, ask, ['Teammate', text])).toEqual(needsReply);
    }
  });

  it.each([
    'Monday is fine, and I approve the budget too.',
    '14:00 works, and the budget is approved.',
    'Budget approved, see you Monday.',
    'Budget approved, see you tomorrow.',
    'The budget was approved at the meeting.',
    'The budget meeting is confirmed for Monday, and I approve the budget too.',
  ])('accepts an explicit budget decision in "%s" from the right person', (text) => {
    expect(classifyTurns(channel, client, ['Operator', text])).toEqual(operatorReplied);
    expect(classifyTurns(channel, addressed, ['Operator', text])).toEqual(operatorReplied);
    expect(classifyTurns(channel, client, ['Teammate', text])).toEqual(handledByTeam);
    expect(classifyTurns(channel, addressed, ['Teammate', text])).toEqual(needsReply);
  });

  it('accepts a clock time for a scheduling question', () => {
    expect(classifyTurns(channel, ['Client A', demoQuestion], ['Teammate', '14:00.'])).toEqual(handledByTeam);
  });
});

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

describe.each(['WhatsApp', 'Missive'] as const)('%s questions from one sender', (channel) => {
  describe.each([
    { layout: 'one message, budget first', questions: [`${approvalQuestion} ${demoQuestion}`] },
    { layout: 'one message, demo first', questions: [`${demoQuestion} ${approvalQuestion}`] },
    { layout: 'two messages, budget first', questions: [approvalQuestion, demoQuestion] },
    { layout: 'two messages, demo first', questions: [demoQuestion, approvalQuestion] },
  ])('$layout', ({ questions }) => {
    const asks = questions.map((text): Turn => ['Client A', text]);
    const classifyAnswers = (...replies: Turn[]) => classifyTurns(channel, ...asks, ...replies);
    const acknowledgment: Turn = ['Client A', 'Thanks!'];

    it.each([
      ['Teammate', approval, schedule],
      ['Teammate', schedule, approval],
      ['Operator', approval, schedule],
      ['Operator', schedule, approval],
    ])('tracks both questions when %s answers "%s" first', (sender, first, second) => {
      const partial: Turn = [sender, first];
      const remaining: Turn = [sender, second];
      const complete = sender === 'Operator' ? operatorReplied : handledByTeam;
      expect(classifyAnswers(partial)).toEqual(needsReply);
      expect(classifyAnswers(partial, acknowledgment)).toEqual(needsReply);
      expect(classifyAnswers(partial, partial)).toEqual(needsReply);
      expect(classifyAnswers(partial, remaining)).toEqual(complete);
      expect(classifyAnswers(partial, acknowledgment, remaining)).toEqual(complete);
      expect(classifyAnswers([sender, `${first} ${second}`])).toEqual(complete);
      if (sender === 'Teammate') {
        expect(classifyAnswers(partial, remaining, acknowledgment)).toEqual(handledByTeam);
      }
    });
  });
});

describe.each(['WhatsApp', 'Missive'] as const)('%s one-to-one replies', (channel) => {
  const spend = 'Can we spend on ads?';
  const launch = 'Can we launch on Thursday?';
  const move = 'Can we move it to Tuesday?';
  const contract = 'Can you send the contract?';
  const send = 'Can you resend the invoice?';
  const recording = 'Where is the rehearsal recording?';
  const check = (question: string, answer: string, expected: CommsAttention) => {
    const turns: Turn[] = [['Client A', question], ['Operator', answer]];
    expect(classifyTurns(channel, ...turns)).toEqual(expected);
    expect(classifyTurns(channel, ...turns, ['Client A', 'Thanks!']))
      .toEqual(expected === operatorReplied ? acknowledged : expected);
  };

  it.each([
    [spend, 'Sure thing'],
    [spend, 'Yes but cap it at $300'],
    [spend, 'Go ahead, just keep it under $300'],
    [spend, 'Sounds good, go for it'],
    [spend, 'Fine by me'],
    [spend, 'All good from my side.'],
    [spend, 'Yes, up to $300.'],
    [spend, 'Yes, but only $300.'],
    [spend, 'Yes 👍'],
    [spend, 'Sure, sounds good.'],
    [spend, 'Yes, that works.'],
    [spend, "I'm happy with that."],
    [spend, 'Go ahead with the ads.'],
    [spend, 'Yep, do it.'],
    [spend, 'No problem.'],
    [spend, 'Absolutely.'],
    [spend, 'Go right ahead.'],
    [spend, 'No, hold off.'],
    [spend, "No, that's too much."],
    [launch, "Looks good to me, let's do Thursday"],
    [launch, 'Thursday works for me.'],
    [launch, 'Yes, tomorrow works better.'],
    [launch, "Let's do it."],
    [launch, 'That sounds good to me.'],
    [launch, 'You have the green light.'],
    [launch, 'Yes, please go ahead.'],
    ['Can I take this one?', 'All yours'],
    [send, 'On it, sending now'],
    [send, 'Sending now.'],
    [send, 'Will do.'],
    [send, "I'll send it now."],
    [send, 'See attached.'],
    [send, 'Sent via email just now.'],
    [send, 'Just emailed it to you.'],
    [send, 'Sent it again just now.'],
    [send, "It's in your inbox."],
    [send, 'Here you go.'],
    [recording, 'In the shared folder.'],
    [recording, 'I put it in the drive.'],
    [demoQuestion, "Let's do Thursday afternoon."],
    [demoQuestion, 'Tomorrow at noon.'],
    [demoQuestion, 'Tomorrow.'],
    [demoQuestion, 'Tomorrow at three.'],
    [demoQuestion, 'Early next week.'],
    [demoQuestion, "Let's plan for 10."],
    [demoQuestion, 'Half past ten.'],
  ])('accepts the direct answer to "%s" in "%s"', (question, answer) => {
    check(question, answer, operatorReplied);
  });

  it.each([
    [contract, 'On your desk'],
    [contract, 'Already in the shared folder.'],
    [contract, 'Just went out.'],
    [contract, 'Sent across'],
    [contract, 'Sent earlier this morning.'],
    [contract, 'Sent separately.'],
    [contract, 'Sent through the portal.'],
    [contract, 'Sent yesterday.'],
    [contract, 'Emailed to your work address.'],
    [contract, 'I sent a PDF to your assistant.'],
    [contract, 'Shared in the client folder.'],
    [contract, 'Check your messages.'],
    [contract, 'You should see an attachment.'],
    [contract, 'Sent by text. Did you get it?'],
    [send, 'Dropped a copy in your inbox.'],
    [recording, 'The link is in the shared folder.'],
    [recording, 'You can find a copy under Downloads.'],
    [demoQuestion, 'In ten minutes.'],
    [demoQuestion, 'Right after lunch.'],
    [demoQuestion, "We're booked for 10."],
    [move, 'All set for Tuesday.'],
    [move, 'Tuesday is perfect.'],
    [move, 'Fine with me, same time.'],
    [move, 'That suits me.'],
    [move, 'We can make that work.'],
    [move, 'Moved it to Tuesday.'],
    [move, 'See you at three.'],
    [move, 'Yes, I’ll see you on Tuesday.'],
    [move, 'Tomorrow would be better.'],
    [move, 'After lunch is fine.'],
    ['Are we still on for Friday?', 'Yes, we’re on for tomorrow.'],
    ['Are we still on for Friday?', 'All set for tomorrow.'],
    [spend, 'Yes, keep the daily cap at $300.'],
    [spend, 'No, keep it below $300.'],
    [spend, 'Go ahead, I’m happy with this.'],
    [spend, 'Happy with that.'],
    [spend, 'Let’s hold off for now.'],
  ])('accepts "%s" followed by the direct reply "%s"', (question, answer) => {
    check(question, answer, operatorReplied);
  });

  it.each([
    [spend, "I'll check tomorrow."],
    [spend, 'Not yet.'],
    [spend, 'Sure, if finance signs off.'],
    [spend, 'Go ahead once finance signs off.'],
    [spend, 'Yes, but only after review.'],
    [spend, 'Yes, the invoice is approved.'],
    [spend, 'Yes, please approve it.'],
    [spend, 'Yes, but I will approve it later.'],
    [launch, 'Yes, but I will check tomorrow.'],
    [spend, 'Can you send the quote?'],
    [spend, 'Yes, see you then.'],
    [spend, 'Thanks!'],
    [contract, 'Which version should I send?'],
    [contract, 'Thanks. Where should I send it?'],
    [contract, 'I sent the invoice by text.'],
    [contract, 'I sent you the invoice.'],
    [contract, 'Let me look for it.'],
    [contract, 'I’ll get back to you.'],
    [contract, 'I will get that to you later.'],
    [contract, 'If finance signs off, I can send the contract.'],
    [demoQuestion, 'I’m waiting for confirmation.'],
    [move, 'I need to check my calendar.'],
    [move, 'I’ll let you know.'],
    [move, 'Only if the client agrees.'],
    [move, 'What time works for you?'],
    ['Are we still on for Friday?', 'Let me confirm with everyone.'],
    ['Are we still on for Friday?', 'Sure, if the client confirms.'],
    [approvalQuestion, 'Yes, I’ll look at it later.'],
    [send, "I'll check tomorrow."],
    [send, 'Not yet.'],
    [recording, 'Let me check.'],
    [recording, "I'll find out."],
    [recording, 'The invoice was paid.'],
    [demoQuestion, 'Thanks.'],
    [demoQuestion, 'The invoice is paid.'],
    [demoQuestion, 'The office picnic is next Friday.'],
  ])('keeps "%s" open after "%s"', (question, answer) => {
    check(question, answer, needsReply);
  });

  it('keeps a detail question open when the other answer is repeated', () => {
    const answer: Turn = ['Operator', 'The recording is in the folder.'];
    const turns: Turn[] = [['Client A', 'Who is on call?'], ['Client A', recording], answer, answer];
    expect(classifyTurns(channel, ...turns)).toEqual(needsReply);
  });
});

describe.each(['WhatsApp', 'Missive'] as const)('%s short operator updates', (channel) => {
  const send = 'Can you send the contract?';
  const check = (ask: string, reply: string, expected: CommsAttention) => {
    const discussion: Turn = ['Client B', 'The quotes are in.'];
    for (const context of [[], [discussion]]) {
      const turns: Turn[] = [['Client A', ask], ...context, ['Operator', reply]];
      expect(classifyTurns(channel, ...turns)).toEqual(expected);
      expect(classifyTurns(channel, ...turns, ['Client A', 'Thanks!']))
        .toEqual(expected === operatorReplied ? acknowledged : expected);
    }
  };

  it.each([
    'Attached', 'Sent', 'Emailed', 'Shared', 'Uploaded', 'Forwarded', 'Just sent', 'Just shared',
    'Here it is', 'Here you go', 'See attached.', 'On it', 'Done', 'I’ve attached it.', 'Sent via email.',
    'Sent by text', 'Just emailed you a copy', 'Sent it over', 'Shared in Drive',
  ])('accepts "%s" for a single contract request in direct and group chats', (reply) => {
    check(send, reply, operatorReplied);
  });

  it.each([
    ['Are we still on for Friday?', 'Yes, see you then'],
    ['Are we still on for Friday?', 'Yes, we are on for Friday'],
    ['Are we still on for Friday?', 'All set for Friday'],
    ['Can we move it to Tuesday?', 'Works for me, see you Tuesday'],
    ['Can we move it to Tuesday?', 'Yep, see you then!'],
  ])('confirms "%s" with "%s" in direct and group chats', (ask, reply) => {
    check(ask, reply, operatorReplied);
  });

  it('keeps a scheduling acknowledgment scoped to a proposed date', () => {
    check(approvalQuestion, 'Yes, see you then', needsReply);
    check(demoQuestion, 'Yes, see you then', needsReply);
    check('Are we still on for Friday?', 'Thanks!', needsReply);
  });

  it.each([
    ['Are we still on for Friday?', 'Yes, see you then', approvalQuestion, approval],
    [send, 'Just emailed you a copy', approvalQuestion, approval],
    [send, 'Sent by text', 'Where is the recording?', 'The recording is in the folder.'],
  ])('matches "%s" with "%s" while another request stays open', (ask, answer, other, remaining) => {
    for (const sender of ['Client A', 'Client B']) {
      const first: Turn = ['Client A', ask];
      const second: Turn = [sender, other];
      const reply: Turn = ['Operator', answer];
      for (const requests of [[first, second], [second, first]]) {
        expect(classifyTurns(channel, ...requests, reply)).toEqual(needsReply);
        expect(classifyTurns(channel, ...requests, reply, reply)).toEqual(needsReply);
        expect(classifyTurns(channel, ...requests, reply, ['Operator', remaining])).toEqual(operatorReplied);
      }
    }
  });

  it.each([
    ['Can you pay the invoice?', 'Paid'],
    ['Can you message the reviewer?', 'Messaged'],
    ['Can you call the supplier?', 'Called'],
    ['Can you schedule the demo?', 'Scheduled'],
    ['Can you book the venue?', 'Booked'],
    ['Can you deploy the release?', 'Deployed'],
    ['Can you fix the export?', 'Fixed'],
    ['Can you merge the patch?', 'Merged'],
    ['Can you add a column?', 'Added'],
    ['Can you create a ticket?', 'Created'],
    ['Can you remove the duplicate?', 'Removed'],
    ['Can you delete the draft?', 'Deleted'],
    ['Can you save the document?', 'Saved'],
    ['Can you post the notice?', 'Posted'],
    ['Can you reply to the supplier?', 'Replied'],
    ['Can you answer the query?', 'Answered'],
    ['Can you provide a receipt?', 'Provided'],
    ['Can you include the appendix?', 'Included'],
    ['Can you update the spreadsheet?', 'Updated'],
    ['Can you complete the form?', 'Completed'],
    ['Can you finish the report?', 'Finished'],
  ])('resolves "%s" with "%s" in direct and group chats', (ask, reply) => {
    check(ask, reply, operatorReplied);
  });

  it.each([
    'Will send in 5 mins', 'Will send it in 5 mins.', 'Will send the contract in 5 mins.', 'Will send.',
    "I'll send it later.", 'It will be attached.', 'Not attached.', 'Not uploaded yet.', 'Not shared.',
    'I have not emailed it.', 'I did not send it.', 'Not forwarded.', 'The invoice is attached.',
    'I uploaded the invoice.', 'Attached invoice.', 'Here is the invoice.',
  ])('keeps the contract request open after "%s" in direct and group chats', (reply) => {
    check(send, reply, needsReply);
  });

  it.each([
    ['Can you pay the invoice?', 'I’ll pay it later.'],
    ['Can you book the venue?', 'Will book it in 5 mins.'],
    ['Can you call the supplier?', 'Will call in 5 mins.'],
  ])('keeps "%s" open for the promise "%s"', (ask, reply) => {
    check(ask, reply, needsReply);
  });

  it('does not use an attachment as a decision or a time', () => {
    check(approvalQuestion, 'Uploaded.', needsReply);
    check(demoQuestion, 'Attached.', needsReply);
  });
});

describe.each(['WhatsApp', 'Missive'] as const)('%s withdrawals', (channel) => {
  describe.each(['Client A', 'Teammate'])('%s as requester', (sender) => {
    const ask: Turn = [sender, approvalQuestion];
    const recording: Turn = [sender, 'Where is the rehearsal recording?'];
    const check = (...turns: Turn[]) => classifyTurns(channel, ...turns);

    it.each([
      'I found it, thanks!', 'Sorted it, thanks!', 'I figured it out.', 'I worked it out.', 'Got it, thanks!',
      'Never mind about the recording, I found it.',
    ])('withdraws the recording question alone for "%s"', (text) => {
      const withdrawal: Turn = [sender, text];
      expect(check(recording, withdrawal)).toEqual(acknowledged);
      expect(check(ask, recording, withdrawal)).toEqual(needsReply);
      expect(check(ask, recording, withdrawal, ['Operator', approval])).toEqual(operatorReplied);
      expect(check(recording, ask, withdrawal, ['Operator', approval])).toEqual(operatorReplied);
      expect(check(ask, recording, withdrawal, ['Operator', 'The recording is in the folder.'])).toEqual(needsReply);
    });

    it('resolves just the most recent of two detail questions', () => {
      const turns: Turn[] = [[sender, demoQuestion], recording, [sender, 'I found it.']];
      expect(check(...turns)).toEqual(needsReply);
      expect(check(...turns, ['Operator', schedule])).toEqual(operatorReplied);
    });

    it('does not interpret a missing item as a withdrawal', () => {
      expect(check(recording, [sender, 'I have not got it.'])).toEqual(needsReply);
      expect(check(recording, [sender, 'I have not found it.'])).toEqual(needsReply);
    });

    it.each([
      'Never mind, sorted it. No reply needed.', 'Never mind, I found it.',
      'Never mind, sorted both. No reply needed.', 'No action required, this is resolved.',
      'No response needed.', 'No need to reply, I worked it out.', 'Please disregard.',
      'Sorted both.', 'Sorted all.', 'All sorted.',
    ])('withdraws both questions for "%s"', (text) => {
      expect(check(ask, recording, [sender, text])).toEqual(acknowledged);
      expect(check(ask, recording, ['Client B', text])).toEqual(needsReply);
    });
  });
});

describe.each(['WhatsApp', 'Missive'] as const)('%s group decisions', (channel) => {
  const spending: Turn = ['Client A', 'Can we spend $500 on ads?'];
  const discussion: Turn = ['Client B', 'The quotes are in.'];
  const request: Turn = ['Client A', approvalQuestion];
  const timing: Turn = ['Client B', demoQuestion];
  const combined: Turn = ['Client A', `${approvalQuestion} ${demoQuestion}`];
  const budgetRequest: Turn = ['Client D', 'Can you approve the budget?'];
  const acknowledgment: Turn = ['Client A', 'Thanks!'];
  const check = (...turns: Turn[]) => classifyTurns(channel, ...turns);
  const expectWithThanks = (expected: CommsAttention, ...turns: Turn[]) => {
    expect(check(...turns)).toEqual(expected);
    expect(check(...turns, acknowledgment)).toEqual(expected.waitReason === 'operator_replied' ? acknowledged : expected);
  };

  it.each([
    'Never mind, sorted both. No reply needed.', 'Sorted both.', 'Sorted all.',
    'No reply needed.', 'All sorted.', 'Never mind.',
  ])('withdraws only the sender’s own questions for "%s"', (text) => {
    const withdrawal: Turn = ['Client A', text];
    expectWithThanks(acknowledged, combined, withdrawal);
    expectWithThanks(acknowledged, request, ['Client A', demoQuestion], withdrawal);
    expectWithThanks(needsReply, combined, ['Client B', text]);
    expectWithThanks(needsReply, budgetRequest, combined, withdrawal);
    expectWithThanks(operatorReplied, budgetRequest, combined, withdrawal, ['Operator', approval]);
  });

  it('withdraws only the named topic even for questions in a single message', () => {
    const withdrawal: Turn = ['Client A', 'Never mind the demo.'];
    expectWithThanks(needsReply, combined, withdrawal);
    expectWithThanks(needsReply, combined, withdrawal, ['Teammate', schedule]);
    expectWithThanks(handledByTeam, combined, withdrawal, ['Teammate', approval]);
  });

  describe.each([
    { sender: 'Operator', resolved: operatorReplied },
    { sender: 'Teammate', resolved: handledByTeam },
  ])('$sender replies', ({ sender, resolved }) => {
    const reply = (text: string): Turn => [sender, text];

    it('leaves an unrelated ask open when a reply names a different subject', () => {
      const demoRequest: Turn = ['Client A', 'When is the demo?'];
      const invoice: Turn = ['Client C', 'The invoice is attached.'];
      expectWithThanks(needsReply, demoRequest, discussion, reply('I have paid the invoice.'));
      expectWithThanks(needsReply, budgetRequest, invoice, reply('The invoice is approved.'));
      expectWithThanks(needsReply, budgetRequest, discussion, reply('The quote is approved.'));
      expectWithThanks(needsReply, budgetRequest, reply('The invoice is approved.'));
      expectWithThanks(resolved, budgetRequest, discussion, reply('Yes.'));
      expectWithThanks(resolved, budgetRequest, invoice, reply(approval));
    });

    it('distinguishes different qualifiers on a shared topic', () => {
      const hardware: Turn = ['Client A', 'Can you approve the hardware budget?'];
      expectWithThanks(needsReply, hardware, reply('The travel budget is approved.'));
      expectWithThanks(resolved, hardware, reply('The hardware budget is approved.'));
      expectWithThanks(resolved, hardware, reply(approval));
    });

    it.each([
      'If finance signs off, the budget is approved.',
      'When finance signs off, the budget is approved.',
      'Whenever finance signs off, the budget is approved.',
      'After review, the budget is approved.',
      'Until finance signs off, the budget is approved.',
      'Before we proceed, the budget is approved.',
      'The budget is approved, but only if the client agrees.',
    ])('keeps an approval conditional across a comma in "%s"', (text) => {
      expectWithThanks(needsReply, budgetRequest, reply(text));
    });

    it.each([
      'The budget is approved only after finance signs off.',
      'The budget is approved as soon as finance signs off.',
      'The budget is approved only when finance signs off.',
      'The budget is approved only once finance signs off.',
      'The budget is approved, but not until finance signs off.',
      'The budget is approved after finance signs off.',
      'The budget is approved after we receive confirmation.',
      'The budget is approved after accounting checks the figures.',
      'The budget is approved after payment goes through.',
      'The budget is signed off, but only after review.',
    ])('waits for the outstanding condition in "%s"', (text) => {
      expectWithThanks(needsReply, budgetRequest, reply(text));
      expectWithThanks(resolved, budgetRequest, reply(text), reply(approval));
    });

    it('distinguishes a confirmed approval from a hypothetical one', () => {
      const purchaseOrder: Turn = ['Client D', 'Can you approve the PO?'];
      expectWithThanks(needsReply, purchaseOrder, reply('We would have sent it had the PO been approved.'));
      expectWithThanks(resolved, budgetRequest, reply('The budget was already approved.'));
      expectWithThanks(resolved, budgetRequest, reply('The budget was approved after review.'));
      expectWithThanks(resolved, budgetRequest, reply('The budget was approved after a review.'));
      expectWithThanks(resolved, budgetRequest, reply('The budget was approved after the finance review.'));
      expectWithThanks(resolved, budgetRequest, reply('The budget was approved after two revisions.'));
      expectWithThanks(resolved, budgetRequest, reply('The budget was approved after finance signed off.'));
      expectWithThanks(resolved, budgetRequest, reply('The budget is approved. If the client agrees, we will send the PO.'));
      expectWithThanks(resolved, budgetRequest, reply('Approved.'));
      for (const text of [
        'I had already approved the PO.', 'The PO had already been approved.',
        'The PO had  already been approved.', 'The PO had since been approved.',
      ]) {
        expectWithThanks(resolved, purchaseOrder, reply(`${text} It will be sent at 5pm.`));
      }
    });

    it.each([
      'Can you approve the budget, and when is the demo?',
      'Can you approve the budget and when is the demo?',
      'When is the demo and can you approve the budget?',
    ])('requires an answer to both parts of "%s"', (text) => {
      const questions: Turn = ['Client A', text];
      expectWithThanks(needsReply, questions, reply(approval));
      expectWithThanks(needsReply, questions, reply(schedule));
      expectWithThanks(resolved, questions, reply(approval), reply(schedule));
      expectWithThanks(resolved, questions, reply(schedule), reply(approval));
    });

    it.each([
      'Both approved.', 'Both are approved.', 'Approved all', 'Yes to both.', 'Sure, both.',
      'Yes, both.', 'Sure to both.', 'Go ahead with both.', 'Yes to all.', 'Yes, please proceed with both.',
    ])('applies "%s" only to decisions and leaves details open', (text) => {
      const timeline: Turn = ['Client B', 'Can you approve the timeline?'];
      const who: Turn = ['Client A', 'Who is on call?'];
      const where: Turn = ['Client A', 'Where is the recording?'];
      expectWithThanks(needsReply, who, where, reply(text));
      expectWithThanks(needsReply, who, where, reply(text), reply('The recording is in the folder.'));
      expectWithThanks(needsReply, ['Client A', 'Which branch should I deploy? How do I roll back?'], reply(text));
      expectWithThanks(needsReply, ['Client A', 'What is the price?'], timing, reply(text));
      expectWithThanks(needsReply, budgetRequest, timing, reply(text));
      expectWithThanks(needsReply, combined, discussion, reply(text));
      expectWithThanks(needsReply, budgetRequest, where, reply(text));
      expectWithThanks(needsReply, who, reply(text));
      expectWithThanks(resolved, budgetRequest, timeline, reply(text));
      expectWithThanks(resolved, budgetRequest, timing, reply(text), reply(schedule));
    });

    it.each([
      'Both approved, except the invoice.', 'Both approved but not the invoice.',
      'All approved apart from the invoice.', 'Yes to both, other than the invoice.',
      'Both approved, not the invoice.', 'The budget is approved, not the invoice.',
    ])('leaves the excluded invoice pending after "%s"', (text) => {
      const invoice: Turn = ['Client B', 'Can you approve the invoice?'];
      expectWithThanks(needsReply, budgetRequest, invoice, reply(text));
      expectWithThanks(needsReply, budgetRequest, invoice, reply(text), reply(approval));
      expectWithThanks(needsReply, invoice, budgetRequest, reply(text), reply(approval));
      expectWithThanks(resolved, budgetRequest, invoice, reply(text), reply('The invoice is approved.'));
    });

    it.each([
      'Can you approve the budget and the invoice?',
      'Can you approve the invoice and budget?',
      'Can you approve the budget? Can you approve the invoice?',
    ])('keeps the invoice separate when one sender asks "%s"', (text) => {
      const ask: Turn = ['Client A', text];
      const partial = reply('Both approved, except the invoice.');
      const invoice = reply('The invoice is approved.');
      expectWithThanks(needsReply, ask, partial);
      expectWithThanks(needsReply, ask, partial, reply(approval));
      expectWithThanks(resolved, ask, partial, invoice);
      expectWithThanks(resolved, ask, partial, reply(approval), invoice);
      expectWithThanks(resolved, ask, reply('Both approved.'));
    });

    it('distinguishes joint approval from a reply naming just one object', () => {
      const ask: Turn = ['Client A', 'Can you approve the budget and the invoice?'];
      expectWithThanks(resolved, ask, reply('The budget and the invoice are approved.'));
      expectWithThanks(resolved, ask, reply('Sure thing.'));
      expectWithThanks(needsReply, ask, reply(approval));
      expectWithThanks(needsReply, ask, reply('I approve the budget.'));
      expectWithThanks(resolved, ask, reply(approval), reply('The invoice is approved.'));
    });

    it.each([
      ['I am free on Monday.', 'Monday works for me.'],
      ['I am free on Monday.', 'Yes, Monday works for me.'],
      ['I am free on Tuesday at 3pm.', 'Tuesday at 3pm works.'],
    ])('keeps a budget request open across "%s" and "%s"', (availability, answer) => {
      const client: Turn = ['Client B', availability];
      const teamRequest: Turn = ['Team North', approvalQuestion];
      expectWithThanks(needsReply, request, client, reply(answer));
      expectWithThanks(needsReply, teamRequest, client, reply(answer));
      expectWithThanks(needsReply, budgetRequest, reply(answer));
      expectWithThanks(needsReply, spending, client, reply(answer));
      expectWithThanks(resolved, request, client, reply(answer), reply(approval));
      expectWithThanks(operatorReplied, teamRequest, client, reply(answer), ['Operator', approval]);
    });

    it.each([
      'Sure thing', 'Yes but cap it at $300', 'Go ahead, keep it under $300',
      'Yes, but not more than $300.', 'Sure, as long as it is under $300.',
      'Go ahead, just keep it under $300', 'Fine by me', 'Sounds good, go for it',
      'Go ahead and spend it.',
      'Yes, approved.',
      'Sure, go ahead.',
      'Sounds good.',
      'Sure, do it.',
      'Yes, please proceed.',
      'That works for me.',
      'Absolutely, go for it.',
    ])('accepts "%s" for the only open decision in a group', (text) => {
      expectWithThanks(resolved, spending, discussion, reply(text));
      expect(check(discussion, request, reply(text))).toEqual(resolved);
      expect(check(request, timing, reply(schedule), reply(text))).toEqual(resolved);
    });

    it('treats an identical question repeated by a second participant as one decision', () => {
      const repeat: Turn = ['Client B', spending[1]];
      expect(check(spending, repeat, reply('Sounds good.'))).toEqual(resolved);
      expect(check(spending, repeat, ['Client B', 'Never mind.'])).toEqual(needsReply);
      expect(check(spending, ['Client B', 'Can we spend $200 on ads?'], reply('Sounds good.'))).toEqual(needsReply);
    });

    it('distinguishes a request for information from a permission question', () => {
      const details: Turn = ['Client A', 'Which branch should I deploy?'];
      expect(check(details, discussion, reply('Yes.'))).toEqual(needsReply);
      expect(check(details, discussion, reply('Deploy the release branch.'))).toEqual(resolved);
      expect(check(['Client A', 'Can we get the invoice?'], discussion, reply('I sent it.'))).toEqual(resolved);
    });

    it('matches a short affirmative and a named answer in the same reply', () => {
      expect(check(combined, reply(`Sounds good. ${schedule}`))).toEqual(resolved);
      expect(check(combined, reply(`Yes, please proceed. ${schedule}`))).toEqual(resolved);
      expect(check(request, timing, reply(`${schedule} Sure, go ahead.`))).toEqual(resolved);
    });

    it.each([
      'The budget is approved if the client agrees.',
      'The budget is approved pending confirmation.',
      'I will check with the client.',
      'Yes, please proceed if the client agrees.',
      'Yes, but only when finance signs off.',
      'Sure, as long as finance signs off.',
      'Maybe.',
      'No decision yet.',
      'I will approve the budget after review.',
      'The budget is provisionally approved.',
    ])('keeps an unconfirmed decision open for "%s"', (text) => {
      expect(check(request, reply(text), acknowledgment)).toEqual(needsReply);
      expect(check(spending, discussion, reply(text), acknowledgment)).toEqual(needsReply);
      expect(check(discussion, request, reply(text), acknowledgment)).toEqual(needsReply);
      expect(check(combined, reply(text), reply(schedule), acknowledgment)).toEqual(needsReply);
    });

    it('keeps separate decisions open without an explicit answer covering them all', () => {
      const invoice: Turn = ['Client C', 'Can you approve the invoice?'];
      expect(check(request, invoice, reply(approval), acknowledgment)).toEqual(needsReply);
      expect(check(request, invoice, reply('Go ahead with both.'))).toEqual(resolved);
      expect(check(request, invoice, reply('Yes to both if the client agrees.'))).toEqual(needsReply);
      expect(check(request, timing, invoice, reply('Go ahead with both.'))).toEqual(needsReply);
      expectWithThanks(needsReply, request, timing, invoice, reply('Yes to all.'));
      expectWithThanks(resolved, request, timing, invoice, reply('Yes to all.'), reply(schedule));
    });
  });

  it.each([
    'Operator, can you approve the budget today?',
    '@Operator, can you approve the budget today?',
    'The budget needs your approval.',
    'Can you approve the budget?',
  ])('keeps a teammate request for the operator open after a different answer: "%s"', (text) => {
    const direct: Turn = ['Team North', text];
    const client: Turn = ['Client South', 'When is the demo?'];
    const demoReply: Turn = ['Team Blue', 'The demo is at 3pm.'];
    const verdict: Turn = ['Operator', 'I approve the budget'];
    expectWithThanks(needsReply, direct, client, demoReply);
    expectWithThanks(needsReply, direct, client, demoReply, ['Team Blue', approval]);
    expectWithThanks(needsReply, direct, client, demoReply, ['Team Blue', 'Yes.']);
    expectWithThanks(needsReply, direct, client, demoReply, ['Team Blue', 'Yes to all.']);
    expectWithThanks(operatorReplied, direct, client, demoReply, verdict);
    expectWithThanks(handledByTeam, direct, client, verdict, demoReply);
  });

  it('lets another teammate answer routine questions while respecting a direct request', () => {
    const routine: Turn = ['Team North', 'When is the demo?'];
    const directed: Turn = ['Team North', '@Operator, when is the demo?'];
    const reply: Turn = ['Team Blue', schedule];
    expectWithThanks(handledByTeam, routine, reply);
    expectWithThanks(needsReply, directed, reply);
    expectWithThanks(operatorReplied, directed, reply, ['Operator', schedule]);
    expectWithThanks(needsReply, ['Team North', 'Operator, please send the report.'], timing, reply);
    expectWithThanks(needsReply, ['Team North', approvalQuestion], request, ['Team Blue', approval]);
  });

  it('keeps client assent, thanks, and teammate requests separate from answers', () => {
    expect(check(spending, ['Client B', 'Sounds good.'], acknowledgment)).toEqual(needsReply);
    expect(check(request, timing, ['Client C', 'Yes to both.'])).toEqual(needsReply);
    expect(check(request, discussion, ['Teammate', 'Thanks!'])).toEqual(needsReply);
    expect(check(request, discussion, ['Teammate', 'Yes, please approve it.'])).toEqual(needsReply);
    expect(check(timing, ['Teammate', 'Sounds good.'])).toEqual(needsReply);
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
  const answer: Turn = ['Teammate', approval];
  const chatter: Turn = ['Client B', 'Thanks!'];
  const tail = Array<Turn>(45).fill(chatter);

  it.each([
    { status: 'unanswered', replies: [], expected: needsReply },
    { status: 'answered', replies: [answer], expected: handledByTeam },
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

  it('shows only still-open older requests and keeps the most recent turns in order', () => {
    const { write, scan } = fixtureVault(channel);
    const older: Turn = ['Team North', 'Operator, can you approve the budget today?'];
    const other: Turn = ['Client C', 'Where is the recording?'];
    write('group', older, ['Client South', 'When is the demo?'], ['Team Blue', schedule],
      ['Client D', 'Who is on call?'], ['Client D', 'Never mind.'], other, ...tail, ['Client E', 'Thanks!']);
    const [item] = scan();
    expect(item).toMatchObject(needsReply);
    expect(item.messages).toHaveLength(40);
    expect(item.messages!.slice(0, 2).map(({ sender, text }) => [sender, text])).toEqual([older, other]);
    expect(item.messages!.at(-1)).toMatchObject({ sender: 'Client E', id: item.sourceMessageId });
    expect(item.preview).toContain('Team North: Operator, can you approve the budget today?');
    expect(item.preview).toContain('Client C: Where is the recording?');
    expect(item.preview).not.toMatch(/demo|on call|Thanks/);
  });

  it('keeps a compound source message once and previews just its unanswered question', () => {
    const { write, scan } = fixtureVault(channel);
    const combined: Turn = ['Client A', `${approvalQuestion} ${demoQuestion}`];
    write('group', combined, ...tail);
    const [both] = scan();
    expect(both.messages!.filter((message) => message.sender === 'Client A')).toHaveLength(1);
    expect(both.preview).toContain(approvalQuestion);
    expect(both.preview).toContain(demoQuestion);
    write('group', combined, answer, ...tail);
    const [partial] = scan();
    expect(partial.messages![0]).toMatchObject({ sender: combined[0], text: combined[1] });
    expect(partial.preview).toBe(`Client A: ${demoQuestion}`);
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
    expect(classifyStoredCommsItem({ ...item, ...needsReply }, ['Operator'], ['Teammate'])).toEqual(handledByTeam);
  });

  it('keeps an open request and its subsequent resolution behind 45 newer conversations', () => {
    const { write, scan } = fixtureVault(channel);
    const file = write('2026-12-01-group', request);
    for (let i = 0; i < 45; i++) write(`2026-12-02-chat-${i}`, chatter);
    const open = scan().filter((item) => item.state === 'needs_reply');
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ sourceFile: file, ...needsReply });
    write('2026-12-01-group', request, answer);
    expect(scan().find((item) => item.id === open[0].id)).toMatchObject(handledByTeam);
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
  expect(items).toHaveLength(501);
  expect(items.find((item) => item.sourceFile === open)).toMatchObject(needsReply);
  expect(items.find((item) => item.sourceFile === team)).toMatchObject(handledByTeam);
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

    it('keeps budget open when withdrawal scopes to another topic', () => {
      expect(
        classify(ask, `**${author}**: When is the next demo?`, `**${author}**: No reply needed on the demo.`)
      ).toEqual(needsReply);
      expect(classify(ask, `**${author}**: No response needed on the travel itinerary.`)).toEqual(needsReply);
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

describe('Sender-targeted identical asks & follow-up teammate messages (personal-asks.mjs)', () => {
  const own = 'Can you send me my invoice?';
  const personal = 'Could you send me my invite link?';
  const together = 'When is the next team meeting?';

  it('keeps Client West open when teammate or operator answers Client East only, then resolves on Client West answer', () => {
    // Teammate invoice
    expect(
      classify(
        `**Client West**: ${own}`,
        `**Client East**: ${own}`,
        '**Teammate**: Client East, I sent you your invoice.'
      )
    ).toEqual(needsReply);
    expect(
      classify(
        `**Client West**: ${own}`,
        `**Client East**: ${own}`,
        '**Teammate**: Client East, I sent you your invoice.',
        '**Teammate**: Client West, I sent you your invoice.'
      )
    ).toEqual(handledByTeam);

    // Operator invoice
    expect(
      classify(
        `**Client West**: ${own}`,
        `**Client East**: ${own}`,
        operator('Client East, your invoice is attached.')
      )
    ).toEqual(needsReply);
    expect(
      classify(
        `**Client West**: ${own}`,
        `**Client East**: ${own}`,
        operator('Client East, your invoice is attached.'),
        operator('Client West, your invoice is attached.')
      )
    ).toEqual(operatorReplied);

    // Operator personal invite link
    expect(
      classify(
        `**Client West**: ${personal}`,
        `**Client East**: ${personal}`,
        operator('Client East, I sent you your invite link.')
      )
    ).toEqual(needsReply);
    expect(
      classify(
        `**Client West**: ${personal}`,
        `**Client East**: ${personal}`,
        operator('Client East, I sent you your invite link.'),
        operator('Client West, I sent you your invite link.')
      )
    ).toEqual(operatorReplied);

    // Explicit "only" then "too"
    expect(
      classify(
        `**Client West**: ${personal}`,
        `**Client East**: ${personal}`,
        '**Teammate**: I sent the invite link to Client East only.'
      )
    ).toEqual(needsReply);
    expect(
      classify(
        `**Client West**: ${personal}`,
        `**Client East**: ${personal}`,
        '**Teammate**: I sent the invite link to Client East only.',
        '**Teammate**: I sent the invite link to Client West too.'
      )
    ).toEqual(handledByTeam);
  });

  it('resolves same-sender repeats, plural both-of-you answers, shared group meetings, and repeated teammate statements without reopening', () => {
    // Same sender repeats identical ask -> one answer resolves both
    expect(
      classify(
        `**Client East**: ${own}`,
        `**Client East**: ${own}`,
        '**Teammate**: Client East, I sent you your invoice.'
      )
    ).toEqual(handledByTeam);
    expect(
      classify(
        `**Client East**: ${own}`,
        `**Client East**: ${own}`,
        '**Teammate**: Client East, I sent you your invoice.',
        '**Teammate**: Thanks!'
      )
    ).toEqual(handledByTeam);

    // Shared group question resolved by teammate, then teammate repeats the exact statement -> MUST NOT reopen!
    expect(
      classify(
        `**Client West**: ${together}`,
        `**Client East**: ${together}`,
        '**Teammate**: The next team meeting starts at 3pm.'
      )
    ).toEqual(handledByTeam);
    expect(
      classify(
        `**Client West**: ${together}`,
        `**Client East**: ${together}`,
        '**Teammate**: The next team meeting starts at 3pm.',
        '**Teammate**: The next team meeting starts at 3pm.'
      )
    ).toEqual(handledByTeam);

    // Plural operator answer resolves both senders
    expect(
      classify(
        `**Client West**: ${own}`,
        `**Client East**: ${own}`,
        operator('I sent both of you your invoices.')
      )
    ).toEqual(operatorReplied);

    // Independent withdrawals by each sender
    expect(
      classify(
        `**Client East**: ${own}`,
        `**Client West**: ${own}`,
        '**Client West**: I found it.'
      )
    ).toEqual(needsReply);
    expect(
      classify(
        `**Client East**: ${own}`,
        `**Client West**: ${own}`,
        '**Client West**: I found it.',
        '**Client East**: Never mind.'
      )
    ).toEqual(acknowledged);

    // Teammate handoff after resolution still reopens properly
    expect(
      classify(
        `**Client West**: ${together}`,
        '**Teammate**: The next team meeting starts at 3pm.',
        '**Teammate**: Operator, can you confirm the budget too?'
      )
    ).toEqual(needsReply);
  });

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
    expect(emailHeld10?.state).toBe('needs_reply');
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

    // 5. Peer QA reconcile-audience (including 'followup' internal team ask after external reply) & reconcile-long
    const makeComms = (messages: CommsItem['messages']): CommsItem => ({
      id: 'c-aud', workspace: 'ws-qa', channel: 'Missive', direction: 'inbound', state: 'needs_reply',
      contact: 'Client North', subject: 'Demo', preview: '', fullText: '', sourceFile: 'f.md',
      threadId: null, threadLink: null, createdAt: '2026-12-20T01:00:00Z', updatedAt: '2026-12-20T01:10:00Z',
      messages,
    });
    const planCanClear = (item: CommsItem): boolean => {
      const [batch] = packTurnQuestions([{
        id: item.id, channel: item.channel, conversationKey: item.conversationKey, isGroup: false,
        contact: item.contact, subject: item.subject, messages: item.messages ?? [], team: [],
        operatorNames: ['Operator'], newestAtMs: Date.parse('2026-12-20T01:10:00Z'), firstLookWaits: true,
      }], { now: Date.parse('2026-12-20T01:10:00Z'), deterministic: true });
      const checked = checkTurnAnswer(batch, {
        chats: [{ id: batch.chats[0].promptId, waits: 'no', since: 0, wants: '', why: 'Cleared.', youAuthors: [] }],
      }).get(item.id);
      return Boolean(checked && !checked.waits);
    };
    const evidenceOf = (item: CommsItem) => prepareTurnChat({
      id: item.id, channel: item.channel, conversationKey: item.conversationKey, isGroup: false,
      contact: item.contact, subject: item.subject, messages: item.messages ?? [], team: [],
      operatorNames: ['Operator'], newestAtMs: Date.parse('2026-12-20T01:10:00Z'), firstLookWaits: true,
      firstLookOpenIds: (item.messages ?? []).filter((m) => !m.isOperator).map((m) => m.id),
    }, 'c1', Date.parse('2026-12-20T01:10:00Z'))!;
    // Private operator comment after external client question -> MUST NOT allow LLM closure
    expect(planCanClear(makeComms([
      { id: '1', sender: 'Client North', isOperator: false, external: true, sentAt: '2026-12-20T01:00:00Z', text: 'When is the next demo?' },
      { id: '2', sender: 'Operator', isOperator: true, external: false, sentAt: '2026-12-20T01:01:00Z', text: 'The next demo starts at 3pm.' },
    ]))).toBe(false);
    // 'followup': external client ask answered externally, then internal team member asks operator a fresh question -> MUST NOT allow LLM closure!
    expect(planCanClear(makeComms([
      { id: '1', sender: 'Client North', isOperator: false, external: true, sentAt: '2026-12-20T01:00:00Z', text: 'When is the next demo?' },
      { id: '2', sender: 'Operator', isOperator: true, external: true, sentAt: '2026-12-20T01:01:00Z', text: 'The next demo starts at 3pm.' },
      { id: '3', sender: 'Team West', isOperator: false, external: false, sentAt: '2026-12-20T01:02:00Z', text: 'Operator, can you approve the budget?' },
    ]))).toBe(false);
    // reconcile-long: >600-char message preserves full pending ask; >2,000-char marks openEvidenceCut (incomplete)
    const longBody = 'When is the next demo? ' + 'I put the slides in the shared folder. '.repeat(22) + 'Operator, will you approve the budget for Friday?';
    const evLong = evidenceOf(makeComms([
      { id: '1', sender: 'Client North', isOperator: false, external: true, sentAt: '2026-12-20T01:00:00Z', text: longBody },
      { id: '2', sender: 'Operator', isOperator: true, external: true, sentAt: '2026-12-20T01:01:00Z', text: 'The next demo starts at 3pm.' },
    ]));
    expect(evLong.openEvidenceCut).toBe(false);
    expect(evLong.payloadJson).toContain('approve the budget');

    const evUltra = evidenceOf(makeComms([
      { id: '1', sender: 'Client North', isOperator: false, external: true, sentAt: '2026-12-20T01:00:00Z', text: 'Intro. ' + 'word '.repeat(1000) + 'Can you approve the budget?' },
      { id: '2', sender: 'Operator', isOperator: true, external: true, sentAt: '2026-12-20T01:01:00Z', text: 'The next demo starts at 3pm.' },
    ]));
    expect(evUltra.openEvidenceCut).toBe(true);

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
    expect(evidenceOf(item2116).openEvidenceCut).toBe(true);
    const item4500 = res2.items.find((c) => c.sourceFile?.includes('missive-4500'))!;
    expect(item4500.messages?.[0]?.truncated).toBe(true);
    expect(evidenceOf(item4500).openEvidenceCut).toBe(true);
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
});
