import { describe, expect, it } from 'vitest';
import {
  detectNumericColumns,
  filterRows,
  isNumericLike,
  nextSortDirection,
  parseDelimited,
  parseRecords,
  sniffDelimiter,
  sortRows,
  toDelimited,
  toMarkdownTable,
  toNumber,
} from '../csv';
import {
  buildPreviewDocument,
  classifyLocalPath,
  exceedsLineBudget,
  fileNameOf,
  isLocalMediaPath,
  looksLikeDiff,
  looksLikeHtmlDocument,
  splitLocalMedia,
  stripClosingBlock,
  stripDraftBlocks,
} from '../text';

describe('RFC 4180 delimited parser', () => {
  it('parses quoted fields with delimiters, doubled quotes and line breaks', () => {
    const text =
      'name,note,amount\r\n"Partner One","said ""yes"", then left",1200\r\n"Contact A","line one\nline two",-45.5\r\n';
    expect(parseRecords(text, ',')).toEqual([
      ['name', 'note', 'amount'],
      ['Partner One', 'said "yes", then left', '1200'],
      ['Contact A', 'line one\nline two', '-45.5'],
    ]);
  });

  it('keeps empty fields, a trailing empty field, bare CR line ends and a byte order mark', () => {
    expect(parseRecords('\uFEFFa,b,c\r1,,\r,2,', ',')).toEqual([
      ['a', 'b', 'c'],
      ['1', '', ''],
      ['', '2', ''],
    ]);
    // No trailing newline still ends the last record; blank lines are dropped
    expect(parseRecords('a,b\n\n1,2', ',')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    // A quote that opens mid-field is a literal character
    expect(parseRecords('size,label\n5" pipe,ok', ',')).toEqual([
      ['size', 'label'],
      ['5" pipe', 'ok'],
    ]);
  });

  it('sniffs comma, tab, semicolon and pipe without counting delimiters inside quotes', () => {
    expect(sniffDelimiter('a,b,c\n1,2,3\n4,5,6')).toBe(',');
    expect(sniffDelimiter('a\tb\tc\n1\t2\t3')).toBe('\t');
    expect(sniffDelimiter('a;b;c\n1;2;3\n4;5;6')).toBe(';');
    expect(sniffDelimiter('a|b\n1|2')).toBe('|');
    // Commas live only inside quotes: the real delimiter is the semicolon
    expect(sniffDelimiter('name;note\n"One, Two";"x, y"\n"Three";"z"')).toBe(';');
    // A single column falls back to comma
    expect(sniffDelimiter('just one column\nvalue')).toBe(',');
  });

  it('pads ragged rows, names blank headers and finds numeric columns', () => {
    const parsed = parseDelimited('item,,qty,price\nPump,blue,2,"1,250.00"\nValve,,10,$45\nSeal\n');
    expect(parsed.header).toEqual(['item', 'Column 2', 'qty', 'price']);
    expect(parsed.rows).toEqual([
      ['Pump', 'blue', '2', '1,250.00'],
      ['Valve', '', '10', '$45'],
      ['Seal', '', '', ''],
    ]);
    expect(parsed.numeric).toEqual([false, false, true, true]);
    expect(parseDelimited('').rows).toEqual([]);
    expect(parseDelimited('a\tb\n1\t2', '\t').delimiter).toBe('\t');
  });

  it('reads numbers the way people write them', () => {
    for (const ok of ['12', '-3.5', '+7', '1,250.00', '$45', '€1,200', '85%', '(120)', '3.2k', '.5']) {
      expect(isNumericLike(ok), ok).toBe(true);
    }
    for (const no of ['', 'abc', '12 units', '2026-12-18', '1,2,3', 'v2', '-', 'N/A']) {
      expect(isNumericLike(no), no).toBe(false);
    }
    expect(toNumber('1,250.00')).toBe(1250);
    expect(toNumber('(120)')).toBe(-120);
    expect(toNumber('-$45')).toBe(-45);
    expect(toNumber('$-45')).toBe(-45);
    expect(toNumber('3.2k')).toBe(3200);
    expect(toNumber('85%')).toBe(85);
    expect(detectNumericColumns([['', 'x'], ['', 'y']], 2)).toEqual([false, false]);
  });

  it('sorts in three states, numerically where the column is numeric, with blanks last', () => {
    const rows = [
      ['b', '10'],
      ['a', '9'],
      ['c', ''],
      ['d', '100'],
    ];
    expect(nextSortDirection(null)).toBe('asc');
    expect(nextSortDirection('asc')).toBe('desc');
    expect(nextSortDirection('desc')).toBe(null);
    expect(sortRows(rows, 1, 'asc', true).map((r) => r[0])).toEqual(['a', 'b', 'd', 'c']);
    expect(sortRows(rows, 1, 'desc', true).map((r) => r[0])).toEqual(['d', 'b', 'a', 'c']);
    expect(sortRows(rows, 0, 'desc', false).map((r) => r[0])).toEqual(['d', 'c', 'b', 'a']);
    expect(sortRows(rows, 1, null, true)).toBe(rows);
    // Text sort treats embedded numbers naturally
    expect(sortRows([['item 10'], ['item 2']], 0, 'asc', false).map((r) => r[0])).toEqual([
      'item 2',
      'item 10',
    ]);
  });

  it('filters by any cell and writes CSV and Markdown back out', () => {
    const header = ['name', 'note'];
    const rows = [
      ['Partner One', 'said "yes", then left'],
      ['Contact A', 'two\nlines | piped'],
    ];
    expect(filterRows(rows, 'PARTNER')).toEqual([rows[0]]);
    expect(filterRows(rows, '  ')).toBe(rows);
    const csv = toDelimited(header, rows);
    expect(csv).toBe('name,note\nPartner One,"said ""yes"", then left"\nContact A,"two\nlines | piped"');
    expect(parseDelimited(csv).rows).toEqual(rows);
    expect(toMarkdownTable(header, rows, [false, true])).toBe(
      '| name | note |\n| --- | ---: |\n| Partner One | said "yes", then left |\n| Contact A | two lines \\| piped |'
    );
  });

  it('handles very large CSVs without blowing the call stack and bounds rows safely', () => {
    const lines = ['a,b'];
    for (let i = 0; i < 150_000; i++) lines.push(`${i},v`);
    const parsed = parseDelimited(lines.join('\n'));
    expect(parsed.header).toEqual(['a', 'b']);
    expect(parsed.rows.length).toBe(20_000);
    expect(parsed.totalRows).toBe(150_000);
    expect(parsed.truncated).toBe(true);
    expect(parsed.numeric).toEqual([true, false]);

    // 201-column input reports column truncation explicitly
    const wideHeader = Array.from({ length: 201 }, (_, i) => `c${i}`).join(',');
    const wideRow = Array.from({ length: 201 }, (_, i) => `${i}`).join(',');
    const wide = parseDelimited(`${wideHeader}\n${wideRow}`);
    expect(wide.header.length).toBe(200);
    expect(wide.totalCols).toBe(201);
    expect(wide.truncatedCols).toBe(true);
  });
});

describe('agent message text helpers', () => {
  it('strips the closing status block and keeps everything before it', () => {
    const body = [
      'Both options are ready.',
      '',
      '| Option | Cost |',
      '| --- | ---: |',
      '| A | 10 |',
      '',
      'NEEDS YOU',
      'Needs operator: pick the rollout order',
      'Default: start with option A at 18:00 PKT',
      'Needs operator: confirm the budget',
      'Default: wait',
    ].join('\n');
    expect(stripClosingBlock(body)).toBe(
      ['Both options are ready.', '', '| Option | Cost |', '| --- | ---: |', '| A | 10 |'].join('\n')
    );
    expect(stripClosingBlock('All checks passed.\n\nDONE\nNeeds operator: none\nDefault: none\n')).toBe(
      'All checks passed.'
    );
  });

  it('leaves a state word inside a code fence alone and only strips the real closing block', () => {
    const body = [
      'Here is the template:',
      '```text',
      'NEEDS YOU',
      'Needs operator: example ask',
      'Default: wait',
      '```',
      'Ship it.',
      '',
      'NEEDS YOU',
      'Needs operator: approve the release',
      'Default: wait',
    ].join('\n');
    const stripped = stripClosingBlock(body);
    expect(stripped).toContain('Needs operator: example ask');
    expect(stripped).not.toContain('approve the release');
    expect(stripped.endsWith('Ship it.')).toBe(true);

    const onlyExample = ['Template:', '~~~', 'DONE', 'Needs operator: none', '~~~', 'Thanks.'].join('\n');
    expect(stripClosingBlock(onlyExample)).toBe(onlyExample);
  });

  it('does not strip a state word followed by ordinary prose', () => {
    const prose = 'Status so far:\nDONE\nThe next phase starts tomorrow and covers the import.';
    expect(stripClosingBlock(prose)).toBe(prose);
    expect(stripClosingBlock('No closing block here.')).toBe('No closing block here.');
    expect(stripClosingBlock('')).toBe('');
  });

  it('drops only the draft blocks a draft card already shows', () => {
    const draft = 'Hi Partner One, confirming Thursday at 15:00.\nI will share the agenda the day before.';
    const body = [
      'Partner One asked to confirm the call. Here is the message for you to send.',
      '',
      '**Draft for Partner One, WhatsApp**',
      draft,
      '',
      'Used: the calendar hold from Monday',
    ].join('\n');
    expect(stripDraftBlocks(body, [draft])).toBe(
      'Partner One asked to confirm the call. Here is the message for you to send.\n\nUsed: the calendar hold from Monday'
    );
    // A second draft for someone else is not the one on screen, so it stays.
    const two = `${body}\n\n**Draft for Contact A, Email**\nHello Contact A, the notes are attached.`;
    const stripped = stripDraftBlocks(two, [draft]);
    expect(stripped).not.toContain('confirming Thursday');
    expect(stripped).toContain('**Draft for Contact A, Email**');
    expect(stripped).toContain('the notes are attached.');
    // No matching block, an edited draft, or an ask that is only the draft: nothing is lost.
    expect(stripDraftBlocks(body, ['Some other text'])).toBe(body);
    expect(stripDraftBlocks('No draft here.', [draft])).toBe('No draft here.');
    const onlyDraft = `**Draft for Partner One, WhatsApp**\n${draft}`;
    expect(stripDraftBlocks(onlyDraft, [draft])).toBe(onlyDraft);
    // A card with several drafts shows each of them by itself.
    expect(stripDraftBlocks(`${two}\n\nWhich one first?`, [draft, 'Hello Contact A, the notes are attached.\n\nWhich one first?'])).toBe(
      'Partner One asked to confirm the call. Here is the message for you to send.\n\nUsed: the calendar hold from Monday'
    );
    const onlyDrafts = `${onlyDraft}\n\n**Draft for Contact A, Email**\nHello Contact A.`;
    expect(stripDraftBlocks(onlyDrafts, [draft, 'Hello Contact A.'])).toBe(onlyDrafts);
    // Those in a list take their numbers along.
    expect(stripDraftBlocks(`Two to send.\n\n1. ${onlyDraft}\n\n2. **Draft for Contact A, Email**\n\nHello Contact A.\n\nUsed: the notes`,
      [draft, 'Hello Contact A.'])).toBe('Two to send.\n\nUsed: the notes');
    expect(stripDraftBlocks(body, [''])).toBe(body);
  });

  it('finds local media paths in prose and ignores URLs', () => {
    expect(classifyLocalPath('/tmp/a/shot.PNG')).toBe('image');
    expect(classifyLocalPath('/tmp/a/data.tsv')).toBe('table');
    expect(classifyLocalPath('/tmp/a/page.htm')).toBe('html');
    expect(classifyLocalPath('/tmp/a/notes.pdf')).toBe(null);

    expect(splitLocalMedia('See /srv/out/shot-1.png and /srv/out/rows.csv.')).toEqual([
      { type: 'text', value: 'See ' },
      { type: 'media', path: '/srv/out/shot-1.png', kind: 'image' },
      { type: 'text', value: ' and ' },
      { type: 'media', path: '/srv/out/rows.csv', kind: 'table' },
      { type: 'text', value: '.' },
    ]);
    const url = 'Hosted at https://files.example/out/shot.png for now';
    expect(splitLocalMedia(url)).toEqual([{ type: 'text', value: url }]);
    // A bare file name or a root-level file is not a path worth resolving
    expect(splitLocalMedia('open shot.png or /shot.png')).toEqual([
      { type: 'text', value: 'open shot.png or /shot.png' },
    ]);
    expect(isLocalMediaPath(' /srv/out/report.html ')).toBe(true);
    expect(isLocalMediaPath('/srv/out/report.html and more')).toBe(false);
    expect(isLocalMediaPath('/srv/out/report.pdf')).toBe(false);
    expect(fileNameOf('/srv/out/shot-1.png')).toBe('shot-1.png');
    expect(fileNameOf('/api/media?path=%2Fsrv%2Fa.png')).toBe('media');
  });

  it('folds only messages longer than the line budget', () => {
    expect(exceedsLineBudget(Array(14).fill('short').join('\n'))).toBe(false);
    expect(exceedsLineBudget(Array(15).fill('short').join('\n'))).toBe(true);
    // One long paragraph wraps past the budget
    expect(exceedsLineBudget('word '.repeat(260))).toBe(true);
    expect(exceedsLineBudget('word '.repeat(40))).toBe(false);
  });

  it('recognises HTML documents and unified diffs', () => {
    expect(looksLikeHtmlDocument('<!DOCTYPE html>\n<html><body>Hi</body></html>')).toBe(true);
    expect(looksLikeHtmlDocument('  <html lang="en"><head></head></html>')).toBe(true);
    expect(looksLikeHtmlDocument('<div>fragment</div>')).toBe(false);
    expect(looksLikeDiff('@@ -1,2 +1,2 @@\n-old\n+new')).toBe(true);
    expect(looksLikeDiff('- a bullet\n+ another')).toBe(false);
  });

  it('puts a no-network policy first in every preview document', () => {
    const off = buildPreviewDocument('<!doctype html><html><head><title>x</title></head><body>Hi</body></html>', false);
    expect(off).toMatch(/^<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="[^"]*"><\/head><body>/);
    expect(off).toContain("connect-src 'none'");
    expect(off).toContain("script-src 'none'");
    expect(off).toContain("default-src 'none'");
    expect(off).toContain("frame-src 'none'");

    const on = buildPreviewDocument('<html><body><script>1</script></body></html>', true);
    expect(on).toContain("script-src 'unsafe-inline'");
    expect(on).toContain("connect-src 'none'");
    expect(on.indexOf('Content-Security-Policy')).toBeLessThan(on.indexOf('<script>'));
    expect(on).toMatch(/^<!doctype html><html><head><meta http-equiv="Content-Security-Policy"/);

    const doctypeOnly = buildPreviewDocument('<!doctype html><p>Hi</p>', false);
    expect(doctypeOnly).toMatch(/^<!doctype html><html><head><meta http-equiv="Content-Security-Policy"/);

    const fragment = buildPreviewDocument('<p>Hi</p>', false);
    expect(fragment).toMatch(/^<!doctype html><html><head><meta http-equiv="Content-Security-Policy"/);

    // Must NEVER confuse <header> with <head> or allow quoted `>` inside <html>/<head> or <!--> to swallow CSP
    for (const tricky of [
      '<!doctype html><header><h1>Banner</h1></header><main>Body</main>',
      '<html data-x=">"><body><img src="http://127.0.0.1:9999/x"></body></html>',
      '<html><head data-x=">"><style>body{background:url(http://127.0.0.1:9999/b)}</style></head><body>Hi</body></html>',
      '<!--><img src="http://127.0.0.1:9999/c">',
    ]) {
      const built = buildPreviewDocument(tricky, true);
      expect(built).toMatch(/^<!doctype html><html><head><meta http-equiv="Content-Security-Policy"[^>]*><\/head><body>/);
      expect(built.indexOf('</head>')).toBeLessThan(built.indexOf('<body>'));
    }

    // Strips meta refresh navigation attempts quote-aware
    const withRefresh = buildPreviewDocument(
      '<html><head><meta http-equiv="refresh" content="0;url=http://127.0.0.1:9999/leak" data-q=">"></head><body>Hi</body></html>',
      false
    );
    expect(withRefresh.toLowerCase()).not.toContain('http-equiv="refresh"');
  });
});
