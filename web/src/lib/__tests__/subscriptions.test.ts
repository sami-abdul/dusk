import { describe, expect, it } from 'vitest';
import { splitModelId } from '../subscriptions';

describe('splitModelId', () => {
  it('separates the vendor prefix from the part that names the model', () => {
    expect(splitModelId('claude-opus-5-5')).toEqual({ prefix: 'claude-', name: 'opus-5-5' });
  });

  it('leaves an id with no known prefix whole', () => {
    expect(splitModelId('gpt-6.2-sol')).toEqual({ prefix: '', name: 'gpt-6.2-sol' });
    expect(splitModelId('claude-')).toEqual({ prefix: '', name: 'claude-' });
    expect(splitModelId('')).toEqual({ prefix: '', name: '' });
  });
});
