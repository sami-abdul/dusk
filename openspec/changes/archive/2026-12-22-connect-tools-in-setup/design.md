## Context

The connectors platform from `dusk-platform-phases-1-4` has a catalog of ten services, an encrypted token store, OAuth with PKCE, health probes and sign-in alerts. Its only sign-in path is OAuth, and OAuth needs a client ID per service that no install has. Setup's step 4 records intents for four of the services and leaves them for Settings, where nothing prompts. The operator decided on 21 December: list everything, connect on the spot, and sign in by reusing what the machine has, then pasted keys, then Dusk's own registered apps only where nothing else works.

T3 keeps no MCP servers of its own on the operator's machines. It lists the MCP servers of the user's agent apps through the RPC method `tools.agentMcpServers`, whose answer is `{ servers: [{ name, transport?, sources: [{ agent, driver, file, project?, disabled? }], ... }] }`, read from T3's shipped client bundle. The method is in T3's `server` group, the same as `server.getConfig`, which Dusk's paired session already calls.

## Goals / Non-Goals

**Goals:** a newcomer connects GitHub, Linear and the rest during setup with no app registration; nothing secret is read from another app; Settings shows the same connections.

**Non-Goals:** reading items into the inbox and sending (next change, tasks 8.8 and 8.9); Gmail; WhatsApp on the Mac; registering OAuth apps; using an agent's MCP server as Dusk's own connection.

## Decisions

### The check is a request the user makes

`GET /api/connectors/setup` returns the service list and the check's plan: each source it would read, in words, and whether it can on this host (the `gh` command found, T3 paired and online, which files exist is not looked at until the check runs). `POST /api/connectors/machine-check` with `{ "consent": true }` runs it and returns findings. Without the consent flag the request is refused. The result is kept in memory until the server restarts so step 4 and Settings can show it again; it is never written to disk.

### What the check reads, and what it keeps

- GitHub CLI: `gh auth status --hostname github.com` through a new adapter, `server/src/adapters/gh-cli.ts`. Only the account login is kept. `--show-token` is never passed. With no `gh` on `PATH` the adapter returns nothing (CLAUDE.md rule 7).
- T3: `tools.agentMcpServers` on this device's paired session. Only names, the transport type, the endpoint's host and the agent names in `sources` are kept. When this device is not paired or not online, the check says Dusk could not ask T3, and why.
- Agent app files at fixed paths, through `server/src/adapters/agent-mcp-files.ts`: Claude Code `~/.claude.json` (top-level and per-project `mcpServers`), Codex `$CODEX_HOME/config.toml` or `~/.codex/config.toml` (`[mcp_servers.<name>]` tables), Cursor `~/.cursor/mcp.json`, Claude Desktop `~/Library/Application Support/Claude/claude_desktop_config.json` on macOS and `~/.config/Claude/claude_desktop_config.json` on Linux. Files over 16 MiB are skipped. No other path is opened and no folder is listed.
- Dusk's own `linear.env` and `plane.env`: whether a key is set, never the key.

Each MCP entry is matched to a catalog service by its name, its URL's host, or a package name in its arguments; values that look like secrets (the MCP import's own test) are skipped before matching and nothing from `env` or `headers` is read. The match is used and dropped: findings hold the server name, the service ID, the agent that uses it and nothing else.

Rejected: reading the key out of an agent's MCP entry to connect the service for the user, because the operator ruled out reading or keeping secret values; and running the check on page load, because the operator wants it behind a permission the user gives.

### Three ways to connect, tried in order

`POST /api/connectors/:id/connect` takes one method:

1. `gh_cli` (GitHub): allowed when `gh auth status` shows a login. No token is stored; the connector row records `authMode: 'gh_cli'` and the login. Health checks run `gh auth status` again.
2. `settings_file` (Linear, Plane): allowed when Dusk's own settings file has the key. No token is copied; the row records `authMode: 'settings_file'`. This keeps the operator's existing path visible in Settings.
3. `api_key`: the user's key, plus the fields the service needs (Plane's workspace and address, Jira's site and email, GitLab's address). Dusk sends one read request to the service with it; only a success stores it, in the encrypted token store with `authMode: 'api_key'` and the non-secret fields beside it. The key is never returned, logged or put in an error.

OAuth stays as it was, and step 4 offers it only when `oauthConfigured` is true. Outlook and Zoho Mail have no key path, so without a client ID their row says sign-in is not available yet.

Per-service key settings live in `server/src/connectors/api-keys.ts`: the header, the check request and where the user makes a key. Addresses the user types must be `https`, or `http` on loopback.

Rejected: Dusk's own registered OAuth apps now, because only the operator can register them; they are listed in the report instead.

### Setup list

The catalog order is kept, Gmail and the WhatsApp bridge are left out of setup, and an ordered list in `api-keys.ts` reserves WhatsApp's place after Slack so the Mac WhatsApp work can add its row there. Services the check found move to the top. Each row shows what it brings, its status, and a Connect button that opens the row's methods inline.

### Intents are removed

`ConnectorIntents`, `OAUTH_CONNECTOR_IDS` and the setup marks in Settings go. The onboarding store ignores a stored `connectorIntents` value, so preferences saved by an earlier build still load. Setup commit no longer turns on T3 MCP servers; Settings keeps its one-tap reuse for a bridge that answers.

## Risks / Trade-offs

- `tools.agentMcpServers` is T3's own interface, read from its bundle and not documented. A refusal or a changed answer gives a "could not read" line and the rest of the check still runs.
- `~/.claude.json` can be large; the 16 MiB cap and a parse of only two keys keep the cost down.
- An API key has the access the user gave it, which may be more than the catalog's scope list. Each key form says what to pick, and the user chooses.

## Corrected at archive, 2026-12-22

Later pull requests changed the code after this change merged. Its spec delta was corrected to match main at 816461b before archiving:

- `onboarding`: the tools screen gained a WhatsApp row that opens the Settings panel, from whatsapp-on-mac.
