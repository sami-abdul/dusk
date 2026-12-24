/** Runtime schemas for `access.ts`. */

import { z } from 'zod';
import {
  BROWSER_NAMES, DEVICE_NAMES, PHONE_ADDRESS_PROBLEMS,
  type AccessState, type BrowserKind, type DeviceKind, type PhoneCode, type PhoneCodeFate, type PhoneCodeResponse, type SignIn,
  type SignInRequest,
} from './access.js';

const words = <T extends string>(names: Record<T, string>) => z.enum(Object.keys(names) as [T, ...T[]]);
const device = words<DeviceKind>(DEVICE_NAMES);
const browser = words<BrowserKind>(BROWSER_NAMES);

/** `POST /api/auth/session`. */
export const signInRequestSchema = z
  .object({
    link: z.string().min(1).max(128).optional(),
    typed: z.string().trim().min(1).max(1024).optional(),
    tryId: z.string().min(16).max(64).optional(),
    device: device.optional(),
    browser: browser.optional(),
  })
  .strict()
  .refine((body) => (body.link === undefined) !== (body.typed === undefined), 'Send a code or an access token.') satisfies z.ZodType<SignInRequest>;

export const signInSchema = z.object({
  id: z.string(),
  device,
  browser,
  signedInAt: z.string(),
  usedAt: z.string(),
  current: z.boolean(),
}) satisfies z.ZodType<SignIn>;

export const accessStateSchema = z.object({
  signIns: z.array(signInSchema),
  oldAlerts: z.number().int().nonnegative(),
  tailscaleOpens: z.boolean(),
}) satisfies z.ZodType<AccessState>;

export const phoneCodeSchema = z.object({
  id: z.string(),
  address: z.string(),
  typed: z.string(),
  secondsLeft: z.number().int().nonnegative(),
  qr: z.array(z.string()),
}) satisfies z.ZodType<PhoneCode>;

export const phoneCodeResponseSchema = z.object({
  code: phoneCodeSchema.nullable(),
  missing: z.object({
    problem: z.enum(PHONE_ADDRESS_PROBLEMS),
    command: z.string().nullable(),
    allowAt: z.string().optional(),
    refused: z.string().optional(),
  }).nullable(),
}) satisfies z.ZodType<PhoneCodeResponse>;

export const phoneCodeFateSchema = z.object({
  works: z.boolean(),
  usedBy: z.object({ device, browser }).nullable(),
}) satisfies z.ZodType<PhoneCodeFate>;
