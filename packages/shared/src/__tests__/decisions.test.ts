import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  computeNativeQuestionsHash, computeQuestionsHash, hashDecisionItem, legacyHashDecisionItem,
  matchesDraftBodyHash, normalizeDraftReceiptBodyHash, normalizeRuntimeQuestions, sha1Hex, sha256Hex,
  simpleTextHash,
} from '../index.js';

const node = (algorithm: 'sha1' | 'sha256', text: string) => createHash(algorithm).update(text).digest('hex');

// Lengths around the 55, 56 and 64 byte block edges, then characters that take 2, 3 and 4 bytes, and
// a lone surrogate, which both Node and TextEncoder replace.
const TEXTS = [
  '', 'a', 'x'.repeat(54), 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(63), 'x'.repeat(64), 'x'.repeat(65),
  'x'.repeat(119), 'x'.repeat(120), 'y'.repeat(5000), 'Déploiement prêt ?', '決定してください', 'Ship it 🚀🌇', 'cut \ud83d off',
];

describe('hash functions', () => {
  it.each(TEXTS.map((text) => [text.length, text] as const))('match Node for %i characters', (_length, text) => {
    expect(sha256Hex(text)).toBe(node('sha256', text));
    expect(sha1Hex(text)).toBe(node('sha1', text));
  });

  it('match Node for every length up to three blocks', () => {
    for (let length = 0; length <= 200; length += 1) {
      const text = 'é'.repeat(length);
      expect(sha1Hex(text)).toBe(node('sha1', text));
      expect(sha256Hex(text)).toBe(node('sha256', text));
    }
  });

  it('treats Windows and Unix line ends alike in the text marker', () => {
    expect(simpleTextHash('a\r\nb')).toBe(simpleTextHash('a\nb'));
    expect(simpleTextHash('a')).not.toBe(simpleTextHash('b'));
  });
});

describe('decision hashes', () => {
  const item = { ask: ' Deploy to staging? ', context: ' Build 42 ', defaultAction: ' Deploy ' };

  // These are the input formats earlier versions stored. A change here makes saved answers look stale.
  it('keeps the stored format: trimmed question, context and default', () => {
    expect(hashDecisionItem(item)).toBe(node('sha1', 'Deploy to staging?|Build 42|Deploy').slice(0, 16));
    expect(hashDecisionItem({ ask: 'A', defaultAction: '' })).toBe(node('sha1', 'A||').slice(0, 16));
  });

  it('keeps the older format: lower case, without context', () => {
    expect(legacyHashDecisionItem(item)).toBe(node('sha1', 'deploy to staging?|deploy').slice(0, 16));
  });

  it('changes with the question, its context or its default', () => {
    const base = hashDecisionItem(item);
    expect(hashDecisionItem({ ...item, ask: 'Deploy to production?' })).not.toBe(base);
    expect(hashDecisionItem({ ...item, context: 'Build 43' })).not.toBe(base);
    expect(hashDecisionItem({ ...item, defaultAction: 'Wait' })).not.toBe(base);
  });
});

describe('question hashes', () => {
  const raw = [{
    id: 'q1', header: 'Region', question: 'Which region?', multiSelect: false,
    options: [{ label: 'East', description: 'Cheaper' }, { value: 'West' }, { description: 'no label' }],
  }];

  it('is the SHA-256 of the normalized questions', () => {
    const canonical = [{
      id: 'q1', header: 'Region', question: 'Which region?', multiSelect: false,
      options: [{ label: 'East', description: 'Cheaper' }, { label: 'West', description: '' }],
    }];
    expect(computeQuestionsHash(normalizeRuntimeQuestions(raw))).toBe(node('sha256', JSON.stringify(canonical)));
  });

  it('gives the browser and the server the same hash for a list or its JSON text', () => {
    const server = computeQuestionsHash(normalizeRuntimeQuestions(raw));
    expect(computeNativeQuestionsHash(raw)).toBe(server);
    expect(computeNativeQuestionsHash(JSON.stringify(raw))).toBe(server);
  });

  it('agrees when a long question is cut right after a space', () => {
    const long = [{ question: `${'x'.repeat(3999)} tail` }];
    expect(computeNativeQuestionsHash(long)).toBe(computeQuestionsHash(normalizeRuntimeQuestions(long)));
  });

  it('changes when an option changes meaning', () => {
    const changed = [{ ...raw[0], options: [{ label: 'East', description: 'Closer' }, { value: 'West' }] }];
    expect(computeNativeQuestionsHash(changed)).not.toBe(computeNativeQuestionsHash(raw));
  });

  it.each([null, undefined, '', 'not json', '{}', [], [{}], [{ question: '   ' }]])('has no hash for %j', (value) => {
    expect(computeNativeQuestionsHash(value)).toBeNull();
  });
});

describe('draft hashes', () => {
  it('matches the exact text, the same words respaced, and a prefixed hash', () => {
    const body = 'Hi there,\n\nthe export is fixed.';
    expect(matchesDraftBodyHash(body, node('sha256', body))).toBe(true);
    expect(matchesDraftBodyHash(body, `sha256:${node('sha256', body).toUpperCase()}`)).toBe(true);
    expect(matchesDraftBodyHash(body, normalizeDraftReceiptBodyHash('Hi there, the export   is fixed.'))).toBe(true);
    expect(matchesDraftBodyHash(body, node('sha256', 'Hi there, the import is fixed.'))).toBe(false);
  });
});
