import { zohoConsole, ZOHO_REGIONS } from '@dusk/shared';
import type { ApiKeyField, ApiKeyForm } from '@dusk/shared/types';
import type { HealthProbeRequest } from './health-monitor.js';

/**
 * Services that take a key the user pastes, how a key is sent, and how one read request checks it.
 * The request is built here for both the first check and later health checks, so the key is used
 * in one way only. No function here logs, returns or throws the key.
 */

export type ApiKeyValues = Partial<Record<ApiKeyField['id'], string>>;

/** Non-secret settings stored beside a key, such as Plane's workspace or Jira's site. */
export type ApiKeySettings = Partial<Record<Exclude<ApiKeyField['id'], 'apiKey'>, string>>;

/** The person a key belongs to, as the service names them. Comms marks what they wrote as theirs. */
export interface KeyOwner {
  name: string | null;
  address: string | null;
}

interface ApiKeyService {
  form: ApiKeyForm;
  request(key: string, settings: ApiKeySettings): Omit<HealthProbeRequest, 'timeoutMs'>;
  /** The account the service reported, from the check's answer. Null when it names none. */
  account(body: unknown, settings: ApiKeySettings): string | null;
  /** The same answer's name and address of the person whose key it is, for a service that says them. */
  me?(body: unknown): KeyOwner;
  /** Slack answers 200 with `{ ok: false }` for a refused token. */
  okBody?: (body: unknown) => boolean;
}

const KEY = (label: string, placeholder: string): ApiKeyField => ({ id: 'apiKey', label, secret: true, placeholder });
const str = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 200) : null);
const rec = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const owner = (name: unknown, address: unknown): KeyOwner => ({ name: str(name), address: str(address) });
/** Whose mailbox it is, from Microsoft's answer to `/me`. */
export function mailboxOwner(text: string | undefined): KeyOwner {
  const body = rec(parseBody(text));
  return owner(body.displayName, body.mail ?? body.userPrincipalName);
}
const missiveMe = (body: unknown) => {
  const users = rec(body).users;
  return Array.isArray(users) ? users.map(rec).find((user) => user.me === true) : undefined;
};

const USER_AGENT = 'command-inbox-connector-check';

export const API_KEY_SERVICES: Readonly<Record<string, ApiKeyService>> = {
  github: {
    form: {
      fields: [KEY('Personal access token', 'github_pat_…')],
      helpUrl: 'https://github.com/settings/personal-access-tokens/new',
      helpText: 'Make a fine-grained token with read access to pull requests and issues.',
    },
    request: (key) => ({
      url: 'https://api.github.com/user',
      method: 'GET',
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${key}`, 'User-Agent': USER_AGENT },
    }),
    account: (body) => str(rec(body).login),
    me: (body) => owner(rec(body).name, rec(body).email),
  },
  gitlab: {
    form: {
      fields: [
        KEY('Personal access token', 'glpat-…'),
        { id: 'baseUrl', label: 'GitLab address', secret: false, placeholder: 'https://gitlab.com', defaultValue: 'https://gitlab.com', optional: true },
      ],
      helpUrl: 'https://gitlab.com/-/user_settings/personal_access_tokens',
      helpText: 'Make a token with the read_api scope.',
    },
    request: (key, s) => ({
      url: `${s.baseUrl ?? 'https://gitlab.com'}/api/v4/user`,
      method: 'GET',
      headers: { 'PRIVATE-TOKEN': key },
    }),
    account: (body) => str(rec(body).username),
    me: (body) => owner(rec(body).name, rec(body).email),
  },
  linear: {
    form: {
      fields: [KEY('Personal API key', 'lin_api_…')],
      helpUrl: 'https://linear.app/settings/account/security',
      helpText: 'Under Personal API keys, make a key with read access.',
    },
    request: (key) => ({
      url: 'https://api.linear.app/graphql',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: key },
      body: JSON.stringify({ query: '{ viewer { name email } }' }),
    }),
    account: (body) => {
      const viewer = rec(rec(rec(body).data).viewer);
      return str(viewer.email) ?? str(viewer.name);
    },
    me: (body) => {
      const viewer = rec(rec(rec(body).data).viewer);
      return owner(viewer.name, viewer.email);
    },
    okBody: (body) => Boolean(rec(rec(body).data).viewer) && !rec(body).errors,
  },
  plane: {
    form: {
      fields: [
        KEY('API key', 'plane_api_…'),
        { id: 'workspace', label: 'Workspace slug', secret: false, placeholder: 'my-team' },
        { id: 'baseUrl', label: 'Plane address', secret: false, placeholder: 'https://api.plane.so', defaultValue: 'https://api.plane.so', optional: true },
      ],
      helpUrl: 'https://app.plane.so/profile/api-tokens',
      helpText: 'In Plane, open Profile settings, then Personal access tokens. The slug is the part after the address in your workspace link.',
    },
    request: (key, s) => ({
      url: `${s.baseUrl ?? 'https://api.plane.so'}/api/v1/workspaces/${encodeURIComponent(s.workspace ?? '')}/projects/`,
      method: 'GET',
      headers: { 'X-API-Key': key },
    }),
    account: (_body, s) => str(s.workspace),
  },
  jira: {
    form: {
      fields: [
        { id: 'site', label: 'Jira site', secret: false, placeholder: 'your-team.atlassian.net' },
        { id: 'email', label: 'Atlassian email', secret: false, placeholder: 'you@example.com' },
        KEY('API token', 'ATATT…'),
      ],
      helpUrl: 'https://id.atlassian.com/manage-profile/security/api-tokens',
      helpText: 'Make an API token. It has the same access as your account.',
    },
    request: (key, s) => ({
      url: `https://${s.site ?? ''}/rest/api/3/myself`,
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Basic ${Buffer.from(`${s.email ?? ''}:${key}`).toString('base64')}`,
      },
    }),
    account: (body, s) => str(rec(body).emailAddress) ?? str(rec(body).displayName) ?? str(s.email),
    me: (body) => owner(rec(body).displayName, rec(body).emailAddress),
  },
  missive: {
    form: {
      fields: [KEY('API token', 'missive_pat-…')],
      helpUrl: 'https://missiveapp.com/help/api-documentation/getting-started',
      helpText: 'In Missive, open Preferences, then API, and make a token.',
    },
    request: (key) => ({
      url: 'https://public.missiveapp.com/v1/users',
      method: 'GET',
      headers: { Authorization: `Bearer ${key}` },
    }),
    account: (body) => str(missiveMe(body)?.email) ?? str(missiveMe(body)?.name),
    me: (body) => owner(missiveMe(body)?.name, missiveMe(body)?.email),
  },
  slack: {
    form: {
      fields: [KEY('Bot or user token', 'xoxb-…')],
      helpUrl: 'https://api.slack.com/apps',
      helpText: 'Give your Slack app channels:read, channels:history, im:read, im:history and users:read. Add chat:write to reply. Install the app and copy its token.',
    },
    request: (key) => ({
      url: 'https://slack.com/api/auth.test',
      method: 'POST',
      headers: { Authorization: `Bearer ${key}` },
    }),
    account: (body) => {
      const user = str(rec(body).user);
      const team = str(rec(body).team);
      return user && team ? `${user} on ${team}` : (user ?? team);
    },
    okBody: (body) => rec(body).ok === true,
  },
};

/** Zoho Mail's form. Its values are no key that is sent with a read: `zoho/account.ts` exchanges them for a session. */
export const ZOHO_FORM: ApiKeyForm = {
  fields: [
    { id: 'region', label: 'Where you open Zoho Mail', secret: false, placeholder: ZOHO_REGIONS[0], defaultValue: ZOHO_REGIONS[0] },
    { id: 'clientId', label: 'Client ID', secret: false, placeholder: '1000.…' },
    { id: 'clientSecret', label: 'Client secret', secret: true, placeholder: '' },
    { id: 'code', label: 'Code', secret: true, placeholder: '1000.…' },
  ],
  helpUrl: zohoConsole(ZOHO_REGIONS[0]),
  helpText: 'Make a Self Client once in the API console of Zoho.',
};

export function apiKeyService(id: string): ApiKeyService | undefined {
  return Object.prototype.hasOwnProperty.call(API_KEY_SERVICES, id) ? API_KEY_SERVICES[id] : undefined;
}

export class ApiKeyInputError extends Error {}

/** An address the user typed: `https`, or `http` on a loopback address, with no path, query or sign-in. */
export function normalizeBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new ApiKeyInputError('Enter the full address, starting with https://.');
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new ApiKeyInputError('The address must start with https://.');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new ApiKeyInputError('Enter only the address, with nothing after it.');
  }
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
}

/** Checks the form's values and splits them into the key and the settings stored beside it. */
export function readApiKeyValues(id: string, values: ApiKeyValues): { key: string; settings: ApiKeySettings } {
  const service = apiKeyService(id);
  if (!service) throw new ApiKeyInputError('This service does not take a key.');
  const settings: ApiKeySettings = {};
  let key = '';
  for (const field of service.form.fields) {
    const value = (values[field.id] ?? '').trim() || field.defaultValue || '';
    if (!value) {
      if (field.optional) continue;
      throw new ApiKeyInputError(`Enter the ${field.label.toLowerCase()}.`);
    }
    if (value.length > 2048) throw new ApiKeyInputError(`The ${field.label.toLowerCase()} is too long.`);
    if (field.id === 'apiKey') {
      if (/\s/.test(value)) throw new ApiKeyInputError('The key has spaces in it. Paste it again.');
      key = value;
    } else if (field.id === 'baseUrl') {
      settings.baseUrl = normalizeBaseUrl(value);
    } else if (field.id === 'site') {
      const site = value.replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();
      if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(site)) throw new ApiKeyInputError('Enter the site as your-team.atlassian.net.');
      settings.site = site;
    } else if (field.id === 'workspace') {
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw new ApiKeyInputError('Enter the workspace slug from your Plane link.');
      settings.workspace = value;
    } else if (field.id === 'email') {
      if (!/^[^\s@]+@[^\s@]+$/.test(value)) throw new ApiKeyInputError('Enter the email you sign in to Atlassian with.');
      settings.email = value;
    }
  }
  return { key, settings };
}

export function parseBody(text: string | undefined): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** GitHub answers too many requests with 403 as well, which says nothing about the key. */
const saysTooMany = (body: string | undefined) => /rate limit|abuse detection/i.test(str(rec(parseBody(body)).message) ?? '');

/** Whether a check answer means the key works, and the account it names. */
export function apiKeyVerdict(
  id: string,
  response: { status: number; body?: string },
  settings: ApiKeySettings
): { ok: true; account: string | null; me: KeyOwner | null } | { ok: false; refused: boolean; tooMany?: boolean } {
  const service = apiKeyService(id);
  if (!service) return { ok: false, refused: false };
  const tooMany = response.status === 429 || (response.status === 403 && saysTooMany(response.body));
  if (tooMany) return { ok: false, refused: false, tooMany };
  if (response.status === 401 || response.status === 403) return { ok: false, refused: true };
  if (response.status < 200 || response.status >= 300) return { ok: false, refused: false };
  const body = parseBody(response.body);
  if (service.okBody && !service.okBody(body)) return { ok: false, refused: true };
  return { ok: true, account: service.account(body, settings), me: service.me?.(body) ?? null };
}

// ---- Setup list ----

/**
 * Services on setup's tools screen, in order. Gmail is deferred. `whatsapp` marks where the web app draws
 * its own WhatsApp row. WhatsApp on the Mac has no sign-in, so the server lists no service for it.
 */
export const SETUP_SERVICE_ORDER = ['github', 'linear', 'plane', 'gitlab', 'jira', 'slack', 'whatsapp', 'missive', 'outlook-zoho', 'zoho-mail'] as const;

/** Whether Dusk reads this tool. An account of any other one, such as Gmail, comes from an older version and can only be removed. */
export const isSetupService = (id: string): boolean => (SETUP_SERVICE_ORDER as readonly string[]).includes(id);

/** What each service brings to the inbox, in a few words. */
export const SETUP_BLURBS: Readonly<Record<string, string>> = {
  github: 'Pull requests and reviews that wait on you',
  gitlab: 'Merge requests and issues assigned to you',
  linear: 'Issues assigned to you and due',
  plane: 'Issues assigned to you and due',
  jira: 'Tickets assigned to you',
  slack: 'Messages that wait on your reply',
  missive: 'Conversations that wait on your reply',
  'outlook-zoho': 'Email that waits on your reply',
  'zoho-mail': 'Email that waits on your reply',
};

/** Words in an MCP server's name, host or package that point at a service. */
const SERVICE_MATCHERS: readonly [string, RegExp][] = [
  ['github', /github|githubcopilot/i],
  ['gitlab', /gitlab/i],
  ['linear', /linear/i],
  ['plane', /(^|[^a-z])plane([^a-z]|$)|plane\.so|makeplane/i],
  ['jira', /jira|atlassian/i],
  ['slack', /slack/i],
  ['missive', /missive/i],
  ['outlook-zoho', /outlook|office365|microsoft365/i],
  // Zoho has many products, and each has a server like this. Only the one for mail is this tool.
  ['zoho-mail', /zoho[^a-z]*mail/i],
];

/** The catalog service an MCP server points at, from its name, host and package words. */
export function matchService(name: string, host: string | null, hints: readonly string[] = []): string | null {
  for (const text of [host ?? '', name, ...hints]) {
    if (!text) continue;
    const hit = SERVICE_MATCHERS.find(([, re]) => re.test(text));
    if (hit) return hit[0];
  }
  return null;
}
