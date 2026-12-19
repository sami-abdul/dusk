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
