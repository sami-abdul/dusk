import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';

/*
 * Every test file runs with an empty home folder and none of the variables that name a T3 folder, a
 * T3 command or the inbox's own settings. A test that builds its config from loadConfig() then reads
 * no settings file of this host, so it never reaches a real tracker, vault, kit, T3 or tailnet, and
 * its speed does not depend on what the host has installed.
 *
 * The temp folder is named by its real path. macOS names it through a link, `/var` to `/private/var`,
 * and Dusk follows links, so a test would compare two names of one folder.
 */
process.env.TMPDIR = fs.realpathSync(os.tmpdir());
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dusk-test-home-'));
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.TAILSCALE_BIN = path.join(home, 'no-tailscale');
for (const name of Object.keys(process.env)) {
  if (name.startsWith('COMMAND_INBOX_') || name.startsWith('DUSK_') || ['T3_DATA_DIR', 'T3CODE_HOME', 'T3_CLI_BIN'].includes(name)) {
    delete process.env[name];
  }
}
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));
