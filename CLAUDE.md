# Dusk

Dusk is the working product name. The repository is called `dusk`. The service unit, settings folder and database keep the name `command-inbox`.

Control plane and decision inbox sitting over stock T3 Code servers, host health probes, issue trackers, and local message logs.

## Architecture

- `packages/shared/`: `@dusk/shared`, the brand, API types, Zod schemas and pure rules that `server/` and `web/` share. It holds no Node or browser code. See its README.
- `server/`: Fastify + TypeScript API, SQLite state store (`node:sqlite`), read-only collectors, paired-machine RPC client (`server/src/t3-host/`) with the T3 CLI dispatcher (`t3 thread send`, `t3 thread configure`) as its fallback, Tier-1 Web Push (VAPID), SSE live stream, and local voice-transcription bridge.
- `web/`: React 19 + Vite + Tailwind CSS v4 web app using Fluid Functionalism (`@fluid` springs, fluid hover, ghost-span weights), and selective Liquid Glass WebGL2 controls (`components/liquid-glass/` verbatim, never hand-edited). `DESIGN.md` says how it should look.
- `voice/`: `uv`-managed Python helper running local `faster-whisper` for hold-to-talk voice replies.
- `openspec/specs/`: what Dusk promises, one page for each part of it.

## Operating Rules

1. Never edit files inside `web/src/components/liquid-glass/`. Customize only via documented props, `className`, and `--glass-tint`.
2. Never commit real client names, personal names, secrets, or local runtime paths with private data into this repository. Runtime mappings live in `~/.config/command-inbox/workspaces.json` outside git.
3. Never auto-send outbound messages to external people. Outbound message actions require explicit human confirmation (`GlassSlideToConfirm` or explicit copy/approve flow). For words that the person typed themself, Enter or the button beside the box is that confirmation, and the server keeps them for five seconds so that Undo can take them back.
4. Never write to T3 Code's database. Mutate T3 state only through T3's own interfaces: a paired machine's authenticated RPC session, where a reply is an `orchestration.dispatchCommand` `message.dispatch` that needs the `orchestration:operate` scope, or the official `t3 thread send` and `t3 thread configure` CLI subcommands on this device. A reply to a local card goes over RPC when this device is paired with itself, and through the CLI otherwise. An answer to a question that T3 itself waits on is a `runtime-request.respond` command over the same session, or a call of T3's own MCP tool `t3_pending_request` on this device. An answer to an approval is that command over the same session, in no other way, and goes out only when a person presses for it on a card that showed them all the agent wants. What a person gives for a sign-in that T3 asks for is a call of `secrets.answerRequest` over the same session, in no other way, and no value of it is ever stored, logged or repeated. A message never takes the place of any of these.
5. A change is done when `pnpm typecheck`, `pnpm test`, `pnpm build` and `pnpm test:ui` pass.
6. Read the product name, links and logo from `packages/shared/src/brand.ts`. Never write the name into code.
7. Reach a tool that only some hosts have through an adapter in `server/src/adapters/`. When it is absent, return nothing: no alert, no error, no search of the disk.
