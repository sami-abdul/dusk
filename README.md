# Dusk

Every agent decision, in one calm inbox.

Dusk is a working name. The repository, the service and the settings folder are still called `command-inbox`, and a rename never touches them.

Decision-first control plane and triage inbox sitting over unmodified T3 Code servers, host health probes, issue trackers, and local message logs.

## What v1 Includes

- **Anti-Burial `Needs You` Inbox:** Deduplicates unresolved `NEEDS YOU` closing blocks, failed runs, connector breaks, auth/grant requests, outbound draft approvals, and due tracker batches into persistent cards that stay open even when later worker turns or heartbeats land in the same T3 thread.
- **Direct T3 Dispatch & Account Switching:** Sends replies, voice-transcribed decisions, lane switches (`min` / `max`), and live provider/model swaps through the official local `t3 thread send` and `t3 thread configure` CLI commands.
- **Workstreams Board:** Shows every active workstream grouped by workspace isolation boundary with explicit **Blocked on Me**, **Waiting on Others**, and **Running** buckets, open PRs, and compaction risk flags.
- **Per-Item Decisions:** A card with several asks shows each one with the exact default the agent proposes. Take the default, approve, override or hold item by item, take every safe default at once, and send the answers in one message through `POST /api/cards/:id/decide`.
- **Always-Open Ask and Reply:** The ask is shown in full at the top of the card's conversation and the reply field is always on screen, with file and image uploads, paste, dictation, the model menu and the lane switch.
- **Rich Agent Output:** Markdown tables, fenced CSV as a searchable table, code blocks, image cards with a viewer, and sandboxed HTML previews render inside the conversation. Raw HTML in a message is never executed.
- **Human-Confirm Comms & Drafts:** Shows conversations as chat bubbles and pending outbound drafts with a deliberate `GlassSlideToConfirm` gate, and never sends external messages unattended. The Comms badge counts only people waiting on a reply: automated senders, closing acknowledgments, calls, threads already answered and archived rows never raise it, and the default `Waiting on you` tab lists exactly the rows the badge counts.
- **Out-of-Band Health & Subscriptions:** Monitors connectors, `t3-watch`, host units, and subscription quotas independently of T3 threads so settling any chat thread cannot silence alerts.
- **Local Voice Replies:** Hold `Space` (or click Mic) to transcribe replies locally via `faster-whisper` under `uv`, with zero cloud audio uploads.
- **Tier-1 Web Push & Preference Memory:** Local VAPID Web Push notifies only on unresolved human blockers or broken connectors (never routine turn completions), while priority overrides (`P`) and hide reasons (`X`) persist as editable rules.

## Stack

- **Shared (`packages/shared/`):** `@dusk/shared` holds the brand, the API types and their Zod schemas, queue ordering, badge counts and decision hashing. The server and the web app both use it.
- **Backend (`server/`):** Node 24 (`node:sqlite`), Fastify, TypeScript, Zod, `web-push`, Vitest.
- **Frontend (`web/`):** React 19, Vite, Tailwind CSS v4, Fluid Functionalism components installed from the `@fluid` registry (`web/src/components/ui/`), verbatim Liquid Glass WebGL2 controls (`web/src/components/liquid-glass/`), `react-markdown` with `remark-gfm`, self-hosted Geist fonts, and Impeccable Operate mode restraint. Soft Light is the default theme and Soft Velvet Charcoal is the dark toggle. See `DESIGN.md`.
- **Voice (`voice/`):** `uv`-managed Python `faster-whisper` helper (`base.en` int8 on CPU).

## Local Commands

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
pnpm test:ui
pnpm icons
pnpm start
```

The root scripts build `packages/shared` first. After editing it, run `pnpm build:shared` before running one package's own script.

`pnpm test:ui` needs a build and a local Chrome. It boots the built server against synthetic data in a temporary folder, drives the app in headless Chrome and never touches real threads or messages. `node scripts/capture-screens.mjs [--out <dir>] [--prefix <name>]` uses the same synthetic data to write 2x screenshots of the main screens, to `data/screens` by default.

## Settings

Settings live outside git: `workspaces.json`, `linear.env` and `plane.env`. Each file is looked up on its own, in this order:

1. `~/.config/command-inbox/`
2. `~/.config/dusk/`

The first folder that has the file wins, so adding the second folder never changes a host that already works. `COMMAND_INBOX_CONFIG` names a settings file directly and overrides both.

## Optional Host Tools

The app needs T3 Code and, for now, the `t3-history` command from the `wattson-t3` kit, which reads the threads. Point `t3HistoryBin` at it if it is not in the kit's folder. Without it the inbox shows a broken-connector alert; Phase 2 replaces it with T3's own interface.

Four more tools are optional. The app uses the ones a host has and stays quiet about the ones it lacks. `GET /api/health` lists what it found under `capabilities`.

| Capability | Adds | Found at | Setting |
|---|---|---|---|
| `quota` | Account usage, sign-in alerts and host checks | `~/.config/wattson-t3` | `wattsonDir` |
| `watch` | Status of the `t3-watch` monitor | `~/Projects/t3-watch/bin/t3-watch.js` | `t3WatchEntry` |
| `vault` | Conversations, connector state and media from a local vault | the folder you name | `vaultDir` |
| `voice` | Dictation | `voice/.venv`, created by `uv sync` in `voice/`, plus `ffmpeg` | none |

Nothing searches the disk for these. With no `vaultDir` in the settings, the app uses `~/vault` only if it contains `_index/source-sync-state.json`, the file the vault updater writes. It leaves any other folder of that name alone. Set `vaultDir` to `""` to turn the vault off.

## Renaming the Product

Edit `BRAND` in `packages/shared/src/brand.ts` and run `pnpm build`. The tab title, sidebar, install name, notifications and messages follow. If you change the logo or the light canvas colour, also run `pnpm icons` and commit the two PNG files. This README, `DESIGN.md`, `PRODUCT.md` and `CLAUDE.md` name the product by hand.

### Ventures

Settings lists every venture with a switch that shows or hides it. Each workspace is its own venture unless it names one, and workspaces with the same `venture` are shown and hidden together:

```json
{
  "workspaces": [
    { "id": "alpha", "label": "Venture Alpha", "threadTitlePatterns": ["^alpha"], "commsFilePatterns": ["alpha"], "trackerSources": [] },
    { "id": "services", "label": "Studio: Services", "venture": "Studio", "threadTitlePatterns": ["services"], "commsFilePatterns": ["services"], "trackerSources": ["linear"] },
    { "id": "launch", "label": "Studio: Launch", "venture": "Studio", "threadTitlePatterns": ["launch"], "commsFilePatterns": ["launch"], "trackerSources": [] }
  ]
}
```

Hiding a venture takes its cards, conversations, workstreams, tracker items, activity and counts out of the app, and its cards send no push alerts. Nothing else changes: sync, automation and storage treat it like any other, so it is up to date the moment you show it again. Alerts about the host, such as a broken connector, show whatever is hidden. `GET /api/snapshot?includeHidden=1` returns hidden rows too.

## Keyboard Shortcuts

Press `?` in the app for the same list.

Anywhere:

- `⌘K` / `Ctrl+K`: Search and commands
- `1` `2` `3` `4`: Needs you, Workstreams, Comms, Health
- `?`: Show or hide the shortcut list
- `Esc`: Close a dialog, or leave Select mode

Queue:

- `J` / `↓` and `K` / `↑`: Next and previous card
- `E`: Mark the card done (with Undo)
- `P`: Set its priority (learns a preference rule)
- `X`: Hide it and optionally save a rule

Decisions:

- `1` to `9`: Pick a decision, on a card with two or more. On such a card the digits no longer switch views.
- `D`: Use the default, or approve
- `O`: Override with your own answer
- `H`: Hold
- `Shift+D`: Use every safe default
- `⌘↵` / `Ctrl+↵`: Send the answers

Reply:

- `R` or `/`: Put the caret in the reply
- `Enter`: Send. `Shift+Enter`: New line
- `↑`: Bring back your last reply
- `Esc`: Leave the reply field
- Hold `Space`: Dictate while held (`faster-whisper`, local)

Image viewer:

- `←` / `→`: Previous and next image
- `+` / `-`: Zoom in and out
- `0` / `1`: Fit the window, actual size
