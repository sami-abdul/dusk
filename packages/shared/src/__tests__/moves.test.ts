import { describe, expect, it } from 'vitest';
import { movesAway, namesDay } from '../moves.js';

describe('Moving an item to another day', () => {
  it('needs a word that moves at the start of a line, and a day in it', () => {
    const moves = ['Move to Tuesday next week', 'please push it to 31 Dec', '2. Move to 4 January.', 'All fine.\n3) reschedule to Friday'];
    expect(moves.filter((text) => !movesAway(text))).toEqual([]);
    const others = ['Move the folder to the archive', 'Push it.', 'On Tuesday', 'I move on Tuesday', '1. Answer: Move to Tuesday', ''];
    expect(others.filter(movesAway)).toEqual([]);
  });

  it('knows a day in each way that people write it', () => {
    const days = ['31 Dec', 'Dec 31', 'Sept. 4', 'july 4', 'June 30', 'the 4th', 'next month', '2027-02-01', 'tomorrow', 'Thurs'];
    expect(days.filter((text) => !namesDay(text))).toEqual([]);
    expect(['4 seats', 'mayor 4', 'the archive', 'later'].filter(namesDay)).toEqual([]);
  });
});
