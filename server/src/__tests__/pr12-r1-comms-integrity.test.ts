import { describe, expect, it } from 'vitest';
import { classifyCommsAttention, extractLastMessages } from '../collectors/comms.js';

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

const needsReply = { direction: 'inbound', state: 'needs_reply', waitReason: null };
const handledByTeam = { direction: 'inbound', state: 'waiting', waitReason: 'handled_by_team' };
const operatorReplied = { direction: 'waiting_external', state: 'waiting', waitReason: 'operator_replied' };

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
type Turn = [sender: string, text: string];

function classifyTurns(channel: 'WhatsApp' | 'Missive', ...turns: Turn[]) {
  const transcript = channel === 'WhatsApp'
    ? turns.map(([sender, text]) => `**${sender}**: ${text}`).join('\n')
    : `~~~json\n${JSON.stringify({
        external_messages: turns.map(([name, body], index) => ({
          from_field: { name }, body, delivered_at: index + 1,
        })),
      })}\n~~~`;
  const operatorNames = ['Operator'];
  const parsed = extractLastMessages(transcript, channel, operatorNames)!;
  const result = classifyCommsAttention({ channel, parsed, operatorNames, teamMemberNames: ['Teammate'] });
  expect(parsed.messages.map(({ sender, text }) => [sender, text])).toEqual(turns);
  return result;
}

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

describe.each(['WhatsApp', 'Missive'] as const)('%s group decisions', (channel) => {
  const spending: Turn = ['Client A', 'Can we spend $500 on ads?'];
  const discussion: Turn = ['Client B', 'The quotes are in.'];
  const request: Turn = ['Client A', approvalQuestion];
  const timing: Turn = ['Client B', demoQuestion];
  const combined: Turn = ['Client A', `${approvalQuestion} ${demoQuestion}`];
  const acknowledgment: Turn = ['Client A', 'Thanks!'];
  const check = (...turns: Turn[]) => classifyTurns(channel, ...turns);

  describe.each([
    { sender: 'Operator', resolved: operatorReplied },
    { sender: 'Teammate', resolved: handledByTeam },
  ])('$sender replies', ({ sender, resolved }) => {
    const reply = (text: string): Turn => [sender, text];

    it.each([
      'Go ahead and spend it.',
      'Yes, approved.',
      'Sure, go ahead.',
      'Sounds good.',
      'Sure, do it.',
      'Yes, please proceed.',
      'That works for me.',
      'Absolutely, go for it.',
    ])('accepts "%s" for the only open decision in a group', (text) => {
      expect(check(spending, discussion, reply(text))).toEqual(resolved);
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
      'Yes to both', 'Go ahead with both', 'Yes to all.', 'Both are approved.', 'Yes, please proceed with both.',
    ])('applies "%s" to the whole request', (text) => {
      expect(check(request, timing, reply(text))).toEqual(resolved);
      expect(check(combined, discussion, reply(text))).toEqual(resolved);
      if (sender === 'Teammate') expect(check(request, timing, reply(text), acknowledgment)).toEqual(handledByTeam);
    });

    it.each([
      'The budget is approved if the client agrees.',
      'The budget is approved pending confirmation.',
      'I will check with the client.',
      'Yes, please proceed if the client agrees.',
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
      expect(check(request, timing, invoice, reply('Yes to all.'))).toEqual(resolved);
    });
  });

  it('keeps client assent, thanks, and teammate requests separate from answers', () => {
    expect(check(spending, ['Client B', 'Sounds good.'], acknowledgment)).toEqual(needsReply);
    expect(check(request, timing, ['Client C', 'Yes to both.'])).toEqual(needsReply);
    expect(check(request, discussion, ['Teammate', 'Thanks!'])).toEqual(needsReply);
    expect(check(request, discussion, ['Teammate', 'Yes, please approve it.'])).toEqual(needsReply);
    expect(check(timing, ['Teammate', 'Sounds good.'])).toEqual(needsReply);
  });
});
