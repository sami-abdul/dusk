import { afterEach, describe, expect, it } from 'vitest';
import {
  cleanMaskedCard,
  cleanMaskedText,
  isSafeRestorableUrl,
  restoreSafeLinksFromText,
  stripMaskedMarkdownLinks,
  type LocalLinkSource,
} from '../collectors/t3-sign-in-links.js';
import { collectFromT3, forgetKeptThreads } from '../collectors/t3.js';
import { loadConfig } from '../config.js';
import {
  anotherMachine,
  at,
  cleanUp,
  database,
  dusk,
  listed,
  NEEDS,
  ownHistory,
  said,
} from './fixtures/linked-machine.js';

afterEach(cleanUp);

const LINEAR_1 = 'https://linear.app/acme/issue/LFG-1/fix-header';
const LINEAR_2 = 'https://linear.app/acme/issue/LFG-2/align-footer';
const MASKED_LINEAR = 'https://linear.[masked:high-entropy]';

describe('masked link safety and restoration', () => {
  it('accepts ordinary work URLs and refuses credentials, secret params, tokens, webhooks, and auth paths', () => {
    for (const safe of [
      LINEAR_1,
      'https://github.com/org/repo/pull/214#issuecomment-456',
      'https://docs.google.com/document/d/1aBcDeFgHiJkLmNoPqRsTuVwXyZ/edit?tab=t.0',
      'https://en.wikipedia.org/wiki/Foo_(bar)',
      'http://localhost:3000/docs/guide',
    ]) {
      expect(isSafeRestorableUrl(safe), safe).toBe(true);
    }

    for (const unsafe of [
      'https://user:pass@linear.app/acme/issue/LFG-1',
      'https://linear.app/acme/issue/LFG-1?token=abc123',
      'https://linear.app/acme/issue/LFG-1?access_token=abc123',
      'https://linear.app/acme/issue/LFG-1?api_key=abc123',
      'https://linear.app/acme/issue/LFG-1?secret=abc123',
      'https://linear.app/acme/issue/LFG-1?X-Amz-Signature=deadbeef',
      'https://linear.app/acme/issue/LFG-1?X-Amz-Credential=AKIAEXAMPLE',
      'https://linear.app/acme/issue/LFG-1?key=abc123',
      'https://linear.app/acme/issue/LFG-1?sig=abc123',
      'https://linear.app/acme/issue/LFG-1?code=abc123',
      'https://linear.app/acme/issue/LFG-1?ticket=abc123',
      'https://linear.app/acme/issue/LFG-1#access_token=abc123',
      'https://linear.app/acme/issue/LFG-1#/cb?token=abc123',
      'https://example.com/' + 'ghp_' + '1234567890abcdef'.repeat(2) + '1234',
      'https://example.com/' + ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'abc123def456'].join('.'),
      'https://example.com/' + 'lin_api_' + '1234567890abcdefghij1234',
      'https://example.com/' + 'sk-proj-' + '1234567890abcdefghij1234',
      'https://example.com/' + 'ghp_' + '%31234567890abcdef'.repeat(1) + '1234567890abcdef1234',
      'https://hooks.slack.com/services/' + ['T00000000', 'B00000000', 'X'.repeat(24)].join('/'),
      'https://discord.com/api/' + 'webhooks/123456789/abcdef123456',
      'https://example.com/reset-password/9f8e7d6c5b4a32109f8e7d6c5b4a3210',
      'https://example.com/magic-link/9f8e7d6c5b4a32109f8e7d6c5b4a3210',
      'javascript:alert(1)',
      MASKED_LINEAR,
    ]) {
      expect(isSafeRestorableUrl(unsafe), unsafe).toBe(false);
    }
  });

  it('restores safe Markdown and bare links, disambiguates by label, and refuses tokens and non-URL masks', () => {
    const masked = `Check [LFG-1](${MASKED_LINEAR}) and [LFG-2](${MASKED_LINEAR}), plus ${MASKED_LINEAR}.`;
    const whole = `Check [LFG-1](${LINEAR_1}) and [LFG-2](${LINEAR_2}), plus https://linear.app/acme/issue/LFG-1/fix-header.`;
    // Two distinct Linear URLs exist in wholeText: Markdown links disambiguate by label, while the ambiguous bare link stays masked.
    expect(restoreSafeLinksFromText(masked, whole)).toBe(
      `Check [LFG-1](${LINEAR_1}) and [LFG-2](${LINEAR_2}), plus ${MASKED_LINEAR}.`
    );

    // A single unique bare URL restores cleanly while keeping trailing sentence punctuation.
    expect(restoreSafeLinksFromText(`See ${MASKED_LINEAR}.`, `See ${LINEAR_1}.`)).toBe(`See ${LINEAR_1}.`);

    // Never restore [masked:token] or non-URL [masked:high-entropy] prose.
    expect(
      restoreSafeLinksFromText(
        `Secret [masked:high-entropy] and [Key](https://example.com/[masked:token])`,
        `Secret my-private-phrase and [Key](https://example.com/${'ghp_' + '1234567890abcdef'.repeat(2) + '1234'})`
      )
    ).toBe(`Secret [masked:high-entropy] and [Key](https://example.com/[masked:token])`);

    // A secret-bearing URL is never restored; cleanMaskedText drops the broken Markdown link to its words.
    const secretMasked = `Open [Admin](https://example.com/run?[masked:high-entropy]) now`;
    const secretWhole = `Open [Admin](https://example.com/run?token=supersecret123) now`;
    expect(restoreSafeLinksFromText(secretMasked, secretWhole)).toBe(secretMasked);
    expect(cleanMaskedText(secretMasked, secretWhole)).toBe('Open Admin now');
  });

  it('strips broken Markdown links including truncated ones while leaving code blocks and bare links alone', () => {
    expect(stripMaskedMarkdownLinks(`Fix [LFG-1](${MASKED_LINEAR}) today`)).toBe('Fix LFG-1 today');
    expect(stripMaskedMarkdownLinks(`Fix [LFG-1](https://linear.[masked:high-en…`)).toBe('Fix LFG-1');
    expect(stripMaskedMarkdownLinks(`Bare ${MASKED_LINEAR} stays`)).toBe(`Bare ${MASKED_LINEAR} stays`);
    const withCode = [
      'Outside [LFG-1](https://linear.[masked:high-entropy])',
      'Inline `[LFG-2](https://linear.[masked:high-entropy])`',
      '```md',
      '[LFG-3](https://linear.[masked:high-entropy])',
      '```',
    ].join('\n');
    expect(stripMaskedMarkdownLinks(withCode)).toBe([
      'Outside LFG-1',
      'Inline `[LFG-2](https://linear.[masked:high-entropy])`',
      '```md',
      '[LFG-3](https://linear.[masked:high-entropy])',
      '```',
    ].join('\n'));

    // Bounded linear time on adversarial brackets.
    const started = performance.now();
    const evil = '['.repeat(50_000) + `https://linear.${'[masked:high-entropy]'}`;
    expect(stripMaskedMarkdownLinks(evil)).toBe(evil);
    expect(performance.now() - started).toBeLessThan(200);
  });

  it('shows link words without the link when unpaired, and restores whole safe links when paired with itself', async () => {
    const maskedTitle = `Ship [LFG-1](${MASKED_LINEAR})`;
    const wholeTitle = `Ship [LFG-1](${LINEAR_1})`;
    const secretMask = 'https://example.com/auth?[masked:high-entropy]';
    const secretReal = 'https://example.com/auth?token=do-not-reveal-12345';
    const maskedBody = [
      `Ready on [LFG-1](${MASKED_LINEAR}) and [LFG-2](${MASKED_LINEAR}).`,
      `Also see [Private](${secretMask}) and https://github.com/acme/[masked:high-entropy].`,
      '',
      NEEDS(`Approve [LFG-1](${MASKED_LINEAR}) for release?`),
    ].join('\n');
    const wholeBody = [
      `Ready on [LFG-1](${LINEAR_1}) and [LFG-2](${LINEAR_2}).`,
      `Also see [Private](${secretReal}) and https://github.com/acme/dusk/pull/42.`,
      '',
      NEEDS(`Approve [LFG-1](${LINEAR_1}) for release?`),
    ].join('\n');

    // 1. Unpaired: this computer has only its history reader.
    const ownUnpaired = ownHistory();
    ownUnpaired.hold(listed('lfg', maskedTitle), [said('ask-1', 'assistant', maskedBody, 1)]);
    const unpaired = await dusk(null, database(), ownUnpaired.config);
    await unpaired.sync.syncNow();
    const snapUnpaired = (await unpaired.call('GET', '/snapshot')).body;
    const cardUnpaired = snapUnpaired.cards.find((c: { threadId: string }) => c.threadId === 'lfg');
    expect(cardUnpaired.threadTitle).toBe('Ship LFG-1');
    expect(cardUnpaired.title).toBe('Ship LFG-1: Approve LFG-1 for release?');
    expect(cardUnpaired.summary).toBe('Approve LFG-1 for release?');
    expect(cardUnpaired.items[0].ask).toBe('Approve LFG-1 for release?');
    expect(cardUnpaired.body).toContain('Ready on LFG-1 and LFG-2.');
    expect(cardUnpaired.body).toContain('Also see Private and https://github.com/acme/[masked:high-entropy].');
    expect(cardUnpaired.body).not.toContain('do-not-reveal');
    expect(snapUnpaired.workstreams.find((w: { threadId: string }) => w.threadId === 'lfg')?.title).toBe('Ship LFG-1');
    const tlUnpaired = (await unpaired.call('GET', '/threads/lfg/messages')).body.messages;
    expect(tlUnpaired[0].text).toContain('Ready on LFG-1 and LFG-2.');
    expect(tlUnpaired[0].text).not.toContain('do-not-reveal');

    // 2. Paired with itself: whole safe links come from T3's own connection, while the token URL is still refused.
    const t3 = await anotherMachine('studio', 'Studio');
    t3.hold(listed('lfg', wholeTitle), [said('ask-1', 'assistant', wholeBody, 1)]);
    const ownPaired = ownHistory('studio');
    ownPaired.hold(listed('lfg', maskedTitle), [said('ask-1', 'assistant', maskedBody, 1)]);
    const paired = await dusk(t3, database(), { ...ownPaired.config, t3EnvironmentId: 'studio' });
    await paired.shows(wholeTitle);
    await paired.sync.syncNow();
    const snapPaired = (await paired.call('GET', '/snapshot')).body;
    const cardPaired = snapPaired.cards.find((c: { threadId: string }) => c.threadId === 'lfg');
    expect(cardPaired.threadTitle).toBe(wholeTitle);
    expect(cardPaired.summary).toBe(`Approve [LFG-1](${LINEAR_1}) for release?`);
    expect(cardPaired.items[0].ask).toBe(`Approve [LFG-1](${LINEAR_1}) for release?`);
    expect(cardPaired.body).toContain(`Ready on [LFG-1](${LINEAR_1}) and [LFG-2](${LINEAR_2}).`);
    expect(cardPaired.body).toContain('Also see Private and https://github.com/acme/dusk/pull/42.');
    expect(cardPaired.body).not.toContain('do-not-reveal');
    expect(snapPaired.workstreams.find((w: { threadId: string }) => w.threadId === 'lfg')?.title).toBe(wholeTitle);

    const tlPaired = (await paired.call('GET', '/threads/lfg/messages')).body.messages;
    expect(tlPaired[0].text).toContain(`Ready on [LFG-1](${LINEAR_1}) and [LFG-2](${LINEAR_2}).`);
    expect(tlPaired[0].text).toContain('Also see Private and https://github.com/acme/dusk/pull/42.');
    expect(tlPaired[0].text).not.toContain('do-not-reveal');
    const singlePaired = (await paired.call('GET', '/threads/lfg/messages/ask-1')).body.message;
    expect(singlePaired.text).toContain(`[LFG-1](${LINEAR_1})`);
    expect(singlePaired.text).not.toContain('do-not-reveal');
  });

  it('keeps closed cards closed across upgrades and pairing without mutating keptThreads', async () => {
    const maskedTitle = `Track [LFG-1](${MASKED_LINEAR})`;
    const wholeTitle = `Track [LFG-1](${LINEAR_1})`;
    const maskedBody = NEEDS(`Close [LFG-1](${MASKED_LINEAR})?`);
    const wholeBody = NEEDS(`Close [LFG-1](${LINEAR_1})?`);
    const own = ownHistory();
    own.hold(listed('stay-closed', maskedTitle), [said('ask-c', 'assistant', maskedBody, 1)]);
    const cfg = { ...loadConfig(), ...own.config };

    // First sync without localLinks: produces cleaned display text while keeping keptThreads raw.
    const first = await collectFromT3(cfg, new Map());
    expect(first.cards).toHaveLength(1);
    expect(first.cards[0].summary).toBe('Close LFG-1?');
    const fpUnpaired = first.cards[0].fingerprint;

    // Second sync WITH localLinks on the exact same warm keptThreads cache: restores full link AND keeps exact fingerprint!
    const source: LocalLinkSource = {
      paired: () => true,
      threadTitle: (id) => (id === 'stay-closed' ? wholeTitle : null),
      messageText: async (id, msgId) => (id === 'stay-closed' && msgId === 'ask-c' ? wholeBody : null),
    };
    const second = await collectFromT3(cfg, new Map(), undefined, undefined, { localLinks: source });
    expect(second.cards).toHaveLength(1);
    expect(second.cards[0].fingerprint).toBe(fpUnpaired);
    expect(second.cards[0].threadTitle).toBe(wholeTitle);
    expect(second.cards[0].summary).toBe(`Close [LFG-1](${LINEAR_1})?`);
    forgetKeptThreads(cfg);

    // An already-stored closed card with masked text in SQLite does not reopen and renders clean via snapshot.
    const d = await dusk(null, database(), own.config);
    d.store.upsertCard({
      ...first.cards[0],
      status: 'done',
      resolvedAt: at(2),
      resolutionNote: 'marked done in inbox',
      title: `${maskedTitle}: Close [LFG-1](${MASKED_LINEAR})?`,
      threadTitle: maskedTitle,
      summary: `Close [LFG-1](${MASKED_LINEAR})?`,
      body: maskedBody,
      items: [{ ...first.cards[0].items[0], ask: `Close [LFG-1](${MASKED_LINEAR})?` }],
    });
    await d.sync.syncNow();
    const snap = (await d.call('GET', '/snapshot')).body;
    const stored = snap.cards.filter((c: { threadId: string }) => c.threadId === 'stay-closed');
    expect(stored).toHaveLength(1);
    expect(stored[0].status).toBe('done');
    expect(stored[0].title).toBe('Track LFG-1: Close LFG-1?');
    expect(stored[0].summary).toBe('Close LFG-1?');
    expect(stored[0].items[0].ask).toBe('Close LFG-1?');

    // cleanMaskedCard also strips a 90-char truncated masked link at the end of a stored card title.
    const truncated = cleanMaskedCard({
      title: `Track LFG-1: Close [LFG-1](https://linear.[masked:high-en…`,
      threadTitle: maskedTitle,
      sender: maskedTitle,
      summary: `Close [LFG-1](${MASKED_LINEAR})?`,
      body: maskedBody,
      recommendedDefault: null,
      items: [],
      metadata: {},
    });
    expect(truncated.title).toBe('Track LFG-1: Close LFG-1');
  });
});
