import { describe, expect, it } from 'vitest';
import {
  CONNECTOR_STATUSES, readyMethod, toolState, type ConnectMethod, type ConnectorConnectionStatus, type ToolState,
} from '../index.js';

const tool = (status: ConnectorConnectionStatus, methods: ConnectMethod[] = ['api_key'], usedBy: string[] = []) => ({ status, methods, usedBy });

describe('the state of a tool', () => {
  it('is decided by the connection first, whatever the scan found', () => {
    const byStatus: Record<ConnectorConnectionStatus, ToolState> = {
      connected: 'connected',
      // The last check failed, but the account is still there and is still read.
      error: 'connected',
      expired: 'sign_in_again',
      disconnected: 'not_connected',
      disabled: 'not_connected',
    };
    for (const status of CONNECTOR_STATUSES) {
      expect(toolState(tool(status)), status).toBe(byStatus[status]);
      if (byStatus[status] === 'not_connected') continue;
      expect(toolState(tool(status, ['gh_cli', 'api_key'], ['Codex'])), status).toBe(byStatus[status]);
    }
  });

  it('is locked while its saved key cannot be looked at, whatever was known of it before', () => {
    for (const status of ['connected', 'error', 'expired'] as const) {
      expect(toolState({ ...tool(status, []), locked: true }), status).toBe('locked');
    }
  });

  it('is found when a sign-in on the computer can be used, or an agent app uses the tool', () => {
    expect(toolState(tool('disconnected', ['gh_cli', 'api_key']))).toBe('found');
    expect(toolState(tool('disconnected', ['settings_file', 'api_key']))).toBe('found');
    expect(toolState(tool('disconnected', ['api_key'], ['Claude Code']))).toBe('found');
    // A key form or a sign-in page is a way in, not something found.
    expect(toolState(tool('disconnected', ['api_key', 'oauth']))).toBe('not_connected');
    expect(toolState(tool('disconnected', []))).toBe('not_connected');
  });

  it('names the way in that one press uses, and none when a key or a sign-in is still needed', () => {
    expect(readyMethod({ methods: ['gh_cli', 'api_key'] })).toBe('gh_cli');
    expect(readyMethod({ methods: ['settings_file', 'api_key', 'oauth'] })).toBe('settings_file');
    expect(readyMethod({ methods: ['api_key', 'oauth'] })).toBeNull();
  });
});
