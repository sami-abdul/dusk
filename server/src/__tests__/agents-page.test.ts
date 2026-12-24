import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { closingCard, readClosingAsk } from '../collectors/closing-card.js';
import { readPlainAsk } from '../collectors/plain-ask.js';
import { parseClosingBlock } from '../collectors/t3.js';
import { isTier1PushWorthy } from '../services/push.js';
import { closureOf, emptyEvidence, markOf, noteWindow } from '../t3-host/asks.js';
import type { InboxCard } from '../types.js';

const page = readFileSync(new URL('../../../docs/agents.md', import.meta.url), 'utf8');
/** What a person puts into the instructions of their agents. */
const [, paste = ''] = /```markdown\n([\s\S]+?)\n```/.exec(page) ?? [];
const [example = ''] = /^NEEDS YOU\n.+\n.+$/m.exec(paste) ?? [];
const region = { ask: 'Which region should the server run in, Frankfurt or Dublin?', defaultAction: 'Frankfurt', hasDefault: true, reversible: true };

describe('docs/agents.md', () => {
  it('shows closing lines that Dusk reads, one after another, and not out of a code block', () => {
    expect(parseClosingBlock(`I compared both.\n\n${example}`)).toMatchObject({ state: 'NEEDS YOU', items: [region] });
    expect(parseClosingBlock(`I compared both.\n\n${example}\nNeeds operator: Who may sign in?\nDefault: The whole team`)?.items)
      .toMatchObject([region, { ask: 'Who may sign in?', defaultAction: 'The whole team' }]);
    expect(parseClosingBlock(`I compared both.\n\n\`\`\`\n${example}\n\`\`\``)).toBeNull();
  });

  it('names every word that can stand first, and what to write when nothing is needed', () => {
    const words = [...paste.matchAll(/^- ([A-Z ]+) when /gm)].map(([, word]) => word);
    expect(words).toEqual(['NEEDS YOU', 'DONE', 'RUNNING', 'FAILED']);
    expect(words.map((word) => parseClosingBlock(`It is built.\n\n${word}\nNeeds operator: none\nDefault: none`)))
      .toMatchObject(words.map((state) => ({ state, items: [] })));
  });

  it('is right that the lines alone count in a message that has them', () => {
    const text = `Should I order it today?\n\n${example}`;
    expect(markOf({ id: 'ask', role: 'assistant', text, updatedAt: '2026-12-24T09:00:00.000Z' })).toMatchObject({ closing: { items: [region] }, plain: null });
  });

  it('is right that the lines of a later turn leave a question open unless they ask something, and that `DONE` in its own turn does not', () => {
    const at = (minute: number) => `2026-12-24T09:0${minute}:00.000Z`;
    const lines = (word: string, needs = 'none') => `It is built.\n\n${word}\nNeeds operator: ${needs}\nDefault: none`;
    const stays = (text: string, turn: 'same' | 'later') => {
      const evidence = { ...emptyEvidence(), doneRuleFrom: 0 };
      const agent = { role: 'assistant' as const, createdBy: 'agent' };
      noteWindow(evidence, [
        { ...agent, id: 'ask', text: 'Should I order it today, or wait until Monday?', updatedAt: at(1), runId: 'turn-1' },
        ...(turn === 'later' ? [{ id: 'test', role: 'user' as const, createdBy: 'agent', text: 'The test has ended.', updatedAt: at(2), runId: 'turn-2' }] : []),
        { ...agent, id: 'end', text, updatedAt: at(3), runId: turn === 'later' ? 'turn-2' : 'turn-1' },
      ]);
      return closureOf({ kind: 'plain', askId: 'ask', askAt: at(1) }, evidence) === null;
    };
    expect(['NEEDS YOU', 'DONE', 'RUNNING', 'FAILED'].filter((word) => stays(lines(word), 'later'))).toHaveLength(4);
    expect(['NEEDS YOU', 'RUNNING', 'FAILED'].filter((word) => stays(lines(word, 'Which size?'), 'later'))).toEqual([]);
    expect([stays(lines('DONE'), 'same'), stays(lines('RUNNING'), 'same')]).toEqual([false, true]);
  });

  it('is right that a `Needs operator:` line counts under every word, and which of these cards alert', () => {
    const alerts = (word: string, needs: string) => {
      const body = `It is built.\n\n${word}\nNeeds operator: ${needs}\nDefault: none`;
      const said = readClosingAsk('thread', 'Leaflet', body, parseClosingBlock(body)!);
      const card = closingCard(said, { threadId: 'thread', threadTitle: 'Leaflet', threadLink: null, workspace: 'other', text: body, messageId: 'ask',
        createdAt: '2026-12-24T09:00:00.000Z', buriedTurns: 0 });
      const { shouldSend } = isTier1PushWorthy({ ...card, id: 'card', updatedAt: card.askCreatedAt, metadata: { closingState: said.state } }, new Date(),
        { enabled: false, start: '22:00', end: '08:00', timezone: null });
      return said.items.length === 1 && shouldSend;
    };
    expect(['NEEDS YOU', 'RUNNING', 'DONE'].map((word) => [word, alerts(word, 'Which size?'), alerts(word, 'Sign in to the print shop')]))
      .toEqual([['NEEDS YOU', true, true], ['RUNNING', false, true], ['DONE', false, false]]);
  });

  it('gives an example of a request and one of an offer', () => {
    const [request, offer] = [...page.matchAll(/such as "([^"]+)"/g)].map(([, words]) => words);
    expect(readPlainAsk(`The mail to the printer is written, and I have not sent it yet. ${request}`)).toMatchObject({ offer: false });
    expect(readPlainAsk(`The page is built and all tests pass. ${offer}`)).toMatchObject({ offer: true });
  });
});
