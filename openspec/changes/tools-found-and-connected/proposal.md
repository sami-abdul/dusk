## Why

The tools step tells two stories at once. The check says "T3 did not let Dusk read this list" on every real computer, because T3 gives that list only to a session with a permission Dusk never asks for. It finds GitHub, and the GitHub row still says "Connect" with no word about what was found. It finds Linear in an agent's settings, and the screen does not say that an agent can use Linear while Dusk cannot. "Outlook / Zoho Mail" is one row for two products that nobody can connect, and four tools show letters in place of a logo.

## What Changes

- **BREAKING** The check no longer asks T3. Its source, its text, its calls to T3 and its field in the API answer go. Settings had a list of its own of T3's servers, from an address that only environment variables set and that no T3 answers. That reader goes too, with its switch, its field in `GET /api/connectors` and the variables `T3_MCP_BRIDGE_URL`, `T3_MCP_BRIDGE_TOKEN` and `DUSK_T3_MCP_LIST_URL`.
- The scan asks first. One button starts it, next to one line on what Dusk looks at and that nothing leaves the computer. That yes is kept, so later scans run by themselves, in setup and in Settings. The step shows what the scan found by tool name, and offers "Scan again".
- The scan reads the GitHub CLI's own settings and does not ask GitHub. GitHub is asked when the person presses the sign-in that was found.
- Every tool is in one state with its own words and one button: connected, sign in again, found on this computer, or not connected. Setup and Settings take the state from one shared rule. Connected tools come first, then found, then the rest, and no row moves under the person's pointer.
- A sign-in Dusk can use as it is connects in one press from the row. For a tool only the agents use, the row says what Dusk still needs.
- A key in Dusk's own settings file counts as connected, since Dusk reads with it from the first sync.
- Connecting a tool starts a read at once. The row then shows what came in, such as "4 pull requests wait on you", or that nothing waits.
- Disconnect is in the row, quiet, and asks once.
- Outlook and Zoho Mail are no longer one tool. A tool nobody can connect on this install is not listed. Connections, rules and cards stored under the old id keep working.
- Every tool and plan has its real logo everywhere it is drawn, with the source and terms of each in one file. A test fails when a listed tool falls back to letters.
- Settings, Connectors shows the same scan, rows, states and logos. A connected tool also says which workspace shows its items. What nothing reads is gone from the page: T3's servers, Add Remote and Import. Messages that are already here move with that workspace.
- **BREAKING** A tool no longer connects with a made-up account when this install has no client ID for it. The sign-in is refused, and such an account from an older version is removed when Dusk starts.
- A suggestion in the inbox opens that page at the tool it names, and names only tools that can be connected on this computer.

## Capabilities

### New Capabilities

### Modified Capabilities
- `connector-setup`: the scan, one state for each tool, what came in after connecting, which tools are listed, and real logos.
- `onboarding`: what the tools step offers, without the T3 wording.

## Impact

- Server: `connectors/machine-check.ts`, `connectors/routes.ts`, `connectors/index.ts`, `connectors/catalog.ts`, `connectors/api-keys.ts`, `connectors/t3-mcp-reuse.ts`, which goes, a new `linked-accounts/intake.ts`, wiring in `index.ts`, the end of a full pass in `sync.ts`, and the unused T3 call in `t3-host/`.
- Shared: `contracts/connectors.ts`.
- Web: `onboarding/ConnectorsStep.tsx`, new shared rows and hook in `components/connectors/`, `ConnectPanel.tsx`, `ConnectorsView.tsx`, `service-logos.tsx`, `ProviderLogo.tsx`, `whatsapp/WhatsAppSetupRow.tsx`.
