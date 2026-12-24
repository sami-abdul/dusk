import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { commandOf, folderOf, readVersion, typed } from '../build-info.js';

const code = await import(path.resolve(import.meta.dirname, '../../../scripts/lib/code.mjs'));
const product = await import(path.resolve(import.meta.dirname, '../../../scripts/lib/product.mjs'));

describe('What "About" says of the copy that runs', () => {
  const stamp = { id: 'a-build', commit: '0123456789abcdef0123456789abcdef01234567', time: 1_798_050_000, changes: '' };

  it('names the version in the words of the update command', () => {
    expect(readVersion(stamp)).toEqual({ name: code.describe(stamp), changes: '' });
    expect(readVersion({ ...stamp, changes: 'README.md' })?.changes).toBe('README.md');
    expect(readVersion({ id: 'a-build' })).toBeNull();
  });

  it('names the commands of the folder a person knows as the scripts do, short in the home folder', () => {
    const home = os.homedir();
    expect(commandOf(folderOf(`${home}/dusk/.versions/2026-12-23-0123456`), 'update.sh')).toBe('sh ~/dusk/scripts/update.sh');
    expect(commandOf('/srv/dusk', 'update.sh')).toBe('sh /srv/dusk/scripts/update.sh');
    for (const file of ['/srv/dusk', `${home}/dusk`, `${home}/my inbox`, `${home}/Dana's "$apps"`, '/srv/really!/dusk', `${home}er/dusk`, 'command-inbox']) {
      expect(typed(file)).toBe(product.typed(file));
    }
  });
});
