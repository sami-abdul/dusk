import { describe, expect, it } from 'vitest';
import { lineThatMovesIt, movesAway, movesItem, movingWords, namesDay, speaksOfMove } from '../moves.js';

describe('Moving an item to another day', () => {
  it('needs a word that moves at the start of a line, and a day in it', () => {
    const moves = ['Move to Tuesday next week', 'please push it to 31 Dec', '2. Move to 4 January.', 'All fine.\n3) reschedule to Friday'];
    expect(moves.filter((text) => !movesAway(text))).toEqual([]);
    const others = ['Move the folder to the archive', 'Push it.', 'On Tuesday', 'I move on Tuesday', '1. Answer: Move to Tuesday', ''];
    expect(others.filter(movesAway)).toEqual([]);
  });

  it('is told from an answer that moves something else', () => {
    expect(lineThatMovesIt('Yes.\n2. Please move it to Tuesday next week.')).toBe('Please move it to Tuesday next week.');
    expect(['Move the standup to Tuesday.', 'Move it to Tuesday, then tell Dana Reyes that the hall is free.', 'Move it to the archive.'].map(lineThatMovesIt)).toEqual([null, null, null]);
    // What somebody types on an item is about that item from the first word on. Further down only "it" is.
    expect(['Move the standup to Tuesday.', 'Not now.\nMove it to Tuesday.', 'Move to Tuesday\nI am away until then.'].filter((text) => !movesItem(text))).toEqual([]);
    expect(['The blue one.\nMove the standup to Tuesday.', 'Tuesday', ''].filter(movesItem)).toEqual([]);
    // Its day can stand in the next line. A later line with a move of its own is about something else.
    expect(movesItem('Move this one, please.\nTuesday next week is fine.')).toBe(true);
    expect(movesItem('Move the folder to the archive.\nMove the standup to Tuesday.')).toBe(false);
  });

  it('has words to show for it', () => {
    expect(movingWords('All fine.\n3) reschedule to Friday\nThanks')).toBe('reschedule to Friday');
    expect(movingWords(' Move it to Tuesday ')).toBe('Move it to Tuesday');
    expect(movingWords('2. Done.\n\nMove the first one, please.\nTuesday is fine.')).toBe('Move the first one, please.\nTuesday is fine.');
  });

  it('is told from putting something off', () => {
    expect(['Move the first one, please.', 'Thanks.\n2. Shift it to Friday.'].filter((text) => !speaksOfMove(text))).toEqual([]);
    expect(['Not now, I will come back to it.', 'Later. The movers come first.', ''].filter(speaksOfMove)).toEqual([]);
  });

  it('knows a day in each way that people write it', () => {
    const days = ['31 Dec', 'Dec 31', 'Sept. 4', 'july 4', 'June 30', 'the 4th', 'next month', '2027-02-01', 'tomorrow', 'Thurs'];
    expect(days.filter((text) => !namesDay(text))).toEqual([]);
    expect(['4 seats', 'mayor 4', 'the archive', 'later'].filter(namesDay)).toEqual([]);
  });
});
