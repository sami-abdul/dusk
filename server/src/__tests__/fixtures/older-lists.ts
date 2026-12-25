import type * as lines from '../../collectors/closing-lines.js';

type Lines = Pick<typeof lines, 'readClosingPairs' | 'inlineNumbered'>;

/**
 * Reads closing lines as Dusk did before it read the lists in them. The points with a dash below "Needs operator:" were one question
 * there: the words on the line, and each point behind them with its dash. Of a default for several questions on one line it said
 * nothing.
 */
export const asBefore = ({ readClosingPairs, inlineNumbered }: Lines): Lines['readClosingPairs'] => (rows, inPassing) => {
  const lead = rows.map(({ text }) => text.match(/^Needs operator:\s*(.+)$/i)?.[1]).find(Boolean) ?? '';
  return readClosingPairs(rows, inPassing).map((pair) => {
    const [first] = pair.points;
    const parts = pair.points.length === 1 ? inlineNumbered(first.ask)?.parts : undefined;
    if (parts) return { ...pair, points: parts.map((ask, i) => ({ ...first, number: i + 1, ask, said: ask, lines: [ask], rawDefault: null })) };
    if (pair.points.length < 2 || pair.points.some(({ number }) => number !== null)) return pair;
    return { ...pair, points: [{ ...first, ask: [lead, ...pair.points.map(({ ask }) => `- ${ask}`)].join(' ').trim() }] };
  });
};

/** The same for closing lines that go on after a blank line below their first default. The rest was not read then. */
export const untilTheGap = ({ readClosingPairs }: Pick<Lines, 'readClosingPairs'>): Lines['readClosingPairs'] => (rows, inPassing) => {
  const first = rows.findIndex(({ text }) => /^Default:/i.test(text));
  const gap = rows.findIndex(({ text }, i) => i > first && first >= 0 && !text.trim());
  return readClosingPairs(gap < 0 ? rows : rows.slice(0, gap), inPassing);
};
