import os from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computerOf, type Asked } from '../access/where-from.js';

const asks = (remoteAddress: string | undefined, headers: Record<string, string> = {}) =>
  computerOf({ headers, socket: { remoteAddress } } as unknown as Asked);

describe('which computer asks', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is this one over its own addresses, whichever of them the page has', () => {
    vi.spyOn(os, 'networkInterfaces').mockReturnValue({ net: [{ address: '100.64.0.5' }, { address: 'fd7a::5' }] } as never);
    for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '100.64.0.5', '::ffff:100.64.0.5', 'fd7a::5']) expect(asks(address), address).toBe('this');
    // The proxy of Tailscale on this computer says who asked it.
    expect(asks('127.0.0.1', { 'x-forwarded-for': '100.64.0.5' })).toBe('this');
  });

  it('is another one by its address in Tailscale, which stays with it', () => {
    vi.spyOn(os, 'networkInterfaces').mockReturnValue({});
    for (const address of ['100.64.0.9', 'fd7a:115c:a1e0::9']) expect(asks(address), address).toBe(address);
    expect(asks('::ffff:100.64.0.9')).toBe('100.64.0.9');
    expect(asks('127.0.0.1', { 'x-forwarded-for': '100.64.0.9, 127.0.0.1' })).toBe('100.64.0.9');
  });

  it('is nobody to name in a home network, whose addresses move, or over the internet, where one stands for a whole house', () => {
    vi.spyOn(os, 'networkInterfaces').mockReturnValue({});
    for (const address of ['192.168.1.20', '10.0.0.3', '172.20.1.1', 'fd12::9', 'fe80::1']) expect(asks(address), address).toBeNull();
    expect(asks('203.0.113.7')).toBeNull();
    expect(asks('127.0.0.1', { 'x-forwarded-for': '203.0.113.7' })).toBeNull();
    // Something passed it on and does not say from where, so it need not be this computer.
    expect(asks('127.0.0.1', { 'x-forwarded-host': 'dusk.example' })).toBeNull();
    for (const address of [undefined, '', 'unknown', '999.1.1.1']) expect(asks(address), String(address)).toBeNull();
  });
});
