## Why

Step 4 of setup, Connect your tools, offers four hard-coded services and only records ticks. Nothing after setup asks the user to connect them, and no OAuth sign-in can start on any install, because each needs a `DUSK_OAUTH_<SERVICE>_CLIENT_ID` that nobody sets. Someone who clones Dusk and sets it up with their own T3 ends setup with nothing connected. The step also says "No MCP servers are paired in T3 yet" when Dusk simply could not ask T3, and promises "No disk scanning, ever", which the operator has replaced with a check the user starts on purpose.

## What Changes

- Step 4 lists every service in the connector catalog except Gmail, which is deferred, and the WhatsApp bridge, whose place is kept for the Mac WhatsApp work. Each row has its own Connect action that finishes the connection on the spot. The tick-now, consent-later intents are removed from setup and from Settings, Connectors, which now shows what is connected and how.
- **Check this machine.** A check the user starts on purpose shows what it will look at before it looks: the GitHub CLI's sign-in (`gh auth status`), the MCP servers T3 knows from the user's agent apps (`tools.agentMcpServers` over the paired T3), the MCP settings files of Claude Code, Codex, Cursor and Claude Desktop at their fixed paths, and Dusk's own `linear.env` and `plane.env`. It keeps names, the account name and the service each one points at. It never reads a token or keeps any secret value; MCP entries go through the same secret rules as the MCP file import.
- **Connect, in order.** First reuse what the machine has: the GitHub CLI's sign-in, or a key already in Dusk's own settings files. Second, an API key the user pastes, for services that offer one: GitHub, GitLab, Linear, Plane, Jira, Missive and Slack. The key is checked against the service once, then stored encrypted like an OAuth token. Third, the service's OAuth sign-in, offered only when this install has that service's client ID. A service with none of these says so plainly.
- Each service shows its real logo from Simple Icons (CC0) where Simple Icons has one, kept in its own file.
- When Dusk cannot ask T3, setup says so, instead of saying T3 has no MCP servers.
- Health checks and the inbox's sign-in alerts cover key and GitHub CLI connections the same way as OAuth ones.

## Capabilities

### New Capabilities

- `connector-setup`: connecting tools during setup: the machine check, the connect methods and the setup list.

### Modified Capabilities

- `connectors` and `onboarding`: they come from the active change `dusk-platform-phases-1-4`, so the replacements are written as added requirements. This change supersedes "Consent Before Any Access" (its ban on reading other apps' files gives way to the check the user starts), "Three Ways to Connect" (the order is now reuse, key, OAuth) and "Connectors Screen on the Connector Registry".

## Impact

- Server: new `server/src/connectors/machine-check.ts`, `server/src/connectors/api-keys.ts`, `server/src/adapters/gh-cli.ts` and `server/src/adapters/agent-mcp-files.ts`; changes to the connector catalog, routes, runtime, health monitor, token store and OAuth revoke; `server/src/t3-host/rpc-client.ts`, `adapter.ts` and `routes.ts` read `tools.agentMcpServers`; the onboarding store and commit drop connector intents.
- Shared contracts: `packages/shared/src/contracts/connectors.ts` gains the setup list, the check and the new auth modes; `packages/shared/src/contracts/onboarding.ts` drops `ConnectorIntents` and `OAUTH_CONNECTOR_IDS`.
- Web: `web/src/components/onboarding/ConnectorsStep.tsx` is rebuilt, a new `web/src/components/connectors/service-logos.tsx` holds the logos, and `ConnectorsView.tsx`, `OnboardingFlow.tsx`, `App.tsx` and `live-sources.ts` lose the intents.
- No database migration. Stored preferences that still carry connector intents load without them.
- Not in this change: reading items from connected accounts into the inbox and sending through them (tasks 8.8 and 8.9), which the next change covers; Gmail; the WhatsApp Mac integration; registering Dusk's own OAuth apps, which only the operator can do.
