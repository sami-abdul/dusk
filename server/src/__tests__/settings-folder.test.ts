import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config.js';
import { isQuietAt } from '../onboarding/quiet-hours.js';

let home: string;

const settings = (folder: string, name: string, content: string) => {
  const file = path.join(home, '.config', folder, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
};

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-folder-'));
  vi.stubEnv('COMMAND_INBOX_CONFIG', undefined);
  vi.stubEnv('COMMAND_INBOX_PORT', undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('settings folder', () => {
  it('reads the existing folder', () => {
    settings('command-inbox', 'workspaces.json', '{"port": 9001}');
    expect(loadConfig(home).port).toBe(9001);
  });

  it('reads the newer folder when only that one exists', () => {
    settings('dusk', 'workspaces.json', '{"port": 9002}');
    const linear = settings('dusk', 'linear.env', '');
    const config = loadConfig(home);
    expect(config.port).toBe(9002);
    expect(config.linearEnvFile).toBe(linear);
  });

  it('prefers the existing folder, so a second one never changes a running host', () => {
    settings('command-inbox', 'workspaces.json', '{"port": 9001}');
    settings('dusk', 'workspaces.json', '{"port": 9002}');
    expect(loadConfig(home).port).toBe(9001);
  });

  it('looks for each file on its own', () => {
    settings('command-inbox', 'workspaces.json', '{"port": 9001}');
    const linear = settings('command-inbox', 'linear.env', '');
    const plane = settings('dusk', 'plane.env', '');
    expect(loadConfig(home)).toMatchObject({ port: 9001, linearEnvFile: linear, planeEnvFile: plane });
  });

  it('lets COMMAND_INBOX_CONFIG and a path in the settings win', () => {
    settings('command-inbox', 'workspaces.json', '{"port": 9001}');
    settings('command-inbox', 'linear.env', '');
    vi.stubEnv('COMMAND_INBOX_CONFIG', settings('elsewhere', 'mine.json', '{"port": 9003, "linearEnvFile": "/run/keys/linear"}'));
    expect(loadConfig(home)).toMatchObject({ port: 9003, linearEnvFile: '/run/keys/linear' });
  });

  it('works with no settings at all', () => {
    const config = loadConfig(home);
    expect(config.port).toBe(8470);
    expect(config.linearEnvFile).toBe(path.join(home, '.config', 'command-inbox', 'linear.env'));
    expect(config.planeEnvFile).toBe(path.join(home, '.config', 'command-inbox', 'plane.env'));
    expect(config.workspaces.length).toBeGreaterThan(0);
  });

  it('names the file it could not read and carries on with the defaults', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const broken = settings('dusk', 'workspaces.json', '{');
    expect(loadConfig(home).port).toBe(8470);
    expect(String(warn.mock.calls[0][0])).toContain(broken);
  });
});

describe('quiet hours before setup', () => {
  it('are setup\'s default night on the clock of this server, or the hours the settings file names in Pakistan time', () => {
    vi.stubEnv('TZ', 'Asia/Tokyo');
    const quietAt = (iso: string) => isQuietAt(loadConfig(home).quietHours, new Date(iso));
    // 22:00 to 08:00 in Tokyo, which is nine hours ahead of UTC all year.
    expect(['T12:59', 'T13:00', 'T22:59', 'T23:00'].map((time) => quietAt(`2026-12-17${time}:00Z`))).toEqual([false, true, true, false]);
    settings('command-inbox', 'workspaces.json', '{"quietHoursPkt": {"start": 23, "end": 6}}');
    // 23:00 to 06:00 in Karachi, five hours ahead of UTC all year.
    expect(['T17:59', 'T18:00', 'T00:59', 'T01:00'].map((time) => quietAt(`2026-12-17${time}:00Z`))).toEqual([false, true, true, false]);
  });
});
