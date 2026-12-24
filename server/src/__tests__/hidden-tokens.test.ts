import { describe, expect, it } from 'vitest';
import { hide } from '../t3-host/types.js';

const WORD = 'a1B2'.repeat(10);
const HEAD = '-----BEGIN PRIVATE' + ' KEY-----';
const END = '-----END PRIVATE' + ' KEY-----';

/** The beginnings of each service's tokens, alone and with the letters that come next. */
const BEGINNINGS: Record<string, string[]> = {
  GitHub: ['ghp_', 'gho_a1', 'github_pat_'],
  'GitLab and npm': ['glpat-', 'npm_', 'npm_a1'],
  OpenAI: ['sk-', 'sk-a', 'sk-1'],
  'Stripe and Shopify': ['pk_live_', 'sk_test_a1', 'shpat_'],
  Slack: ['xoxb-', 'xoxb-1', 'xapp-'],
  'Google and AWS': ['AIza', 'ya29.', 'AKIA'],
  'Linear and Plane': ['lin_api_', 'lin_oauth_a1', 'plane_api_'],
  'a web page': ['eyJ', 'eyJa1B2a1B2', 'eyJa1B2a1B2.'],
  SendGrid: ['SG.', 'SG.a1B2a1B2a1B2a1B2', 'SG.a1B2a1B2a1B2a1B2.'],
  'Hugging Face, Notion and Groq': ['hf_', 'ntn_', 'gsk_'],
  'Docker, PyPI and Tailscale': ['dckr_pat_', 'pypi-', 'tskey-'],
  'DigitalOcean and webhooks': ['dop_v1_', 'whsec_'],
  Telegram: ['12345678:AA', '1234567890', '1234567890:'],
  'a private key': ['-----BEGIN ', HEAD, `${HEAD}\n`, `${HEAD}\n${WORD}`],
  'the end of a private key': ['-----END ', END, `${HEAD}${END}`],
  'a web address': ['https://', 'https://a,', 'http://a:b@'],
  'no service': ['a', '1', '\n', '\\n', ','],
};

describe('Tokens in what was said', () => {
  it.each(Object.entries(BEGINNINGS))('are looked for in bounded time in a long message, those of %s', (_, beginnings) => {
    for (const beginning of beginnings.flatMap((one) => [one, `${one}-`])) {
      const message = beginning.repeat(300_000 / beginning.length);
      // A part of it first, so nobody waits for all of it when that takes too long.
      for (const length of [60_000, 300_000]) {
        const from = performance.now();
        hide(message.slice(0, length));
        expect(performance.now() - from, `${length} characters of ${JSON.stringify(beginning)}`).toBeLessThan(1_000);
      }
    }
  });

  it('are hidden however long they are', () => {
    const long = 'a1B2'.repeat(2_000_000);
    expect(hide(`One: ${'ghp_' + long}.`)).toBe('One: [masked:token].');
    expect(hide(`${HEAD}${`\n${WORD}${WORD}`.repeat(100_000)}`)).toMatch(/^\[masked:token\]/);
  });

  it('are hidden after a line break or a tab that is written out, as in a file of data', () => {
    const tokens = ['ghp_' + WORD, 'sk-' + WORD, 'AKIA' + 'A1B2'.repeat(4), ['eyJ' + WORD, WORD, WORD].join('.'), '1234567890:AA' + WORD];
    for (const token of tokens) {
      const log = (word: string) => JSON.stringify({ log: `Set up.\n${word}\r\n${word}\t${word}` });
      expect(hide(log(token))).toBe(log('[masked:token]'));
      // A path and a word that goes on are none.
      const kept = [`C:\\new${token}`, `C:\\temp\\x${token}`];
      expect(kept.map(hide)).toEqual(kept);
    }
  });
});
