# Dusk

Dusk is the working product name. The repository is called `dusk`. The service unit, settings folder and database keep the name `command-inbox`.

Control plane and decision inbox sitting over stock T3 Code servers, host health probes, issue trackers, and local message logs.

## Architecture

- `packages/shared/`: `@dusk/shared`, the brand, API types, Zod schemas and pure rules that `server/` and `web/` share. It holds no Node or browser code. See its README.
- `server/`: Fastify + TypeScript API, SQLite state store (`node:sqlite`), read-only collectors, paired-machine RPC client (`server/src/t3-host/`) with the T3 CLI dispatcher (`t3 thread send`, `t3 thread configure`) as its fallback, Tier-1 Web Push (VAPID), SSE live stream, and local voice-transcription bridge.
- `web/`: React 19 + Vite + Tailwind CSS v4 web app using Fluid Functionalism (`@fluid` springs, fluid hover, ghost-span weights), selective Liquid Glass WebGL2 controls (`components/liquid-glass/` verbatim, never hand-edited), and Impeccable Operate mode restraint.
- `voice/`: `uv`-managed Python helper running local `faster-whisper` for hold-to-talk voice replies.
- `openspec/`: Change proposals, architecture design, and requirements specs.

## Operating Rules

1. Never edit files inside `web/src/components/liquid-glass/`. Customize only via documented props, `className`, and `--glass-tint`.
2. Never commit real client names, personal names, secrets, or local runtime paths with private data into this repository. Runtime mappings live in `~/.config/command-inbox/workspaces.json` outside git.
3. Never auto-send outbound messages to external people. Outbound message actions require explicit human confirmation (`GlassSlideToConfirm` or explicit copy/approve flow).
4. Keep T3 Code read-only at the database layer (`t3-history sql`). Mutate T3 state only through T3's own interfaces: a paired machine's authenticated RPC session, where a reply is an `orchestration.dispatchCommand` `message.dispatch` that needs the `orchestration:operate` scope, or the official `t3 thread send` and `t3 thread configure` CLI subcommands on this device. A reply to a local card goes over RPC when this device is paired with itself, and through the CLI otherwise.
5. Push before you open a pull request and wait for a green `dusk/tests` on your commit. GitHub runs `pnpm typecheck`, `pnpm test`, `pnpm build` and `pnpm test:ui` there. Run them here only when GitHub is down.
6. Read the product name, links and logo from `packages/shared/src/brand.ts`. Never write the name into code.
7. Reach a tool that only some hosts have through an adapter in `server/src/adapters/`. When it is absent, return nothing: no alert, no error, no search of the disk.

## Merge Policy

Agents may merge their own pull requests into `main` in this repository once `pnpm typecheck`, `pnpm test`, `pnpm build` and `pnpm test:ui` pass on exactly the commit that lands, as `dusk/tests` on GitHub says, and the PR review loop completes with zero unfixed critical or high findings. A pull request that changes a file listed in `.github/workflows/commands.yml` also needs a green `dusk/commands` from after the last change to those files, main's included. GitHub starts it when a push changes one of them, and on request: `gh workflow run commands.yml --ref <branch>`. A green answer that begins with `Not run` is no pass: that commit only brings `main` into a branch that had passed, and the two have to be tested together before they land. After merging, fast-forward local `main`, rebuild if needed, and restart `command-inbox.service`.
