import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hashDecisionItem, sha256Hex } from '@dusk/shared/decisions';
import type { AskItem } from '@dusk/shared/types';
import { withReading } from '../asks/on-card.js';
import {
  cleanMaskedCard,
  cleanMaskedText,
  isSafeRestorableUrl,
  restoreSafeLinksFromText,
  restoreTimelineLinks,
  stripMaskedMarkdownLinks,
  type LocalLinkSource,
} from '../collectors/t3-sign-in-links.js';
import { collectFromT3, forgetKeptThreads } from '../collectors/t3.js';
import { loadConfig } from '../config.js';
import type { CommsItem, InboxCard, NeedsOperatorItem } from '../types.js';
import {
  anotherMachine,
  at,
  cleanUp,
  cleanup,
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

/** A fake `t3` CLI script that accepts every local send without touching any real T3 binary. */
function fakeT3Cli(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fake-t3-cli-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 't3');
  writeFileSync(
    bin,
    '#!/usr/bin/env node\nconsole.log(JSON.stringify({ ok: true, messageId: "msg-sent-" + Date.now() }));\n',
    'utf8'
  );
  chmodSync(bin, 0o755);
  return bin;
}

describe('masked link safety and restoration', () => {
  it('accepts ordinary work URLs and refuses credentials, secret params, fragments, tokens, webhooks, capability IDs, and sensitive paths', () => {
    for (const safe of [
      LINEAR_1,
      'https://linear.app/acme/issue/LFG-1/fix-header-scroll-2026',
      'https://github.com/org/repo/pull/42/Update-Header-Layout-v2',
      'https://github.com/org/repo/pull/214#issuecomment-456',
      'https://github.com/org/repo/commit/a1b2c3d4e5f67890abcdef1234567890abcdef12',
      'https://app.plane.so/acme/projects/550e8400-e29b-41d4-a716-446655440000/issues/12',
      'https://docs.example.com/guides/getting-started#step-2',
      'https://en.wikipedia.org/wiki/Foo_(bar)',
      'http://localhost:3000/docs/guide',
    ]) {
      expect(isSafeRestorableUrl(safe), safe).toBe(true);
    }

    for (const unsafe of [
      // Credentials & secret query params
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
      'https://linear.app/acme/issue/LFG-1?rlkey=abc123',
      'https://linear.app/acme/issue/LFG-1?resourcekey=abc123',
      'https://linear.app/acme/issue/LFG-1?access_key=abc123',
      'https://linear.app/acme/issue/LFG-1?signing_key=abc123',
      'https://linear.app/acme/issue/LFG-1?k=abc123',
      'https://linear.app/acme/issue/LFG-1?s=abc123',
      'https://linear.app/acme/issue/LFG-1?t=abc123',
      'https://linear.app/acme/issue/LFG-1?p=abc123',
      'https://linear.app/acme/issue/LFG-1?st=abc123',
      'https://linear.app/acme/issue/LFG-1?GoogleAccessId=svc@example.iam',
      'https://linear.app/acme/issue/LFG-1?key_id=kid123',
      'https://linear.app/acme/issue/LFG-1?v=k9X2mP8vQ4nR7tL3wZ6bY1cH5jF0',
      // Non-trivial / secret fragments (including without '=')
      'https://linear.app/acme/issue/LFG-1#access_token=abc123',
      'https://linear.app/acme/issue/LFG-1#/cb?token=abc123',
      'https://example.com/note#secret-key',
      'https://example.com/note#eyJhbGciOiJIUzI1NiJ9',
      'https://example.com/note#k9X2mP8vQ4nR7tL3wZ6bY1cH5jF0',
      // Embedded tokens & JWTs
      'https://example.com/' + 'ghp_' + '1234567890abcdef'.repeat(2) + '1234',
      'https://example.com/' + ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'abc123def456'].join('.'),
      'https://example.com/' + 'lin_api_' + '1234567890abcdefghij1234',
      'https://example.com/' + 'sk-proj-' + '1234567890abcdefghij1234',
      'https://example.com/' + 'ghp_' + '%31234567890abcdef' + '1234567890abcdef1234',
      // Webhooks, sensitive paths, bot URLs, private calendars, opaque capability IDs
      'https://hooks.slack.com/services/' + ['T00000000', 'B00000000', 'X'.repeat(24)].join('/'),
      'https://discord.com/api/' + 'webhooks/123456789/abcdef123456',
      'https://example.com/hooks/release',
      'https://example.com/hook/release',
      'https://example.com/wh/release',
      'https://example.com/callback/done',
      'https://example.com/invite/team',
      'https://example.com/join/room',
      'https://example.com/share/doc-1',
      'https://example.com/s/doc-1',
      'https://example.com/verify/account',
      'https://example.com/confirm/email',
      'https://example.com/activate/account',
      'https://example.com/login/step',
      'https://example.com/signin/step',
      'https://example.com/auth/step',
      'https://example.com/unsubscribe/list',
      'https://api.telegram.org/bot123456789:AAExampleBotTokenHere/getMe',
      'https://files.slack.com/files-pri/T0000-F0000/report.pdf',
      'https://calendar.example.com/calendar/private.ics',
      'https://example.com/reset-password/9f8e7d6c5b4a32109f8e7d6c5b4a3210',
      'https://app.example.com/password/reset/550e8400-e29b-41d4-a716-446655440000',
      'https://app.example.com/reset/550e8400-e29b-41d4-a716-446655440000',
      'https://app.example.com/password-reset/550e8400-e29b-41d4-a716-446655440000',
      'https://app.example.com/recover/550e8400-e29b-41d4-a716-446655440000',
      'https://app.example.com/webhook-test/550e8400-e29b-41d4-a716-446655440000',
      'https://app.example.com/d/550e8400-e29b-41d4-a716-446655440000',
      'https://app.example.com/d/k9X2mP8v-Q4nR7tL3_wZ6bY1cH5',
      'https://app.example.com/d/a7f9c2e4-b8d1e6a3-9c5f2b1e',
      'https://example.com/magic-link/9f8e7d6c5b4a32109f8e7d6c5b4a3210',
      'https://docs.google.com/document/d/1aBcDeFgHiJkLmNoPqRsTuVwXyZ/edit',
      'https://app.example.com/d/k9X2mP8vQ4nR7tL3wZ6bY1cH5jF0',
      'https://app.example.com/d/9f8e7d6c5b4a3210fedcba9876543210',
      'javascript:alert(1)',
      MASKED_LINEAR,
    ]) {
      expect(isSafeRestorableUrl(unsafe), unsafe).toBe(false);
    }
  });

  it('never unmasks inside query or fragment and refuses mismatched labels or surrounding text on in-place edits', () => {
    // Query and fragment masks are NEVER unmasked by restoreSafeLinksFromText even for harmless params/anchors.
    expect(
      restoreSafeLinksFromText(
        'Open https://docs.example.com/guide?[masked:high-entropy] now',
        'Open https://docs.example.com/guide?tab=1 now'
      )
    ).toBe('Open https://docs.example.com/guide?[masked:high-entropy] now');
    expect(
      restoreSafeLinksFromText(
        'Open https://docs.example.com/guide#[masked:high-entropy] now',
        'Open https://docs.example.com/guide#step-2 now'
      )
    ).toBe('Open https://docs.example.com/guide#[masked:high-entropy] now');
    expect(
      restoreSafeLinksFromText(
        'Open [Guide](https://docs.example.com/guide?[masked:high-entropy]) now',
        'Open [Guide](https://docs.example.com/guide?tab=1) now'
      )
    ).toBe('Open [Guide](https://docs.example.com/guide?[masked:high-entropy]) now');

    // In-place edit: [Map] must never receive [Menu]'s URL, and cleanMaskedText falls back to words alone.
    const editedMasked = 'Check [Map](https://atlas.example/[masked:high-entropy]) before noon.';
    const editedWhole = 'Check [Menu](https://atlas.example/lunch) before noon.';
    expect(restoreSafeLinksFromText(editedMasked, editedWhole)).toBe(editedMasked);
    expect(cleanMaskedText(editedMasked, editedWhole)).toBe('Check Map before noon.');

    // Same label, different surrounding text: refuses restoration.
    const movedMasked = 'Open [Map](https://atlas.example/[masked:high-entropy]) before noon.';
    const movedWhole = 'Delete [Map](https://atlas.example/maps/city) after lunch.';
    expect(restoreSafeLinksFromText(movedMasked, movedWhole)).toBe(movedMasked);
    expect(cleanMaskedText(movedMasked, movedWhole)).toBe('Open Map before noon.');

    // Bare link with different surrounding text: refuses restoration.
    const bareMasked = 'Review https://atlas.example/[masked:high-entropy] before noon.';
    const bareWhole = 'Archive https://atlas.example/docs/guide after lunch.';
    expect(restoreSafeLinksFromText(bareMasked, bareWhole)).toBe(bareMasked);

    // Identical prose + matching label disambiguates cleanly.
    const masked = `Check [LFG-1](${MASKED_LINEAR}) and [LFG-2](${MASKED_LINEAR}), plus ${MASKED_LINEAR}.`;
    const whole = `Check [LFG-1](${LINEAR_1}) and [LFG-2](${LINEAR_2}), plus ${LINEAR_1}.`;
    expect(restoreSafeLinksFromText(masked, whole)).toBe(
      `Check [LFG-1](${LINEAR_1}) and [LFG-2](${LINEAR_2}), plus ${LINEAR_1}.`
    );

    // Never restore [masked:token] or non-URL [masked:high-entropy] prose.
    expect(
      restoreSafeLinksFromText(
        `Secret [masked:high-entropy] and [Key](https://example.com/[masked:token])`,
        `Secret my-private-phrase and [Key](https://example.com/${'ghp_' + '1234567890abcdef'.repeat(2) + '1234'})`
      )
    ).toBe(`Secret [masked:high-entropy] and [Key](https://example.com/[masked:token])`);

    // A refused link competes with a safe neighbour sharing the same masked shape so neither gets the neighbour's URL.
    const slackMask = 'https://acme.slack.[masked:high-entropy]';
    const slackSafe = 'https://acme.slack.com/archives/C0123ABCDEF';
    const slackRefused = 'https://acme.slack.com/archives/C0123ABCDEF/p1700000000123456';
    expect(isSafeRestorableUrl(slackSafe)).toBe(true);
    expect(isSafeRestorableUrl(slackRefused)).toBe(false);
    expect(
      restoreSafeLinksFromText(`${slackMask}\n${slackMask}`, `${slackSafe}\n${slackRefused}`)
    ).toBe(`${slackMask}\n${slackMask}`);
    expect(
      cleanMaskedText(`- [link](${slackMask})\n- [link](${slackMask})`, `- [link](${slackSafe})\n- [link](${slackRefused})`)
    ).toBe('- link\n- link');
    // Refused query-secret URL also blocks an adjacent safe URL with the same masked prefix.
    expect(
      restoreSafeLinksFromText(
        'https://app.example.[masked:high-entropy]\nhttps://app.example.[masked:high-entropy]',
        'https://app.example.com/docs\nhttps://app.example.com/docs?token=secret123'
      )
    ).toBe('https://app.example.[masked:high-entropy]\nhttps://app.example.[masked:high-entropy]');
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

    // Bounded linear time on adversarial brackets and unclosed Markdown URLs on one line.
    const started = performance.now();
    const evil = '['.repeat(50_000) + `https://linear.${'[masked:high-entropy]'}`;
    expect(stripMaskedMarkdownLinks(evil)).toBe(evil);
    const evilUnclosed = '[a](http://'.repeat(5_000) + '[masked:high-entropy]';
    expect(stripMaskedMarkdownLinks(evilUnclosed)).toBe('[a](http://'.repeat(4_999) + 'a');
    expect(performance.now() - started).toBeLessThan(200);
  });

  it('has the whole links in what a plan read of an item, and only their words in what its buttons send', () => {
    const LINK = `[SHOP-1](${MASKED_LINEAR})`;
    const reading: AskItem = {
      kind: 'ask', number: null, oneOfSeveral: false, about: '', quote: `Shall I merge ${LINK}?`, wrote: `The review is in ${LINK}.`, open: false, missing: null, priority: 'normal',
      answers: [{ label: 'Yes', says: 'Yes.', effect: 'here', confirm: false }],
      default: { does: `I leave ${LINK} open`, says: `Go with your default: I leave ${LINK} open`, waits: false, effect: 'here', confirm: false },
      brings: [{ what: 'question', to: null, via: null, text: `Is ${LINK} done?`, messageId: 'ask-1', writtenAt: null }],
    };
    const items: NeedsOperatorItem[] = [
      { ask: 'Shall the agent merge the branch?', defaultAction: 'I leave the ticket open', hasDefault: true, reversible: true, deadlinePkt: null, mark: 'of the question', reading },
    ];
    const card = { kind: 'decision' as const, title: 'The shop', threadTitle: null, sender: null, summary: 'Merge?', body: 'Merge?', recommendedDefault: null, items, metadata: {} };
    const whole = `Shall I merge [SHOP-1](${LINEAR_1})?\nThe review is in [SHOP-1](${LINEAR_1}).\nI leave [SHOP-1](${LINEAR_1}) open\nIs [SHOP-1](${LINEAR_1}) done?`;
    for (const [wholeBody, link] of [[null, 'SHOP-1'], [whole, `[SHOP-1](${LINEAR_1})`]]) {
      const [shown] = cleanMaskedCard(card, null, wholeBody).items;
      expect(shown).toMatchObject({ sourceHash: hashDecisionItem({ ...items[0], mark: undefined }), reading: {
        quote: 'Shall I merge SHOP-1?', wrote: `The review is in ${link}.`, default: { does: `I leave ${link} open`, says: 'Go with your default: I leave SHOP-1 open' }, brings: [{ text: `Is ${link} done?` }],
      } });
    }
    const plain = { ...card, items: [{ ...items[0], reading: { ...reading, quote: 'Shall I merge it?', wrote: undefined, default: null, brings: [] } }] };
    expect(cleanMaskedCard(plain, null, whole)).toBe(plain);
  });

  it('has the whole link in the headline that a plan gave a card, also when that is the words of the agent, or only its words', () => {
    const ask = `Shall I merge [SHOP-1](${MASKED_LINEAR})?`;
    for (const title of [`The ticket [SHOP-1](${MASKED_LINEAR})`, '']) {
      const askReading = { askMessageId: 'ask-1', id: 'one', title, by: 'A made-up plan', at: '2026-12-25T09:00:00.000Z', items: {}, more: [] };
      const card = { kind: 'auth_grant', title: 'The shop', threadTitle: null, sender: null, summary: title ? 'Merge?' : ask, body: 'Merge?', recommendedDefault: null, items: [], askMessageId: 'ask-1', metadata: { askReading } } as unknown as InboxCard;
      const headline = (wholeBody: string | null) => cleanMaskedCard(withReading(card), null, wholeBody).askReading!.title;
      expect(headline(null)).toBe(title ? 'The ticket SHOP-1' : 'Shall I merge SHOP-1?');
      expect(headline(`The ticket [SHOP-1](${LINEAR_1})\nShall I merge [SHOP-1](${LINEAR_1})?`)).toBe((title || ask).replace(MASKED_LINEAR, LINEAR_1));
    }
  });

  it('keeps SQLite raw while showing clean/restored links, and lets decide/reply succeed (200) without 409', async () => {
    const maskedTitle = `Ship [LFG-1](${MASKED_LINEAR})`;
    const wholeTitle = `Ship [LFG-1](${LINEAR_1})`;
    const secretMask = 'https://example.com/auth?[masked:high-entropy]';
    const secretReal = 'https://example.com/auth?token=do-not-reveal-12345';
    const maskedBody = [
      `Ready on [LFG-1](${MASKED_LINEAR}) and [LFG-2](${MASKED_LINEAR}).`,
      `Also see [Private](${secretMask}) and https://github.com/acme/[masked:high-entropy].`,
      '',
      'NEEDS YOU',
      `Needs operator: Approve [LFG-1](${MASKED_LINEAR}) for release?`,
      `Default: Ship [LFG-1](${MASKED_LINEAR})`,
    ].join('\n');
    const wholeBody = [
      `Ready on [LFG-1](${LINEAR_1}) and [LFG-2](${LINEAR_2}).`,
      `Also see [Private](${secretReal}) and https://github.com/acme/dusk/pull/42.`,
      '',
      'NEEDS YOU',
      `Needs operator: Approve [LFG-1](${LINEAR_1}) for release?`,
      `Default: Ship [LFG-1](${LINEAR_1})`,
    ].join('\n');
    const t3CliBin = fakeT3Cli();

    // 1. Unpaired: snapshot shows clean words + sourceHash; SQLite stays raw; /decide & /reply return 200.
    const ownUnpaired = ownHistory();
    ownUnpaired.hold(listed('lfg', maskedTitle), [said('ask-1', 'assistant', maskedBody, 1)]);
    const unpaired = await dusk(null, database(), { ...ownUnpaired.config, t3CliBin });
    await unpaired.sync.syncNow();
    const snapUnpaired = (await unpaired.call('GET', '/snapshot')).body;
    const cardUnpaired = snapUnpaired.cards.find((c: InboxCard) => c.threadId === 'lfg') as InboxCard;
    expect(cardUnpaired.threadTitle).toBe('Ship LFG-1');
    expect(cardUnpaired.title).toBe('Ship LFG-1: Approve LFG-1 for release?');
    expect(cardUnpaired.summary).toBe('Approve LFG-1 for release?');
    expect(cardUnpaired.items[0].ask).toBe('Approve LFG-1 for release?');
    expect(cardUnpaired.items[0].defaultAction).toBe('Ship LFG-1');
    expect(cardUnpaired.items[0].sourceHash).toBeTruthy();
    expect(cardUnpaired.body).toContain('Ready on LFG-1 and LFG-2.');
    expect(cardUnpaired.body).toContain('Also see Private and https://github.com/acme/[masked:high-entropy].');
    expect(cardUnpaired.body).not.toContain('do-not-reveal');
    expect(snapUnpaired.workstreams.find((w: { threadId: string }) => w.threadId === 'lfg')?.title).toBe('Ship LFG-1');

    // Stored SQLite row still holds raw masked source text (never mutated in storage).
    const rawUnpaired = unpaired.store.getCardById(cardUnpaired.id)!;
    expect(rawUnpaired.items[0].ask).toBe(`Approve [LFG-1](${MASKED_LINEAR}) for release?`);
    expect(cardUnpaired.items[0].sourceHash).toBe(hashDecisionItem(rawUnpaired.items[0]));

    // Answering via /decide with display-cleaned expectations + sourceHash succeeds (200), not 409!
    const decideUnpaired = await unpaired.call('POST', `/cards/${encodeURIComponent(cardUnpaired.id)}/decide`, {
      expectedAskMessageId: cardUnpaired.askMessageId,
      clientRequestId: randomUUID(),
      waitedMs: 0,
      decisions: [
        {
          index: 0,
          choice: 'approve',
          confirmed: true,
          expectedAsk: cardUnpaired.items[0].ask,
          expectedContext: cardUnpaired.items[0].context ?? '',
          expectedDefaultAction: cardUnpaired.items[0].defaultAction,
          expectedItemHash: cardUnpaired.items[0].sourceHash,
        },
      ],
    });
    expect(decideUnpaired.status, JSON.stringify(decideUnpaired.body)).toBe(200);

    // 2. Paired with itself: restores whole safe links on display only; SQLite holds ZERO restored URLs; /reply & /decide succeed (200), real edit returns 409.
    const olderMasked = `Older note about [LFG-2](${MASKED_LINEAR}).`;
    const olderWhole = `Older note about [LFG-2](${LINEAR_2}).`;
    const userMasked = `User typed ${MASKED_LINEAR}`;
    const userWhole = `User typed ${LINEAR_1}`;
    const t3 = await anotherMachine('studio', 'Studio');
    t3.hold(listed('lfg', wholeTitle), [
      said('old-1', 'assistant', olderWhole, 0),
      said('usr-1', 'user', userWhole, 0),
      said('ask-1', 'assistant', wholeBody, 1),
    ]);
    const ownPaired = ownHistory('studio');
    ownPaired.hold(listed('lfg', maskedTitle), [
      said('old-1', 'assistant', olderMasked, 0),
      said('usr-1', 'user', userMasked, 0),
      said('ask-1', 'assistant', maskedBody, 1),
    ]);
    const paired = await dusk(t3, database(), { ...ownPaired.config, t3EnvironmentId: 'studio', t3CliBin });
    await paired.shows(wholeTitle);
    await paired.sync.syncNow();
    const snapPaired = (await paired.call('GET', '/snapshot')).body;
    const cardPaired = snapPaired.cards.find((c: InboxCard) => c.threadId === 'lfg') as InboxCard;
    expect(cardPaired.threadTitle).toBe(wholeTitle);
    expect(cardPaired.summary).toBe(`Approve [LFG-1](${LINEAR_1}) for release?`);
    expect(cardPaired.items[0].ask).toBe(`Approve [LFG-1](${LINEAR_1}) for release?`);
    expect(cardPaired.body).toContain(`Ready on [LFG-1](${LINEAR_1}) and [LFG-2](${LINEAR_2}).`);
    expect(cardPaired.body).toContain('Also see Private and https://github.com/acme/dusk/pull/42.');
    expect(cardPaired.body).not.toContain('do-not-reveal');
    expect(snapPaired.workstreams.find((w: { threadId: string }) => w.threadId === 'lfg')?.title).toBe(wholeTitle);

    // SQLite NEVER persists restored URLs!
    const rawPaired = paired.store.getCardById(cardPaired.id)!;
    expect(rawPaired.body).not.toContain(LINEAR_1);
    expect(rawPaired.body).toContain(MASKED_LINEAR);
    expect(rawPaired.items[0].ask).toBe(`Approve [LFG-1](${MASKED_LINEAR}) for release?`);

    // Timeline and single-message endpoints restore safe assistant links (including older messages via messagesByIds)
    // while refusing secret URLs and NEVER restoring user messages via localLinks.
    const tlPaired = (await paired.call('GET', '/threads/lfg/messages')).body.messages;
    expect(tlPaired.find((m: { id: string }) => m.id === 'old-1')?.text).toBe(olderWhole);
    expect(tlPaired.find((m: { id: string }) => m.id === 'usr-1')?.text).toBe(userMasked);
    const tlAsk = tlPaired.find((m: { id: string }) => m.id === 'ask-1');
    expect(tlAsk.text).toContain(`Ready on [LFG-1](${LINEAR_1}) and [LFG-2](${LINEAR_2}).`);
    expect(tlAsk.text).toContain('Also see Private and https://github.com/acme/dusk/pull/42.');
    expect(tlAsk.text).not.toContain('do-not-reveal');
    const singlePaired = (await paired.call('GET', '/threads/lfg/messages/ask-1')).body.message;
    expect(singlePaired.text).toContain(`[LFG-1](${LINEAR_1})`);
    expect(singlePaired.text).not.toContain('do-not-reveal');

    // A forged / stale expectedAsk (different question text) is still refused with 409.
    const staleReply = await paired.call('POST', `/cards/${encodeURIComponent(cardPaired.id)}/reply`, {
      message: 'Looks good.',
      expectedAskMessageId: cardPaired.askMessageId,
      expectedItems: [{ ask: 'Approve a completely different task?', defaultAction: cardPaired.items[0].defaultAction, deadlinePkt: null }],
      clientRequestId: randomUUID(),
      markDone: true,
    });
    expect(staleReply.status).toBe(409);

    // Replying with expectedItemHashes from sourceHash succeeds with 200!
    const okReply = await paired.call('POST', `/cards/${encodeURIComponent(cardPaired.id)}/reply`, {
      message: 'Looks good, ship it.',
      expectedAskMessageId: cardPaired.askMessageId,
      expectedItemHashes: [cardPaired.items[0].sourceHash!],
      clientRequestId: randomUUID(),
      markDone: true,
    });
    expect(okReply.status, JSON.stringify(okReply.body)).toBe(200);
  });

  it('lets Comms draft revision and confirm succeed (200) on unpaired masked drafts without persisting cleaned text', async () => {
    const rawDraft = 'See [Map](https://atlas.example/[masked:high-entropy]) today.';
    const draftMsg = [
      'Prepared a message for you:',
      '',
      '**Draft for Sam Rivera, Email**',
      '',
      rawDraft,
      '',
      'NEEDS YOU',
      'Needs operator: Send the route email to Sam Rivera?',
      'Default: wait',
    ].join('\n');
    const own = ownHistory();
    own.hold(listed('route-draft', 'Route email'), [said('draft-1', 'assistant', draftMsg, 1)]);
    const app = await dusk(null, database(), { ...own.config, t3CliBin: fakeT3Cli() });
    await app.sync.syncNow();

    const snap = (await app.call('GET', '/snapshot')).body;
    const comms = (snap.comms as CommsItem[]).find((c) => c.threadId === 'route-draft')!;
    expect(comms).toBeTruthy();
    expect(comms.fullText).toBe('See Map (link missing) today.');
    expect(comms.missingLinks).toBe(true);
    expect(comms.sourceBodyHash).toBe(sha256Hex(rawDraft));

    // SQLite holds raw text.
    const rawStored = app.store.getCommsById(comms.id)!;
    expect(rawStored.fullText).toBe(rawDraft);

    // Revision request with sourceBodyHash succeeds (200).
    const rev = await app.call('POST', `/comms/${encodeURIComponent(comms.id)}/confirm`, {
      action: 'request_revision',
      revisionNote: 'Make it shorter.',
      expectedBodyHash: comms.sourceBodyHash,
      clientRequestId: randomUUID(),
    });
    expect(rev.status, JSON.stringify(rev.body)).toBe(200);

    // Confirm sent with sourceBodyHash also succeeds (200).
    const confirm = await app.call('POST', `/comms/${encodeURIComponent(comms.id)}/confirm`, {
      action: 'approved_sent',
      expectedBodyHash: comms.sourceBodyHash,
      clientRequestId: randomUUID(),
    });
    expect(confirm.status, JSON.stringify(confirm.body)).toBe(200);
  });

  it('preserves saved answers and revisions on answered items and keeps closed runtime requests closed across syncs', async () => {
    const maskedTitle = `Track [LFG-1](${MASKED_LINEAR})`;
    const ask1Raw = `Approve [LFG-1](${MASKED_LINEAR})?`;
    const ask2Raw = 'Pick a date?';
    const twoItemBody = [
      'Two items.',
      '',
      'NEEDS YOU',
      'Needs operator:',
      `1. ${ask1Raw}`,
      `2. ${ask2Raw}`,
      'Default: wait',
    ].join('\n');

    const own = ownHistory();
    own.hold(listed('two-items', maskedTitle), [said('ask-2', 'assistant', twoItemBody, 1)]);
    const cfg = { ...loadConfig(), ...own.config };
    const collected = await collectFromT3(cfg, new Map());
    expect(collected.cards).toHaveLength(1);
    // Collector keeps raw text so fingerprints and itemHashes stay stable across upgrades and pairing.
    expect(collected.cards[0].items[0].ask).toBe(ask1Raw);
    forgetKeptThreads(cfg);

    // Pre-upgrade stored card with item 0 already answered against raw itemHash.
    const d = await dusk(null, database(), own.config);
    const savedAt = at(2);
    const seeded = d.store.upsertCard({
      ...collected.cards[0],
      metadata: {
        ...collected.cards[0].metadata,
        answeredDecisions: {
          askMessageId: 'ask-2',
          items: {
            0: {
              choice: 'override',
              text: 'Ship LFG-1 now',
              answeredAt: savedAt,
              itemHash: hashDecisionItem(collected.cards[0].items[0]),
              itemNumber: 1,
            },
          },
          revisions: { 0: savedAt },
        },
      },
    }).card;
    await d.sync.syncNow();

    // Syncing unpaired preserves the saved answer and revision on item 0.
    const afterSync = d.store.getCardById(seeded.id)!;
    const saved = afterSync.metadata.answeredDecisions as { items?: Record<string, { text: string }>; revisions?: Record<string, string> };
    expect(saved?.items?.['0']?.text).toBe('Ship LFG-1 now');
    expect(saved?.revisions?.['0']).toBe(savedAt);

    // Snapshot displays clean text for item 0 while keeping it answered.
    const snap = (await d.call('GET', '/snapshot')).body;
    const shown = (snap.cards as InboxCard[]).find((c) => c.id === seeded.id)!;
    expect(shown.items[0].ask).toBe('Approve LFG-1?');
    expect(shown.items[0].sourceHash).toBe(hashDecisionItem(collected.cards[0].items[0]));

    // Local runtime approval request with masked link: displays clean prompt/reason and stays done across syncs.
    own.hold(listed('rt-req', 'Runtime approval'), [said('rt-m1', 'assistant', 'Waiting on approval.', 1)]);
    own.change(
      `INSERT INTO orchestration_v2_projection_turn_items VALUES ('item-apr-1', 'rt-req', NULL, 1, 'approval_request', 'waiting', '${at(1)}', '${JSON.stringify({
        requestId: 'apr-1',
        createdAt: at(1),
        prompt: `Run deploy for [LFG-1](${MASKED_LINEAR})`,
        reason: `Check [LFG-1](${MASKED_LINEAR}) first`,
      }).replace(/'/g, "''")}')`
    );
    await d.sync.syncNow();
    const snapRt1 = (await d.call('GET', '/snapshot')).body;
    const rtShown = (snapRt1.cards as InboxCard[]).find((c) => c.threadId === 'rt-req')!;
    expect(rtShown).toBeTruthy();
    const rtMetaShown = rtShown.metadata.t3RuntimeRequest as { prompt?: string; reason?: string };
    expect(rtMetaShown.prompt).toBe('Run deploy for LFG-1');
    expect(rtMetaShown.reason).toBe('Check LFG-1 first');

    // Mark it done, then sync again with the exact same unchanged runtime request: it must stay done!
    d.store.updateCardStatus(rtShown.id, 'done', { resolutionNote: 'marked done in inbox' });
    await d.sync.syncNow();
    expect(d.store.getCardById(rtShown.id)?.status).toBe('done');

    // cleanMaskedCard also strips a truncated masked link at the end of a stored card title.
    const truncated = cleanMaskedCard({
      kind: 'decision',
      title: 'Track LFG-1: Close [LFG-1](https://linear.[masked:high-en…',
      threadTitle: maskedTitle,
      sender: maskedTitle,
      summary: `Close [LFG-1](${MASKED_LINEAR})?`,
      body: NEEDS(`Close [LFG-1](${MASKED_LINEAR})?`),
      recommendedDefault: null,
      items: [],
      metadata: {},
    });
    expect(truncated.title).toBe('Track LFG-1: Close LFG-1');
  });

  it('batches 40 older masked assistant messages into one shared read and never restores user messages or excluded threads', async () => {
    const own = ownHistory();
    own.hold(listed('batch-40', 'Batch links'), [said('m-0', 'assistant', 'Start', 0)]);
    own.hold(listed('excluded-thread', 'Secret excluded thread'), [said('ex-1', 'assistant', `See ${MASKED_LINEAR}`, 0)]);
    const cfg = {
      ...loadConfig(),
      ...own.config,
      excludeThreadTitlePatterns: ['Secret excluded'],
    };

    // 40 older masked assistant messages + 1 masked user message.
    const messages = [
      ...Array.from({ length: 40 }, (_, i) => ({
        id: `m-${i + 1}`,
        role: 'assistant' as const,
        createdBy: 'agent',
        text: `Item ${i + 1}: [LFG-${i + 1}](${MASKED_LINEAR})`,
        createdAt: at(i + 1),
      })),
      {
        id: 'u-1',
        role: 'user' as const,
        createdBy: 'user',
        text: `My link: ${MASKED_LINEAR}`,
        createdAt: at(41),
      },
    ];

    const calls: { threadId: string; ids: readonly string[]; budgetMs?: number }[] = [];
    const spySource: LocalLinkSource = {
      paired: () => true,
      threadTitle: () => 'Batch links',
      messageTexts: async (threadId, messageIds, budgetMs) => {
        calls.push({ threadId, ids: messageIds, budgetMs });
        const texts = new Map<string, string>();
        for (const id of messageIds) {
          const num = id.slice(2);
          texts.set(id, `Item ${num}: [LFG-${num}](https://linear.app/acme/issue/LFG-${num}/fix)`);
        }
        // Even if the source returned the user message, restoreTimelineLinks never asks for it.
        texts.set('u-1', `My link: ${LINEAR_1}`);
        return { texts, timedOut: false };
      },
    };

    const restored = await restoreTimelineLinks(cfg, 'batch-40', messages, undefined, spySource);
    // Single shared batch call for all 40 assistant messages — never 40 sequential calls, and NEVER includes user message u-1!
    expect(calls).toHaveLength(1);
    expect(calls[0].ids).toHaveLength(40);
    expect(calls[0].ids).not.toContain('u-1');
    expect(calls[0].budgetMs).toBeLessThanOrEqual(3_000);
    expect(restored[0].text).toBe('Item 1: [LFG-1](https://linear.app/acme/issue/LFG-1/fix)');
    expect(restored[39].text).toBe('Item 40: [LFG-40](https://linear.app/acme/issue/LFG-40/fix)');
    // User message stays masked (never unmasked via localLinks).
    expect(restored[40].text).toBe(`My link: ${MASKED_LINEAR}`);

    // Excluded thread is NEVER restored via localLinks.
    const excludedCalls = vi.fn(spySource.messageTexts);
    const excludedOut = await restoreTimelineLinks(
      cfg,
      'excluded-thread',
      [{ id: 'ex-1', role: 'assistant', createdBy: 'agent', text: `See ${MASKED_LINEAR}`, createdAt: at(1) }],
      undefined,
      { ...spySource, messageTexts: excludedCalls }
    );
    expect(excludedCalls).not.toHaveBeenCalled();
    expect(excludedOut[0].text).toBe(`See ${MASKED_LINEAR}`);
  });

  it('allows decide and draft confirm when one link restores and an adjacent refused link strips within 24 chars, and keeps open ask links across newer messages', async () => {
    const slackMask = 'https://acme.slack.[masked:high-entropy]';
    const slackRefused = 'https://acme.slack.com/archives/C0123ABCDEF/p1700000000123456';
    const ask1Masked = `Close [LFG-1](${MASKED_LINEAR}) as [Nora asked](${slackMask})?`;
    const ask1Whole = `Close [LFG-1](${LINEAR_1}) as [Nora asked](${slackRefused})?`;
    const ask2Masked = `Review [LFG-2](${MASKED_LINEAR}) next?`;
    const ask2Whole = `Review [LFG-2](${LINEAR_2}) next?`;
    const maskedBody = [
      'Two items waiting.',
      '',
      'NEEDS YOU',
      'Needs operator:',
      `1. ${ask1Masked}`,
      `2. ${ask2Masked}`,
      'Default: wait',
    ].join('\n');
    const wholeBody = [
      'Two items waiting.',
      '',
      'NEEDS YOU',
      'Needs operator:',
      `1. ${ask1Whole}`,
      `2. ${ask2Whole}`,
      'Default: wait',
    ].join('\n');

    const draftMasked = `Ship [LFG-1](${MASKED_LINEAR}) as [Nora asked](${slackMask}).`;
    const draftWhole = `Ship [LFG-1](${LINEAR_1}) as [Nora asked](${slackRefused}).`;
    const draftCardMasked = [
      'Draft ready:',
      '',
      '**Draft for Sam Rivera, Email**',
      '',
      draftMasked,
      '',
      'NEEDS YOU',
      'Needs operator: Send the update to Sam Rivera?',
      'Default: wait',
    ].join('\n');
    const draftCardWhole = [
      'Draft ready:',
      '',
      '**Draft for Sam Rivera, Email**',
      '',
      draftWhole,
      '',
      'NEEDS YOU',
      'Needs operator: Send the update to Sam Rivera?',
      'Default: wait',
    ].join('\n');

    const t3CliBin = fakeT3Cli();
    const t3 = await anotherMachine('studio', 'Studio');
    t3.hold(listed('mixed-ask', 'Mixed ask'), [said('ask-mix', 'assistant', wholeBody, 1)]);
    t3.hold(listed('mixed-draft', 'Mixed draft'), [said('draft-mix', 'assistant', draftCardWhole, 1)]);
    const own = ownHistory('studio');
    own.hold(listed('mixed-ask', 'Mixed ask'), [said('ask-mix', 'assistant', maskedBody, 1)]);
    own.hold(listed('mixed-draft', 'Mixed draft'), [said('draft-mix', 'assistant', draftCardMasked, 1)]);

    const app = await dusk(t3, database(), { ...own.config, t3EnvironmentId: 'studio', t3CliBin });
    await app.shows('Mixed ask');
    await app.sync.syncNow();

    const snap1 = (await app.call('GET', '/snapshot')).body;
    const card1 = (snap1.cards as InboxCard[]).find((c) => c.threadId === 'mixed-ask')!;
    expect(card1.items[0].ask).toBe(`Close [LFG-1](${LINEAR_1}) as Nora asked?`);
    expect(card1.items[1].ask).toBe(`Review [LFG-2](${LINEAR_2}) next?`);

    // Mixed restored + refused links within 24 chars succeed with expectedItemHash (200, never 409).
    const decideRes = await app.call('POST', `/cards/${encodeURIComponent(card1.id)}/decide`, {
      expectedAskMessageId: card1.askMessageId,
      clientRequestId: randomUUID(),
      waitedMs: 0,
      decisions: [
        {
          index: 0,
          choice: 'override',
          overrideText: 'Close it now.',
          expectedAsk: card1.items[0].ask,
          expectedContext: card1.items[0].context ?? '',
          expectedItemHash: card1.items[0].sourceHash,
        },
      ],
    });
    expect(decideRes.status, JSON.stringify(decideRes.body)).toBe(200);

    // After a newer user message becomes latestVisibleMessage, question 2 STILL keeps its restored link while open.
    t3.hold(listed('mixed-ask', 'Mixed ask'), [
      said('ask-mix', 'assistant', wholeBody, 1),
      said('u-q1', 'user', '1. Close it now.', 2),
    ]);
    await app.sync.syncNow();
    const snap2 = (await app.call('GET', '/snapshot')).body;
    const card2 = (snap2.cards as InboxCard[]).find((c) => c.threadId === 'mixed-ask')!;
    expect(card2.items[1].ask).toBe(`Review [LFG-2](${LINEAR_2}) next?`);

    // Mixed restored + refused links in a card draft also confirm with expectedBodyHash (200, never 409).
    const draftCard = (snap1.cards as InboxCard[]).find((c) => c.threadId === 'mixed-draft')!;
    expect(draftCard.metadata.draftBody).toBe(`Ship [LFG-1](${LINEAR_1}) as Nora asked.`);
    const confirmDraft = await app.call('POST', `/cards/${encodeURIComponent(draftCard.id)}/reply`, {
      message: 'Confirmed sent.',
      confirmSent: true,
      markDone: true,
      expectedAskMessageId: draftCard.askMessageId,
      expectedDraftId: draftCard.metadata.draftId,
      expectedDraftContact: draftCard.metadata.draftContact,
      expectedDraftChannel: draftCard.metadata.draftChannel,
      expectedDraftBody: draftCard.metadata.draftBody,
      expectedBodyHash: draftCard.metadata.sourceDraftBodyHash,
      clientRequestId: randomUUID(),
    });
    expect(confirmDraft.status, JSON.stringify(confirmDraft.body)).toBe(200);

    // Paired Comms draft with a refused link still marks `(link missing)` and `missingLinks: true`.
    const mixedComms = (snap1.comms as CommsItem[]).find((c) => c.threadId === 'mixed-draft')!;
    expect(mixedComms.fullText).toBe(`Ship [LFG-1](${LINEAR_1}) as Nora asked (link missing).`);
    expect(mixedComms.missingLinks).toBe(true);
  });

  it('bounds messagesByIds with a monotonic deadline and returns messages already found before the deadline expires', async () => {
    const { Conversation } = await import('../t3-host/conversation.js');
    let partCalls = 0;
    const conv = new Conversation({
      newest: async () => ({
        messages: [{ id: 'm-new', role: 'assistant', text: `Newest [LFG-1](${LINEAR_1})`, createdAt: at(10), updatedAt: at(10) }],
        runs: [],
        runtimeRequests: [],
      }),
      part: async (cursor, ms) => {
        partCalls++;
        // First older part returns quickly with m-mid; second part is slow and exceeds the remaining budget.
        if (!cursor) {
          return {
            cursor: 'c-2',
            entries: [
              { id: 'e-mid', threadId: 't-1', ordinal: 1, type: 'assistant_message', messageId: 'm-mid', text: `Middle [LFG-2](${LINEAR_2})`, startedAt: at(5), completedAt: at(5), updatedAt: at(5) },
              { id: 'e-new', threadId: 't-1', ordinal: 2, type: 'assistant_message', messageId: 'm-new', text: `Newest [LFG-1](${LINEAR_1})`, startedAt: at(10), completedAt: at(10), updatedAt: at(10) },
            ],
          };
        }
        expect(ms).toBeDefined();
        expect(ms!).toBeLessThanOrEqual(150);
        await new Promise((r) => setTimeout(r, Math.max(10, (ms ?? 50) + 20)));
        throw new Error('part timed out');
      },
    });
    const started = performance.now();
    const res = await conv.messagesByIds(['m-new', 'm-mid', 'm-far-old'], 120);
    const elapsed = performance.now() - started;
    expect(elapsed).toBeLessThan(600);
    expect(partCalls).toBe(2);
    expect(res.timedOut).toBe(true);
    expect(res.texts.get('m-new')?.text).toBe(`Newest [LFG-1](${LINEAR_1})`);
    expect(res.texts.get('m-mid')?.text).toBe(`Middle [LFG-2](${LINEAR_2})`);
    expect(res.texts.has('m-far-old')).toBe(false);
  });
});
