import { describe, expect, it } from 'vitest';
import { goesOnBy } from '../decision-policy.js';

describe('the default line of an agent that asks for nothing', () => {
  it.each([
    'none', 'None.', 'nothing', 'Nothing needed.', 'n/a', '-', '\u2014', 'no', 'No.', 'tbd', 'no default', 'wait', 'keep waiting', 'nothing changes',
    'none, the branch is merged', 'none, all of it is merged.', 'none because main is red', 'none. The pull request stays open for you.',
    'leave the pull request open', 'Leave #12 open for your review.', 'I leave #12 open for your review', 'leave it as it is', 'leave everything as it is, nothing is lost',
    'keep the branch', 'stay as is', 'the pull request stays open', '#12 stays open until you merge it', 'The preview stays up',
    'no further work', 'no further changes', 'no merge', 'no PR needed',
  ])('leaves things as they are: %j', (line) => {
    expect(goesOnBy(line)).toBe(false);
  });

  it.each([
    'I look at the live page at 12:00 tomorrow, and open the next part if Dana agrees.', 'merge it tonight', 'ship it', 'continue with part 2', 'I go on with the menu.',
    'proceed with the next task', 'I check it again in an hour', 'I will merge once the tests are green', 'The release goes out tonight',
    'none until noon, then I look again', 'none, I merge it when the tests are green', 'no merge until main is green', 'wait until 18:00, then use the small plan',
    'leave it open until Monday and then merge it', 'leave it open, and merge it tonight', 'leave it running overnight',
    'keep an eye on the live page', 'keep watching the deploy', 'I keep checking the numbers', 'the agent stays on it and watches the numbers',
  ])('is a step of its own: %j', (line) => {
    expect(goesOnBy(line)).toBe(true);
  });
});
