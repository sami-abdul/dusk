import { BlockList, isIP } from 'node:net';
import os from 'node:os';
import type { FastifyRequest } from 'fastify';
import { proxyHeaders, THIS_COMPUTER_NAME } from '../own-devices.js';

export type Asked = Pick<FastifyRequest, 'headers' | 'socket'>;

export const loopback = (address = '') => /^(?:::ffff:)?127(?:\.\d{1,3}){3}$|^::1$/.test(address);

/** Whether somebody at the computer itself asks: over a direct connection from it, not one that a proxy on it passes on. */
export const isHere = (req: Asked): boolean => loopback(req.socket.remoteAddress) && !proxyHeaders(req.headers).length;

/** The addresses of a home or an office network, and of Tailscale. Each belongs to one computer there. */
const NEARBY = new BlockList();
for (const [net, bits] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10]] as const) NEARBY.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['fc00::', 7], ['fe80::', 10]] as const) NEARBY.addSubnet(net, bits, 'ipv6');

/**
 * Which computer asks, as a name that two browsers on it share. Null where nobody can say, such as over the internet, where
 * a whole house has one address. It keeps a person from being told twice, and lets nobody in.
 */
export function computerOf(req: Asked): string | null {
  const passedOn = proxyHeaders(req.headers).length > 0;
  const [first] = String((passedOn ? req.headers['x-forwarded-for'] : req.socket.remoteAddress) ?? '').split(',');
  const address = first.trim().replace(/^::ffff:(?=\d)/, '');
  const kind = isIP(address);
  if (kind === 0) return null;
  // Through a proxy on this computer its own address is one that the proxy saw.
  if (loopback(address) || Object.values(os.networkInterfaces()).flat().some((own) => own?.address === address)) return THIS_COMPUTER_NAME;
  return NEARBY.check(address, kind === 6 ? 'ipv6' : 'ipv4') ? address : null;
}

/** How a browser reaches this copy. This server speaks http, so only the proxy in front of it can say. */
export interface Scheme {
  /** A proxy on this computer says the browser came over https. */
  https: boolean;
  /** Some proxy says so. One on another computer cannot be told from a visitor who wrote the header. */
  claimsHttps: boolean;
}
export function schemeOf(req: Asked): Scheme {
  const claimsHttps = req.headers['x-forwarded-proto'] === 'https';
  return { claimsHttps, https: claimsHttps && loopback(req.socket.remoteAddress) };
}
