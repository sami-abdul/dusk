import type { readClosingPairs } from '../../collectors/closing-lines.js';

/**
 * Reads closing lines as Dusk did when it showed the points with a dash below "Needs operator:" as one question: the words on
 * the line, and each point behind them with its dash.
 */
export const asOneQuestion = (read: typeof readClosingPairs): typeof readClosingPairs => (rows, inPassing) => {
  const lead = rows.map(({ text }) => text.match(/^Needs operator:\s*(.+)$/i)?.[1]).find(Boolean) ?? '';
  return read(rows, inPassing).map((pair) => (pair.points.length < 2 || pair.points.some(({ number }) => number !== null) ? pair
    : { ...pair, points: [{ ...pair.points[0], ask: [lead, ...pair.points.map(({ ask }) => `- ${ask}`)].join(' ').trim() }] }));
};
