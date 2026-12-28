import { ZOHO_RIGHTS } from '@dusk/shared';
import { BRAND } from '@dusk/shared/brand';
import type { ConnectorCatalogEntry, ConnectorCategory } from './types.js';

/**
 * First-class Tier B connector catalog.
 *
 * Every connector requests the least access the provider offers for its job. Where a provider has
 * no narrower scope, such as Gmail's compose permission, the label says what else it allows.
 * Client & Team Comms connectors enforce `sendPolicy: 'confirm_before_send'`
 * so zero external messages are ever sent unattended.
 */
export const CONNECTOR_CATALOG: readonly ConnectorCatalogEntry[] = [
  // ---- Code & Trackers ----
  {
    id: 'github',
    name: 'GitHub',
    category: 'code_and_trackers',
    // GitHub has no read-only scope for notifications or commit statuses: `notifications` can mark
    // threads read and change subscriptions, and `repo:status` can write statuses. Only the
    // identity scope is asked for. Pull requests and checks come from the GitHub CLI on the host.
    description:
      'Your GitHub identity, read only. Pull requests, reviews and checks come from the GitHub CLI on this host.',
    scopes: ['read:user'],
    scopeDetails: [
      { scope: 'read:user', label: 'Read your GitHub profile. Nothing can be changed.', access: 'read' },
    ],
    sendPolicy: 'read_only',
    oauth: {
      authorizationUrl: 'https://github.com/login/oauth/authorize',
      tokenUrl: 'https://github.com/login/oauth/access_token',
      pkceRequired: true,
      challengeMethod: 'S256',
      clientIdEnvVar: 'DUSK_OAUTH_GITHUB_CLIENT_ID',
      clientSecretEnvVar: 'DUSK_OAUTH_GITHUB_CLIENT_SECRET',
      supportsRefresh: true,
      defaultScopes: ['read:user'],
    },
    healthProbe: {
      url: 'https://api.github.com/user',
      method: 'GET',
      expectedStatuses: [200],
      label: 'GitHub API /user',
      headers: { Accept: 'application/vnd.github+json' },
    },
    nudge: {
      mentionLabel: 'GitHub',
      ctaLabel: 'Connect GitHub (read-only)',
      keywords: ['github', 'pull request', 'gh pr'],
      regexSources: ['\\bgithub\\.com\\b', '\\bgithub\\b', '\\bPR\\s*#\\d+\\b'],
    },
  },
  {
    id: 'gitlab',
    name: 'GitLab',
    category: 'code_and_trackers',
    description: 'Merge requests, pipeline states, and assigned GitLab issues.',
    scopes: ['read_user', 'read_api'],
    scopeDetails: [
      { scope: 'read_user', label: 'Read your GitLab profile identity', access: 'read' },
      { scope: 'read_api', label: 'Read-only access to merge requests and issues', access: 'read' },
    ],
    sendPolicy: 'read_only',
    oauth: {
      authorizationUrl: 'https://gitlab.com/oauth/authorize',
      tokenUrl: 'https://gitlab.com/oauth/token',
      revokeUrl: 'https://gitlab.com/oauth/revoke',
      pkceRequired: true,
      challengeMethod: 'S256',
      clientIdEnvVar: 'DUSK_OAUTH_GITLAB_CLIENT_ID',
      clientSecretEnvVar: 'DUSK_OAUTH_GITLAB_CLIENT_SECRET',
      supportsRefresh: true,
      defaultScopes: ['read_user', 'read_api'],
    },
    healthProbe: {
      url: 'https://gitlab.com/api/v4/user',
      method: 'GET',
      expectedStatuses: [200],
      label: 'GitLab API /v4/user',
    },
    nudge: {
      mentionLabel: 'GitLab',
      ctaLabel: 'Connect GitLab (read-only)',
      keywords: ['gitlab', 'merge request'],
      regexSources: ['\\bgitlab\\.com\\b', '\\bgitlab\\b', '\\bMR\\s*!\\d+\\b'],
    },
  },
  {
    id: 'linear',
    name: 'Linear',
    category: 'code_and_trackers',
    description: 'Assigned Linear issues, cycles, due dates, and triage states.',
    scopes: ['read'],
    scopeDetails: [
      { scope: 'read', label: 'Read-only access to Linear issues, projects, and cycles', access: 'read' },
    ],
    sendPolicy: 'read_only',
    oauth: {
      authorizationUrl: 'https://linear.app/oauth/authorize',
      tokenUrl: 'https://api.linear.app/oauth/token',
      revokeUrl: 'https://api.linear.app/oauth/revoke',
      pkceRequired: true,
      challengeMethod: 'S256',
      clientIdEnvVar: 'DUSK_OAUTH_LINEAR_CLIENT_ID',
      clientSecretEnvVar: 'DUSK_OAUTH_LINEAR_CLIENT_SECRET',
      supportsRefresh: true,
      defaultScopes: ['read'],
      extraAuthParams: { prompt: 'consent' },
    },
    healthProbe: {
      url: 'https://api.linear.app/graphql',
      method: 'POST',
      expectedStatuses: [200],
      label: 'Linear GraphQL viewer',
      headers: { 'Content-Type': 'application/json' },
    },
    nudge: {
      mentionLabel: 'Linear',
      ctaLabel: 'Connect Linear (read-only)',
      keywords: ['linear'],
      regexSources: ['\\blinear\\.app\\b', '\\blinear\\b', '\\bLIN-\\d+\\b'],
    },
  },
  {
    id: 'plane',
    name: 'Plane',
    category: 'code_and_trackers',
    description: 'Workspace issues, cycles, and delivery deadlines from Plane.',
    scopes: ['read:issues', 'read:projects'],
    scopeDetails: [
      { scope: 'read:issues', label: 'Read-only access to assigned Plane issues', access: 'read' },
      { scope: 'read:projects', label: 'Read-only access to project names and states', access: 'read' },
    ],
    sendPolicy: 'read_only',
    oauth: {
      authorizationUrl: 'https://app.plane.so/oauth/authorize',
      tokenUrl: 'https://api.plane.so/oauth/token',
      pkceRequired: true,
      challengeMethod: 'S256',
      clientIdEnvVar: 'DUSK_OAUTH_PLANE_CLIENT_ID',
      clientSecretEnvVar: 'DUSK_OAUTH_PLANE_CLIENT_SECRET',
      supportsRefresh: true,
      defaultScopes: ['read:issues', 'read:projects'],
    },
    healthProbe: {
      url: 'https://api.plane.so/api/v1/users/me/',
      method: 'GET',
      expectedStatuses: [200],
      label: 'Plane API /users/me',
    },
    nudge: {
      mentionLabel: 'Plane',
      ctaLabel: 'Connect Plane (read-only)',
      keywords: ['plane.so', 'plane issue'],
      regexSources: ['\\bplane\\.so\\b', '\\bplane\\s+(issue|ticket|sprint|cycle)\\b'],
    },
  },
  {
    id: 'jira',
    name: 'Jira',
    category: 'code_and_trackers',
    description: 'Jira Cloud tickets, sprints, and blockers assigned to you.',
    scopes: ['read:jira-work', 'read:jira-user', 'offline_access'],
    scopeDetails: [
      { scope: 'read:jira-work', label: 'Read-only access to Jira issues and comments', access: 'read' },
      { scope: 'read:jira-user', label: 'Read your Jira account identity', access: 'read' },
      { scope: 'offline_access', label: 'Refresh read-only session without re-prompting', access: 'read' },
    ],
    sendPolicy: 'read_only',
    oauth: {
      authorizationUrl: 'https://auth.atlassian.com/authorize',
      tokenUrl: 'https://auth.atlassian.com/oauth/token',
      pkceRequired: true,
      challengeMethod: 'S256',
      clientIdEnvVar: 'DUSK_OAUTH_JIRA_CLIENT_ID',
      clientSecretEnvVar: 'DUSK_OAUTH_JIRA_CLIENT_SECRET',
      supportsRefresh: true,
      defaultScopes: ['read:jira-work', 'read:jira-user', 'offline_access'],
      extraAuthParams: { audience: 'api.atlassian.com', prompt: 'consent' },
    },
    healthProbe: {
      url: 'https://api.atlassian.com/oauth/token/accessible-resources',
      method: 'GET',
      expectedStatuses: [200],
      label: 'Jira accessible resources',
    },
    nudge: {
      mentionLabel: 'Jira',
      ctaLabel: 'Connect Jira (read-only)',
      keywords: ['jira', 'atlassian'],
      regexSources: ['\\bjira\\b', '\\batlassian\\.net\\b'],
    },
  },

  // ---- Client & Team Comms ----
  {
    id: 'gmail',
    name: 'Gmail',
    category: 'client_and_team_comms',
    description:
      "Read incoming threads and save replies as Gmail drafts. Google's compose permission can also send mail; replies are only ever saved as drafts.",
    scopes: [
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/gmail.compose',
    ],
    scopeDetails: [
      {
        scope: 'https://www.googleapis.com/auth/gmail.readonly',
        label: 'Read incoming threads and messages',
        access: 'read',
      },
      {
        scope: 'https://www.googleapis.com/auth/gmail.compose',
        label:
          'Save reply drafts. Google grants sending with this permission too, but replies are only saved as drafts and never sent.',
        access: 'draft',
      },
    ],
    sendPolicy: 'confirm_before_send',
    oauth: {
      authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: 'https://oauth2.googleapis.com/token',
      revokeUrl: 'https://oauth2.googleapis.com/revoke',
      pkceRequired: true,
      challengeMethod: 'S256',
      clientIdEnvVar: 'DUSK_OAUTH_GMAIL_CLIENT_ID',
      clientSecretEnvVar: 'DUSK_OAUTH_GMAIL_CLIENT_SECRET',
      supportsRefresh: true,
      defaultScopes: [
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/gmail.compose',
      ],
      extraAuthParams: { access_type: 'offline', prompt: 'consent' },
    },
    healthProbe: {
      url: 'https://gmail.googleapis.com/gmail/v1/users/me/profile',
      method: 'GET',
      expectedStatuses: [200],
      label: 'Gmail API /profile',
    },
    nudge: {
      mentionLabel: 'Gmail',
      ctaLabel: 'Connect Gmail (draft-only)',
      keywords: ['gmail'],
      regexSources: ['\\bgmail\\b', '\\bmail\\.google\\.com\\b'],
    },
  },
  {
    id: 'missive',
    name: 'Missive',
    category: 'client_and_team_comms',
    description: 'Read inbox email and send only the replies you confirm.',
    scopes: ['conversations:read', 'drafts:write'],
    scopeDetails: [
      { scope: 'conversations:read', label: 'Read shared inbox threads and teammate comments', access: 'read' },
      { scope: 'drafts:write', label: 'Send email replies you confirm', access: 'send' },
    ],
    sendPolicy: 'confirm_before_send',
    oauth: {
      authorizationUrl: 'https://missiveapp.com/oauth/authorize',
      tokenUrl: 'https://public.missiveapp.com/v1/oauth/token',
      pkceRequired: true,
      challengeMethod: 'S256',
      clientIdEnvVar: 'DUSK_OAUTH_MISSIVE_CLIENT_ID',
      clientSecretEnvVar: 'DUSK_OAUTH_MISSIVE_CLIENT_SECRET',
      supportsRefresh: true,
      defaultScopes: ['conversations:read', 'drafts:write'],
    },
    healthProbe: {
      url: 'https://public.missiveapp.com/v1/users',
      method: 'GET',
      expectedStatuses: [200],
      label: 'Missive API /v1/users',
    },
    nudge: {
      mentionLabel: 'Missive',
      ctaLabel: 'Connect Missive',
      keywords: ['missive'],
      regexSources: ['\\bmissive\\b', '\\bmissiveapp\\.com\\b'],
    },
  },
  {
    id: 'slack',
    name: 'Slack',
    category: 'client_and_team_comms',
    // These are bot scopes: the app reads only conversations it was added to, never all of yours.
    description:
      `Reads the full message history of public channels ${BRAND.name} is added to, and of direct messages with ${BRAND.name}, to find what waits on you. Send only the replies you confirm.`,
    scopes: ['channels:read', 'channels:history', 'im:read', 'im:history', 'users:read', 'chat:write'],
    scopeDetails: [
      { scope: 'channels:read', label: "List the workspace's public channels", access: 'read' },
      { scope: 'channels:history', label: `Read the full message history of public channels ${BRAND.name} is added to`, access: 'read' },
      { scope: 'im:read', label: `List direct messages with ${BRAND.name}`, access: 'read' },
      { scope: 'im:history', label: `Read the full history of direct messages with ${BRAND.name}`, access: 'read' },
      { scope: 'users:read', label: 'Resolve sender names', access: 'read' },
      { scope: 'chat:write', label: 'Post replies you confirm', access: 'send' },
    ],
    sendPolicy: 'confirm_before_send',
    oauth: {
      authorizationUrl: 'https://slack.com/oauth/v2/authorize',
      tokenUrl: 'https://slack.com/api/oauth.v2.access',
      revokeUrl: 'https://slack.com/api/auth.revoke',
      pkceRequired: true,
      challengeMethod: 'S256',
      clientIdEnvVar: 'DUSK_OAUTH_SLACK_CLIENT_ID',
      clientSecretEnvVar: 'DUSK_OAUTH_SLACK_CLIENT_SECRET',
      supportsRefresh: true,
      defaultScopes: ['channels:read', 'channels:history', 'im:read', 'im:history', 'users:read', 'chat:write'],
    },
    healthProbe: {
      url: 'https://slack.com/api/auth.test',
      method: 'POST',
      expectedStatuses: [200],
      label: 'Slack auth.test',
      bodyCheck: 'slack_ok',
    },
    nudge: {
      mentionLabel: 'Slack',
      ctaLabel: 'Connect Slack',
      keywords: ['slack'],
      regexSources: ['\\bslack\\b', '\\bslack\\.com\\b'],
    },
  },
  // WhatsApp has no OAuth sign-in. On the Mac it is read from the desktop app: see `server/src/whatsapp`.
  // This entry was once "Outlook / Zoho Mail". It only ever signed in to Microsoft, and stored
  // connections, routes, rules and cards hold its id, so the id and the client ID setting stay.
  // Zoho Mail is the tool `zoho-mail`, and none of that ever becomes its.
  {
    id: 'outlook-zoho',
    name: 'Outlook',
    category: 'client_and_team_comms',
    description:
      'Read incoming mail and save reply drafts in Outlook. The draft permission can also move or delete mail, and it cannot send.',
    scopes: ['Mail.Read', 'Mail.ReadWrite', 'offline_access'],
    scopeDetails: [
      { scope: 'Mail.Read', label: 'Read incoming client and team email threads', access: 'read' },
      {
        scope: 'Mail.ReadWrite',
        label: 'Save reply drafts. This permission can also move or delete mail. It cannot send.',
        access: 'draft',
      },
      { scope: 'offline_access', label: 'Keep session refreshed until revoked', access: 'read' },
    ],
    sendPolicy: 'confirm_before_send',
    oauth: {
      authorizationUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
      tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
      pkceRequired: true,
      challengeMethod: 'S256',
      clientIdEnvVar: 'DUSK_OAUTH_OUTLOOK_ZOHO_CLIENT_ID',
      clientSecretEnvVar: 'DUSK_OAUTH_OUTLOOK_ZOHO_CLIENT_SECRET',
      supportsRefresh: true,
      defaultScopes: ['Mail.Read', 'Mail.ReadWrite', 'offline_access'],
    },
    healthProbe: {
      url: 'https://graph.microsoft.com/v1.0/me',
      method: 'GET',
      expectedStatuses: [200],
      label: 'Mail API /me',
    },
    nudge: {
      mentionLabel: 'Outlook',
      ctaLabel: 'Connect Outlook (draft-only)',
      keywords: ['outlook'],
      regexSources: ['\\boutlook\\b'],
    },
  },
  // Zoho lets no app register itself, so the person makes a client of their own and pastes a code: see `zoho/`.
  // No sign-in page is ever opened. An install's own client ID would open one that has no way back here.
  {
    id: 'zoho-mail',
    name: 'Zoho Mail',
    category: 'client_and_team_comms',
    description: 'Read the mail in your Inbox that waits for an answer, and send only the replies you confirm.',
    scopes: [...ZOHO_RIGHTS],
    scopeDetails: [
      { scope: 'ZohoMail.accounts.READ', label: 'See which mailbox it is and your addresses there', access: 'read' },
      { scope: 'ZohoMail.folders.READ', label: 'Find the Inbox and the sent mail', access: 'read' },
      { scope: 'ZohoMail.messages.READ', label: 'Read incoming mail', access: 'read' },
      { scope: 'ZohoMail.messages.CREATE', label: 'Send replies you confirm', access: 'send' },
    ],
    sendPolicy: 'confirm_before_send',
    healthProbe: {
      url: 'https://mail.zoho.com/api/accounts',
      method: 'GET',
      expectedStatuses: [200],
      label: 'Zoho Mail accounts',
    },
    nudge: {
      mentionLabel: 'Zoho Mail',
      ctaLabel: 'Connect Zoho Mail',
      keywords: ['zoho mail'],
      regexSources: ['\\bzoho\\s?mail\\b', '\\bmail\\.zoho\\.'],
    },
  },
] as const;

const CATALOG_BY_ID = new Map<string, ConnectorCatalogEntry>(
  CONNECTOR_CATALOG.map((entry) => [entry.id, entry])
);

export function getConnectorCatalogEntry(id: string): ConnectorCatalogEntry | undefined {
  return CATALOG_BY_ID.get(id);
}

export function listConnectorCatalog(category?: ConnectorCategory): ConnectorCatalogEntry[] {
  if (!category) return [...CONNECTOR_CATALOG];
  return CONNECTOR_CATALOG.filter((entry) => entry.category === category);
}

export function isKnownConnectorId(id: string): boolean {
  return CATALOG_BY_ID.has(id);
}
