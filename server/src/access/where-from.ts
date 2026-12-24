import type { FastifyRequest } from 'fastify';
import { proxyHeaders } from '../own-devices.js';

export type Asked = Pick<FastifyRequest, 'headers' | 'socket'>;

export const loopback = (address = '') => /^(?:::ffff:)?127(?:\.\d{1,3}){3}$|^::1$/.test(address);

/** Whether somebody at the computer itself asks: over a direct connection from it, not one that a proxy on it passes on. */
export const isHere = (req: Asked): boolean => loopback(req.socket.remoteAddress) && !proxyHeaders(req.headers).length;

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
