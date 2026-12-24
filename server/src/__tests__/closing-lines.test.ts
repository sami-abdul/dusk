import { describe, expect, it } from 'vitest';
import { parseClosingBlock } from '../collectors/t3.js';

const AT = '2026-12-01T08:00:00.000Z';
const read = (...lines: string[]) => parseClosingBlock(['The site is up.', '', ...lines].join('\n'), AT)!;
/** Each point as `number. question -> default`. */
const points = (...lines: string[]) =>
  read(...lines).items.map((i) => `${i.itemNumber}. ${i.ask} -> ${i.hasDefault ? i.defaultAction : '-'}`);

describe('the list below the line', () => {
  it('reads two numbered lists, each number with its own default', () => {
    expect(points('NEEDS YOU', 'Needs operator:', '1. Pick the name of the shop.', '2. Pick the launch day.',
      'Default:', '1. Keep the old name.', '2. Use Monday.')).toEqual([
      '1. Pick the name of the shop. -> Keep the old name.', '2. Pick the launch day. -> Use Monday.']);
  });

  it('matches defaults by number, also when some points have none', () => {
    expect(points('RUNNING', 'Needs operator:', '1. Pick the name.', '2. Pick the day.', '3. Pick the picture.',
      'Default:', '3. Use the harbour.', '1. Keep the old name.')).toEqual([
      '1. Pick the name. -> Keep the old name.', '2. Pick the day. -> -', '3. Pick the picture. -> Use the harbour.']);
  });

  it('gives a single default to every point', () => {
    expect(points('NEEDS YOU', 'Needs operator:', '- Pick the name.', '- Pick the day.', 'Default: Keep what stands there now.')).toEqual([
      '1. Pick the name. -> Keep what stands there now.', '2. Pick the day. -> Keep what stands there now.']);
  });

  it('gives a single default with a number only to that point', () => {
    expect(points('NEEDS YOU', 'Needs operator:', '1. Pick the name.', '2. Pick the day.', 'Default:', '2. Use Monday.')).toEqual([
      '1. Pick the name. -> -', '2. Pick the day. -> Use Monday.']);
  });

  it('reads bullets and plain lines like numbers', () => {
    for (const mark of ['- ', '* ', '• ', '- [ ] ', '']) {
      expect(points('NEEDS YOU', 'Needs operator:', `${mark}Pick the name.`, `${mark}Pick the day.`,
        'Default:', `${mark}Keep the old name.`, `${mark}Use Monday.`), mark).toEqual([
        '1. Pick the name. -> Keep the old name.', '2. Pick the day. -> Use Monday.']);
    }
  });

  it('allows blank lines between the points and before the lists', () => {
    expect(points('**NEEDS YOU**', '', '**Needs operator:**', '', '1. Pick the name.', '', '2. Pick the day.', '',
      '**Default:**', '', '1. Keep the old name.', '', '2. Use Monday.')).toEqual([
      '1. Pick the name. -> Keep the old name.', '2. Pick the day. -> Use Monday.']);
  });

  it('keeps wrapped and indented lines with their point', () => {
    const { items } = read('NEEDS YOU', 'Needs operator:', '1. Pick the picture for the top', '   of the page.', '   - the harbour', '   - the workshop',
      '2. Pick the day.');
    expect(items.map((i) => i.ask)).toEqual(['Pick the picture for the top of the page.', 'Pick the day.']);
    expect(items[0].context).toBe('- the harbour\n- the workshop');
  });

  it('reads one question that runs over two plain lines as one', () => {
    expect(points('NEEDS YOU', 'Needs operator:', 'Please open the export and say', 'whether the columns are right.')).toEqual([
      '1. Please open the export and say whether the columns are right. -> -']);
  });

  it('keeps the words before a list that say what it is about', () => {
    const { items } = read('NEEDS YOU', 'Needs operator: For the March letter, please say yes to:', '- the new title', '- the shorter footer');
    expect(items.map((i) => [i.ask, i.context])).toEqual([
      ['the new title', 'For the March letter, please say yes to:'], ['the shorter footer', 'For the March letter, please say yes to:']]);
    expect(read('NEEDS YOU', 'Needs operator: Two things:', '1. Pick the name.', '2. Pick the day.').items[0].context ?? null).toBeNull();
  });

  it('leaves out a point that asks nothing', () => {
    expect(points('RUNNING', 'Needs operator:', '1. Pick the name.', '2. None for the import.')).toEqual(['1. Pick the name. -> -']);
    expect(read('RUNNING', 'Needs operator:', '- none', 'Default: none').items).toEqual([]);
  });

  it('takes ordinary text below the list for no question of its own', () => {
    const PAGE = 'Pull request: https://example.com/shop/12?tab=files';
    for (const state of ['RUNNING', 'DONE']) {
      // An empty line says as little as before, also with a link or a remark further down.
      expect(read(state, 'Needs operator:', '', PAGE)).toEqual({ state, items: [], hadExplicitAskLine: false });
      expect(points(state, 'Needs operator:', '', 'Pick the name.')).toEqual(['1. Pick the name. -> -']);
      expect(points(state, 'Needs operator:', '', 'The invoice still has to come from you.')).toHaveLength(1);
      expect(points(state, 'Needs operator:', '', '- the new title')).toHaveLength(1);
    }
    // An agent that stopped needs somebody, whatever it writes.
    expect(points('NEEDS YOU', 'Needs operator:', '', PAGE)).toHaveLength(1);

    const { items } = read('RUNNING', 'Needs operator:', 'Pick the name.', '', 'The import goes well.', 'Page 3 is in.', '', 'Which day fits?');
    expect(items.map((i) => [i.ask, i.context ?? i.beside ?? null])).toEqual([['Pick the name.', 'The import goes well.\nPage 3 is in.'], ['Which day fits?', null]]);
    // What stands above a default is still a question.
    expect(points('RUNNING', 'Needs operator:', 'The name, old or new.', '', 'The day, Monday or Tuesday.', '', 'Default:', 'Old.', 'Monday.')).toEqual([
      '1. The name, old or new. -> Old.', '2. The day, Monday or Tuesday. -> Monday.']);
  });

  it('reads the number of a day as a part of it', () => {
    for (const day of ['24. December', '1. March at 18:00', '3. May.']) {
      expect(points('RUNNING', 'Needs operator:', 'Pick the day.', `Default: ${day}`), day).toEqual([`1. Pick the day. -> ${day}`]);
      expect(points('RUNNING', 'Needs operator:', 'Pick the day.', 'Default:', day), day).toEqual([`1. Pick the day. -> ${day}`]);
    }
    expect(points('RUNNING', 'Needs operator:', '24. December or 31. December for the party?', 'Default: 31. December')).toEqual([
      '1. 24. December or 31. December for the party? -> 31. December']);
    expect(points('RUNNING', 'Needs operator:', '1. Pick the name.', '2. Pick the day.', 'Default: 24. December').map((point) => point.split(' -> ')[1]))
      .toEqual(['24. December', '24. December']);
    // With a list, or before a question, the number is that of the point.
    expect(points('RUNNING', 'Needs operator:', '1. Pick the name.', '2. Pick the month.', 'Default:', '1. Keep the old one.', '2. March.')).toEqual([
      '1. Pick the name. -> Keep the old one.', '2. Pick the month. -> March.']);
    expect(points('RUNNING', 'Needs operator:', '3. May I send the letter?', 'Default: 3. Yes.')).toEqual(['3. May I send the letter? -> Yes.']);
    expect(points('RUNNING', 'Needs operator:', 'Take (1) the old or (2) the new name.', 'Default: 2.')).toEqual(['1. Take (1) the old or (2) the new name. -> 2.']);
  });

  it('keeps the time of each default', () => {
    const { items } = read('RUNNING', 'Needs operator:', '1. Pick the name.', '2. Pick the day.',
      'Default:', '1. Keep the old name at 18:00.', '2. Use Monday.');
    expect(items.map((i) => Boolean(i.deadlineAt))).toEqual([true, false]);
  });

  it('takes a default from below its point, and one with a number in its label', () => {
    expect(points('RUNNING', 'Needs operator:', '1. Pick the name.', '   Default: Keep the old name.', '2. Pick the day.', '   Default: Use Monday.')).toEqual([
      '1. Pick the name. -> Keep the old name.', '2. Pick the day. -> Use Monday.']);
    expect(points('RUNNING', 'Needs operator:', '1. Pick the name.', '2. Pick the day.', 'Default 2: Use Monday.', 'Default 1: Keep the old name.')).toEqual([
      '1. Pick the name. -> Keep the old name.', '2. Pick the day. -> Use Monday.']);
  });

  it('takes a question with a list of answers for one question', () => {
    for (const question of ['Which picture fits the page?', 'Pick one of these pictures:']) {
      const { items } = read('NEEDS YOU', `Needs operator: ${question}`, '1. the harbour', '2. the workshop', 'Default: the harbour');
      expect(items.map((i) => [i.ask, i.context, i.defaultAction]), question).toEqual([[question, '1. the harbour\n2. the workshop', 'the harbour']]);
    }
    // Each line asks for itself here.
    expect(read('NEEDS YOU', 'Needs operator: Two questions?', '- Which picture fits?', '- Which day is best?').items).toHaveLength(2);
  });

  it('gives the time that stands above a list to each point without one', () => {
    const { items } = read('RUNNING', 'Needs operator: Two answers by 18:00 today:', '1. Pick the name.', '2. Pick the day by 16:00 today.');
    expect(items.map((i) => i.deadlinePkt)).toEqual(['today 18:00', 'today 16:00']);
  });

  it('keeps every word that belongs to a question', () => {
    expect(points('RUNNING', 'Needs operator: Pick the name.', 'Default:', '- Keep the old name.')).toEqual(['1. Pick the name. -> Keep the old name.']);
    expect(read('RUNNING', 'Needs operator: For the shop: (1) pick the name; (2) pick the day').items.map((i) => i.context)).toEqual(['For the shop:', 'For the shop:']);
    const { items } = read('RUNNING', 'Needs operator:', 'Pick the name.', 'Pick the day.', 'I go on with the import.');
    expect(items.map((i) => [i.ask, i.context ?? null])).toEqual([['Pick the name.', null], ['Pick the day.', 'I go on with the import.']]);
  });

  it('reads what stands on the line as before', () => {
    expect(points('NEEDS YOU', 'Needs operator: Pick the name', 'of the shop.', 'Default: Keep the old', 'name.')).toEqual([
      '1. Pick the name of the shop. -> Keep the old name.']);
    // Nothing on the line and nothing below it: the message still waits for the person.
    expect(read('NEEDS YOU', 'Needs operator:')).toMatchObject({ items: [], hadExplicitAskLine: false });
  });

  it('finds the state word above a very long list', () => {
    const long = Array.from({ length: 12 }, (_, i) => `${i + 1}. Pick the wording of page ${i + 1}. ${'It says what the shop sells and to whom. '.repeat(9)}`);
    expect(read('RUNNING', 'Needs operator:', ...long).items).toHaveLength(12);
  });
});

describe('asks under RUNNING and DONE', () => {
  it('reads several questions in one line', () => {
    expect(points('RUNNING', 'Needs operator: (1) Pick the name; (2) pick the day', 'Default: (1) Keep the old name; (2) use Monday')).toEqual([
      '1. Pick the name -> Keep the old name', '2. pick the day -> use Monday']);
  });

  it('takes "none until" and its like for nothing, but not under NEEDS YOU', () => {
    for (const words of ['none', 'none right now', 'nothing', 'None until the import has ended.', 'none unless the test fails',
      'nothing for now, once the import ends the numbers follow', 'None, unless you want another colour.', '(none)', '[none]', '- none', '— none',
      '(No)', 'nothing to approve', 'Nothing to sign off yet.', 'nothing for you to decide', 'nothing further', 'nothing outstanding', 'none remaining',
      'none left', 'not at the moment', 'not right now', 'nothing required of you', 'Nothing needs your attention.', 'nothing waits on you', 'no longer needed',
      'no open items', 'All good.', 'None. Please ignore the earlier alert.']) {
      expect(read('RUNNING', `Needs operator: ${words}`).items, words).toEqual([]);
      expect(read('DONE', `Needs operator: ${words}`).items, words).toEqual([]);
    }
    // What follows after a blank line is no longer the answer to who is needed.
    expect(read('RUNNING', 'Needs operator: none', '', 'Please note that the import takes an hour.').items).toEqual([]);
    for (const words of ['none until you say yes to the price', 'None of the pictures fit, pick another.', 'None, but please pick the name.',
      'none if the name is fine, is it?', 'Nothing to add: pick the name.', 'All set, please pick the time.', 'None. Please ignore the old list, and pick a new name.',
      'Nothing needs your attention but the name.']) {
      expect(read('RUNNING', `Needs operator: ${words}`).items, words).toHaveLength(1);
    }
    expect(read('NEEDS YOU', 'Needs operator: none until the test fails').items).toHaveLength(1);
  });
});

describe('closing lines with the words below them', () => {
  /** Each ask with its default, or with the words that say that there is none, then what belongs to it, and behind a "+" what stands beside it. */
  const asks = (lines: string, state = 'NEEDS YOU') => {
    const { items, ...block } = parseClosingBlock(`The welcome page is ready.\n\n${state}\n${lines}`, AT)!;
    return { ...block, items: items.map(({ ask, defaultAction, defaultNote, context, beside }) => `${ask} | ${defaultAction || (defaultNote ?? '-')}${context ? ` | ${context}` : ''}${beside ? ` + ${beside}` : ''}`) };
  };
  const [PRICE, HEADLINE] = ['Approve the new price', 'Say which headline you like'];
  const each = [`${PRICE} | the old price`, `${HEADLINE} | the first one`];
  const none = [`${PRICE} | none`, `${HEADLINE} | none`];

  it.each<[string, string, string[]]>([
    ['one text', 'Needs operator:\nApprove the new price\nand the headline.\nDefault: the old ones stay', ['Approve the new price and the headline. | the old ones stay']],
    ['a list, with one default for all of it', `Needs operator:\n- ${PRICE}\n- ${HEADLINE}\nDefault: all stays as it is`, [`${PRICE} | all stays as it is`, `${HEADLINE} | all stays as it is`]],
    ['two lists', `Needs operator:\n1. ${PRICE}\n2. ${HEADLINE}\nDefault:\n1. the old price\n2. the first one`, each],
    ['two lists with blank lines in them', `Needs operator:\n1. ${PRICE}\n\n2. ${HEADLINE}\n\nDefault:\n1. the old price\n\n2. the first one`, each],
    ['a list with a default for each on one line', `Needs operator:\n- ${PRICE}\n- ${HEADLINE}\nDefault: (1) the old price (2) the first one`, each],
    ['a default below each point', `Needs operator:\n1. ${PRICE}\n   Default: the old price\n2. ${HEADLINE}\n   Default: the first one`, each],
    ['a default below each point, and a blank line', `Needs operator:\n1. ${PRICE}\n   Default: the old price\n\n2. ${HEADLINE}\n   Default: the first one`, each],
    ['the same without room before it', `Needs operator:\n- ${PRICE}\nDefault: the old price\n\n- ${HEADLINE}\nDefault: the first one`, each],
    ['a second one below the first on the line', `Needs operator: ${PRICE}\nDefault: the old price\n\n2. ${HEADLINE}\nDefault: the first one`, each],
    ['words above the list', `Needs operator:\nTwo decisions:\n\n1. ${PRICE}\n2. ${HEADLINE}\nDefault: none`, none],
    ['several lines above the list', `Needs operator:\nTwo decisions.\nThe shop opens on Monday.\n\n1. ${PRICE}\n2. ${HEADLINE}\nDefault: none`, none.map((one) => `${one} | Two decisions. The shop opens on Monday.`)],
    ['a choice below a blank line', 'Needs operator:\nPick a headline:\n\n- Red\n- Blue\nDefault: Red', ['Pick a headline: | Red | - Red\n- Blue']],
    ['bold numbers', `Needs operator:\n\n**1.** ${PRICE}\n\n**2.** ${HEADLINE}\n\nDefault: none`, none],
    ['numbers in headings', `Needs operator:\n\n### 1. ${PRICE}\n\nIt counts from Monday.\n\n### 2. ${HEADLINE}\n\nDefault: none`, [`${none[0]} | It counts from Monday.`, none[1]]],
    ['bold', `**Needs operator:**\n- [ ] ${PRICE}\n\n**Default:**\nthe old price`, [each[0]]],
    ['whole lines in bold', '**Needs operator: approve the new price**\n**Default: none**', ['approve the new price | none']],
    ['headings', `### Needs operator:\n\n${PRICE}\n\n### Default:\n\nnone`, [none[0]]],
    ['a list that goes on below a paragraph', `Needs operator:\n- The new price\n\nIt counts from Monday.\n\n- The headline\nDefault: none`, ['The new price | none + It counts from Monday.', 'The headline | none']],
    ['numbers that go on below a list of something else', `Needs operator:\n1. ${PRICE}\n\nWhat it changes:\n- the footer\n- the bill\n\n2. The headline\nDefault: none`, [`${none[0]} | What it changes:\n- the footer\n- the bill`, 'The headline | none']],
    ['a list in a list', `- Needs operator:\n  - ${PRICE}\n- Default: none`, [none[0]]],
    ['a choice below a point', `Needs operator:\n1. Pick a headline:\n   - Red\n   - Blue\n2. ${PRICE}\nDefault: none`, ['Pick a headline: | none | - Red\n- Blue', none[0]]],
    ['a point that needs nothing', `Needs operator:\n- none right now\n- ${PRICE}\nDefault: none`, [none[0]]],
    ['a default below each point, and a line above them that only counts', `Needs operator: Decisions below\n1. ${PRICE}\n   Default: the old price\n2. ${HEADLINE}\n   Default: the first one`, each],
    ['the same with one default', 'Needs operator: Decisions below\n1. The new price\n   Default: the old price\n2. The headline', ['The new price | the old price', 'The headline | -']],
    ['a line with its details below it', `Needs operator: ${PRICE}\n- it is 5 euros more\n- it starts on Monday\n  Default: the old price`, [`${each[0]} | - it is 5 euros more\n- it starts on Monday`]],
    ['a line above points that need nothing', `Needs operator: ${PRICE}\n1. none for the code\n   Default: none\n2. none, I go on\n   Default: none`, [`${PRICE} 1. none for the code | none + 2. none, I go on\nDefault: none`]],
    ['the same below the label', `Needs operator:\n${PRICE}\n- none for the code\n- none, I go on\nDefault: none`, [`${none[0]} | - none for the code\n- none, I go on`]],
    ['a list that begins on the line', `Needs operator: 1. ${PRICE}\n2. ${HEADLINE}\n3. The date\nDefault: none`, [...none, 'The date | none']],
    ['a list that begins on the line, with a default each', `Needs operator: Two things: 1. ${PRICE}\nDefault: the old price\n2. ${HEADLINE}\nDefault: the first one`, each],
    ['dashes that begin on the line', `Needs operator: - ${PRICE}\n- ${HEADLINE}\nDefault: none`, none],
    ['a question right below the default of the first', `Needs operator: ${PRICE}\nDefault: the old price\n${HEADLINE}\nDefault: the first one`, each],
    ['the same below a long default without a full stop', `Needs operator: ${PRICE}\nDefault: I keep the old price on the page for now and write to the paper about it on Monday\nMay I also drop the old page?\nDefault: I keep it`,
      [`${PRICE} | I keep the old price on the page for now and write to the paper about it on Monday`, 'May I also drop the old page? | I keep it']],
    ['the same with no word on the line', `Needs operator:\n${PRICE}\nDefault: I keep the old price on the page for now and write to the paper about it on Monday\nMay I also drop the old page?\nDefault: I keep it`,
      [`${PRICE} | I keep the old price on the page for now and write to the paper about it on Monday`, 'May I also drop the old page? | I keep it']],
    ['an order above points that ask', `Needs operator: ${PRICE}.\n- check the March letter\n- Which headline do you like?\nDefault: none`, [`${PRICE}. | none`, 'check the March letter | none', 'Which headline do you like? | none']],
    ['an order above points, with a default for each of these', `Needs operator: I need your call on the letter.\n- Should it go to Anna?\n- Which headline do you like?\nDefault: 1. yes, to Anna 2. the first one`,
      ['I need your call on the letter. | -', 'Should it go to Anna? | yes, to Anna', 'Which headline do you like? | the first one']],
    ['the same with the defaults as a list', `Needs operator: ${PRICE}.\n- check the March letter\n- Which headline do you like?\nDefault:\n- I read it again\n- the first one`,
      [`${PRICE}. | -`, 'check the March letter | I read it again', 'Which headline do you like? | the first one']],
    ['the same with one for the order too', `Needs operator: ${PRICE}.\n- check the March letter\n- Which headline do you like?\nDefault: 1. the old price 2. I read it again 3. the first one`,
      [`${PRICE}. | the old price`, 'check the March letter | I read it again', 'Which headline do you like? | the first one']],
    ['a need below a point that says "none"', 'Needs operator:\n- None.\n\nI still need your VAT number.', ['I still need your VAT number. | -']],
    ['a topic with a default of its own', `Needs operator: ${PRICE}\nDefault: the old price\n\nThe day of the letter\nDefault: Monday`, [each[0], 'The day of the letter | Monday']],
    ['a second question past a remark', `Needs operator: ${PRICE}\nDefault: the old price\n\nThe tests are green.\n\n${HEADLINE}\nDefault: the first one`, [`${each[0]} + The tests are green.`, each[1]]],
    ['topics below a line that only says that they follow', 'Needs operator: Decisions below\n- The new price\n- The headline\nDefault: none', ['The new price | none', 'The headline | none']],
    ['numbers below a heading', 'Needs operator: Before Friday\n1. The new price\n2. The headline\nDefault: none', ['The new price | none | Before Friday', 'The headline | none | Before Friday']],
    ['numbers below a question', `Needs operator: ${PRICE}\n1. it is 5 euros more\n2. it starts on Monday\nDefault: none`, [`${none[0]} | 1. it is 5 euros more\n2. it starts on Monday`]],
    ['a number before "none"', 'Needs operator:\n- 1. none\n- The headline\nDefault: none', ['The headline | none']],
    ['one question below "none for the code"', `Needs operator: none for the code.\n- ${PRICE}\nDefault: none`, [`${none[0]} | none for the code.`]],
    ['a list below "nothing urgent"', `Needs operator:\nNothing urgent.\n\n1. ${PRICE}\n2. ${HEADLINE}\nDefault: none`, none],
    ['a list below "none for the code"', `Needs operator: none for the code.\n\n1. ${PRICE}\n2. ${HEADLINE}\nDefault: none`, none.map((one) => `${one} | none for the code.`)],
    ['numbers of the agent behind some of the dashes', 'Needs operator:\n- Points 1 to 9 still stand\n- 10. Which clock the list uses\n- 11. Whether to pause the import\nDefault: all stays as it is',
      ['Points 1 to 9 still stand', '10. Which clock the list uses', '11. Whether to pause the import'].map((ask) => `${ask} | all stays as it is`)],
    ['numbers behind all of the dashes', `Needs operator:\n- 1. ${PRICE}\n- 2. The headline\nDefault:\n- 2. the first one\n- 1. the old price`, [each[0], 'The headline | the first one']],
    ['a table', `Needs operator:\n| Question | Now |\n|---|:--|\n| ${PRICE} | 5 euros |\nDefault: none`, ['| Question | Now | | none', `| ${PRICE} | 5 euros | | none`]],
    ['code alone', 'Needs operator:\n```bash\npnpm login\n```\nDefault: none', ['`pnpm login` | none']],
    ['code below a question', `Needs operator: Run this on the Studio:\n\`\`\`bash\npnpm login\npnpm publish\n\`\`\`\nDefault: none`, ['Run this on the Studio: | none | `pnpm login`\n`pnpm publish`']],
    ['code below a point', `Needs operator:\n- Run this on the Studio:\n  \`\`\`\n  pnpm login\n  \`\`\`\n- ${PRICE}\nDefault: none`, ['Run this on the Studio: | none | `pnpm login`', none[0]]],
  ])('ask what stands there: %s', (_how, lines, items) => {
    for (const state of ['NEEDS YOU', 'DONE']) expect(asks(lines, state), state).toMatchObject({ hadExplicitAskLine: true, items });
  });

  it.each<[string, string, string[]]>([
    ['a remark between a question and its default', `Needs operator:\n${PRICE}\n\nThe tests are tidy as well.\nDefault: none`, [`${none[0]} + The tests are tidy as well.`]],
    ['a list of what was done', `Needs operator:\n- ${PRICE}\n\nWhat I did:\n- tidied the tests\n- moved the logo`, [`${PRICE} | - + What I did:\n- tidied the tests\n- moved the logo`]],
    ['what follows the default', `Needs operator: ${PRICE}\nDefault: none\n\nPR: https://example.com/7\n---\nWritten by the shop agent`, [`${none[0]} + PR: https://example.com/7\n\nWritten by the shop agent`]],
    ['a question right below the default', `Needs operator: ${PRICE}\nDefault: the old price\nWhich day fits?`, [`${each[0]} + Which day fits?`]],
    ['what stands above the question', `The import took nine hours.\nNeeds operator: ${PRICE}\nDefault: none`, [`${none[0]} + The import took nine hours.`]],
    ['defaults that fit no question', `Needs operator:\n- ${PRICE}\n- ${HEADLINE}\n- Name the day\nDefault:\n- the old price\n- the first one`,
      [PRICE, HEADLINE, 'Name the day'].map((ask) => `${ask} | the old price; the first one`)],
    ['words above the defaults', `Needs operator:\n1. ${PRICE}\n2. ${HEADLINE}\nDefault: As in the old shop:\n1. the old price\n2. the first one`, each.map((one) => `${one} + Default: As in the old shop:`)],
  ])('show at the question above it what is none: %s', (_what, lines, items) => {
    expect(asks(lines).items).toEqual(items);
  });

  it('need nothing when they say so there', () => {
    for (const lines of ['Needs operator:\nnone\nDefault: none', '**Needs operator:**\n- None.\n**Default:**\n- none', 'Needs operator:\n\nnothing right now\n\nDefault: none']) {
      expect(asks(lines), lines).toMatchObject({ hadExplicitAskLine: true, items: [] });
    }
    for (const lines of ['none\nPR: https://example.com/7', 'nothing. The note of the shop must give the path and say whether the tool may read it.']) expect(asks(`Needs operator: ${lines}`, 'DONE').items, lines).toEqual([]);
  });

  it('say nothing of what is needed when nothing stands there', () => {
    for (const lines of ['Needs operator:\nDefault: none', '**Needs operator:**\n**Default:** none', 'Needs operator:']) expect(asks(lines), lines).toMatchObject({ hadExplicitAskLine: false, items: [] });
  });

  it('ask something when a question or a request stands behind "none"', () => {
    for (const [nothing, ask] of [['Nothing now.', 'Which of the two headlines do you prefer?'], ['None.', 'Tell me which colour you want.'], ['None tonight.', 'The release waits for your word.']]) {
      for (const state of ['RUNNING', 'DONE']) expect(asks(`Needs operator: ${nothing} ${ask}\nDefault: none`, state).items, ask).toEqual([`${ask} | none`]);
    }
    expect(asks('Needs operator: None. Please say what the price is.\nDefault: none').items).toEqual(['Please say what the price is. | none']);
  });

  it('ask under NEEDS YOU whatever is more than "none", and what begins with it is no new question under RUNNING and DONE', () => {
    for (const [words, ask] of [
      ['nothing new. Two things are still open: send the text, and say yes or no to the three posts.', 'Two things are still open: send the text, and say yes or no to the three posts.'],
      ['Nothing beyond your word on the new price'], ['None. I still need your VAT number.', 'I still need your VAT number.'], ['None. Let me know which headline you like.', 'Let me know which headline you like.'],
      ['None for the code. The price is still yours.'], ['No action needed for the code, the price is still yours.'], ['None. I tell you when it is live.', 'I tell you when it is live.'], ['Nothing for now, all checks are green.'],
      ['nothing new'], ['Nothing else.'], ['No approval yet.'], ['No reply from you so far.'], ['No decision yet. The shop waits.'],
    ]) {
      for (const state of ['NEEDS YOU', 'FAILED']) expect(asks(`Needs operator: ${words}`, state).items, words).toEqual([`${ask ?? words} | -`]);
    }
    for (const words of ['none', 'None.', 'nothing right now', 'No action needed.', 'No approval needed.', 'no open decisions', 'n/a', '-']) expect(asks(`Needs operator: ${words}\nDefault: none`).items, words).toEqual([]);
    for (const words of ['nothing new. Two things are still open.', 'Nothing beyond the two above', 'none until the import has ended', 'None. I tell you when it is live.', 'Nothing needed from you on these two points:\n- the price\n- the headline', 'none\n- tidied the tests\n- moved the logo']) {
      for (const state of ['RUNNING', 'DONE']) expect(asks(`Needs operator: ${words}\nDefault: none`, state).items, words).toEqual([]);
    }
  });

  it('ask under NEEDS YOU for what stands below "none" and its default, unless that is only a link', () => {
    expect(asks('Needs operator: none\nDefault: none\n\nI still need your VAT number.').items).toEqual(['I still need your VAT number. | -']);
    expect(asks(`Needs operator: none\nDefault: none\n\nPR: https://example.com/7\n\nTwo things:\n1. ${PRICE}\n2. ${HEADLINE}`).items).toEqual([`${PRICE} | - + PR: https://example.com/7`, `${HEADLINE} | -`]);
    expect(asks('Needs operator: none\nDefault: none\n\nPR: https://example.com/7').items).toEqual([]);
  });

  it('ask about what they name after "nothing needs your approval"', () => {
    for (const words of ['Nothing needs your approval except pricing.', 'Nothing needs your approval but pricing.', 'Nothing requires your input besides Dana.',
      'Nothing needs your approval excluding pricing.', 'Nothing needs your approval barring pricing.', 'Nothing needs your approval outside pricing.']) {
      for (const state of ['NEEDS YOU', 'RUNNING', 'DONE']) expect(asks(`Needs operator: ${words}`, state).items, `${state} ${words}`).toEqual([`${words} | -`]);
    }
    expect(asks('Needs operator: Nothing needs your approval until Monday').items).toHaveLength(1);
    for (const words of ['Nothing needs your sign-off right now.', 'Nothing needs your approval or input.', 'Nothing needs your approval and input.']) {
      for (const state of ['NEEDS YOU', 'RUNNING', 'DONE']) expect(asks(`Needs operator: ${words}`, state).items, `${state} ${words}`).toEqual([]);
    }
    // An order behind it counts all the same.
    expect(asks('Needs operator: Nothing needs your approval and please pick the day.').items).toHaveLength(1);
  });

  it('are read in no time when somebody builds a list that never ends', () => {
    const { items } = parseClosingBlock(`NEEDS YOU\nNeeds operator:\n${'- a\n'.repeat(1500)}Default:\n${'- b\n'.repeat(1400)}`, AT)!;
    expect(items).toHaveLength(1500);
  });

  it('lose no word, however they are mixed', () => {
    let seed = 20261225;
    const pick = <T>(all: readonly T[]): T => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
      return all[(seed >>> 16) % all.length];
    };
    for (let round = 0; round < 1500; round++) {
      let count = 0;
      const word = () => `w${++count}w`;
      const mark = pick(['- ', '* ', '1. ', '']);
      const inline = (leads: string[]) => `${pick(leads)}(1) take ${word()}; (2) ${pick(['none for', 'pick', 'nothing now,'])} ${word()}${pick([() => '', () => `; (3) say ${word()}`])()}`;
      const kinds: (() => string)[] = [
        () => `${mark && pick([mark, mark, '- ', `${count}. `])}${pick(['Approve the', 'Which', 'Please pick the', 'The'])} ${word()}${pick(['', '.', '?'])}`,
        () => `${pick(['', '   ', '- '])}Default: ${pick(['take', 'I use', ''])} ${word()}`, () => 'Default:', () => `**Default:** ${word()}`,
        () => '', () => '', () => `${pick(['About', 'For'])} ${word()}:`, () => `The tests of ${word()} are green.`, () => `   and ${word()} with it`,
        () => `PR: https://example.com/${word()}`, () => `\`\`\`\nrun ${word()}\n${word()}\n\`\`\``, () => '---', () => `### ${count}. Say yes to ${word()}`,
        () => `Needs operator: ${pick(['Which', 'Approve the'])} ${word()}`, () => 'Needs operator: none', () => `Needs operator: ${inline(['', 'About the shop: '])}`,
        () => `${mark}${pick(['none for', 'none until', 'Nothing. It is'])} ${word()}`, () => `Default: ${inline(['', 'As before: '])}`, () => `Default: ${pick(['none,', 'wait', 'nothing.'])} ${word()}`,
        () => `Default ${1 + (count % 3)}: ${word()}`, () => `Proposed default: ${word()}`, () => `${1 + (count % 3)}. ${word()} (default: ${word()})`, () => `Pick a ${word()}:`,
        () => `I go on with ${word()}.`, () => `| ${word()} | ${word()} |`, () => `> ${word()} said so`, () => `**${word()}**`, () => `(a) ${word()} by 18:00 today`,
      ];
      const lines = [`Needs operator:${pick([() => '', () => ` Approve ${word()}`, () => ` ${inline([''])}`, () => ` ${pick(['', 'Two things: '])}${mark}Approve ${word()}`])()}`, `${mark}Approve the ${word()}`, ...Array.from({ length: 1 + (round % 9) }, () => pick(kinds)())];
      const text = `${pick(['NEEDS YOU', 'FAILED', 'RUNNING', 'DONE'])}\n${lines.join('\n')}`;
      const shown = parseClosingBlock(text, AT)!.items.map(({ ask, context, beside, defaultAction, defaultNote }) => [ask, context, beside, defaultAction, defaultNote].join('\n')).join('\n');
      expect(Array.from({ length: count }, (_, i) => `w${i + 1}w`).filter((one) => !shown.includes(one)), text).toEqual([]);
    }
  });
});
