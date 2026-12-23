import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { folderOf, quote, readVersion } from '../build-info.js';

const code = await import(path.resolve(import.meta.dirname, '../../../scripts/lib/code.mjs'));

describe('What "About" says of the copy that runs', () => {
  const stamp = { id: 'a-build', commit: '0123456789abcdef0123456789abcdef01234567', time: 1_798_050_000, changed: false };

  it('names the version in the words of the update command', () => {
    expect(readVersion(stamp)).toEqual({ name: code.describe(stamp), changed: false });
    expect(readVersion({ ...stamp, changed: true })?.changed).toBe(true);
    expect(readVersion({ id: 'a-build' })).toBeNull();
  });

  it('names the folder a person knows, ready for a terminal', () => {
    expect(quote(folderOf("/Users/me/Dana's apps/inbox/.versions/2026-12-23-0123456"))).toBe("'/Users/me/Dana'\\''s apps/inbox'");
    expect(quote(folderOf('/home/me/inbox'))).toBe('/home/me/inbox');
  });
});
