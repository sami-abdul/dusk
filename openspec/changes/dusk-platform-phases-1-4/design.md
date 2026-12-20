## Context

The repository is a pnpm workspace with two packages. `server` is compiled by `tsc` and runs as plain Node ESM from `server/dist`. `web` is a Vite app that the server serves from `web/dist`. The live service runs on one host and must keep its settings, database and stored hashes.

Constraints that shape the design:

- The web app already imports two pure modules from `server/src` by relative path, so the split between the packages is not clean today.
- `server/src/types.ts` and `web/src/lib/types.ts` describe the same API and have drifted apart.
- The health collector reads host files directly. It treats a missing file as "no news", so an alert raised earlier is never cleared by a file that disappears. That behaviour has to survive.
- `/api/health` is open even when the host requires a token.
- Three later phases will be built in parallel on top of this one.

## Goals / Non-Goals

**Goals:**

- Change the product name by editing one file.
- Give the server and the web app one definition of each shared type and rule.
- Run cleanly on a host that has only T3.
- Let Phases 2, 3 and 4 merge without touching the same files.

**Non-Goals:**

- Renaming internal identifiers, the repository, the service unit or the database.
- Replacing the T3 reader. Phase 2 owns it.
- New visual design. The current palette already matches the approved concept.

## Decisions

### 1. `@dusk/shared` is a compiled package

`packages/shared` compiles to `dist` with type declarations, and both packages resolve it through its `exports`. A `prepare` script builds it on `pnpm install`, and the root `typecheck`, `test` and `build` scripts build it first.

*Considered:* exporting TypeScript sources. The server runs compiled JavaScript under plain Node, and its `rootDir` rejects sources from outside, so this would need a bundler or a loader in production. *Considered:* path aliases. The compiler, Vite, Vitest and Node would each need the same alias, and Node would still fail at run time.

### 2. Schemas have their own entry point

`@dusk/shared` exports types, constants and pure functions. `@dusk/shared/schemas` holds the Zod schemas. The browser bundle stays free of Zod unless a module imports that path. The compiler checks each schema against its type, so the two cannot drift.

*Considered:* one entry point with `sideEffects: false`. It depends on the bundler dropping Zod every time, and one careless import would add it to every page load.

### 3. Each later phase gets its own contract file

`packages/shared/src/contracts/` has one file pair per phase: `environments`, `onboarding` and `connectors`. `types.ts` and `schemas.ts` re-export them. A phase edits only its own pair, so parallel branches do not meet in one file.

### 4. The build fills in the brand

`packages/shared/src/brand.ts` holds the name, tagline, links, colours and logo geometry. A small Vite plugin fills the placeholders in `index.html` and the service worker, and writes `manifest.json` and `icon.svg` from the same module, in development and in the build. The 192 px and 512 px PNG icons are the exception: they contain no text, and `scripts/render-brand-icons.mjs` draws them again when the logo changes.

*Considered:* committing generated files and testing that they are current. A rename would then need a second command, which is the step people forget.

### 5. One logo function draws every version

SVG has no conic gradient, so the logo is drawn as thin wedges under a mask that cuts the disc and its opening. The wedges are not smoothed against each other, so every pixel takes one colour, as in a real conic gradient. Measured against the approved CSS mark at six sizes from 16 px to 96 px, the ring differs by at most 7 of 255 in any colour channel. The React component, the tab icon and the PNG script share that function. The opening is a real hole, so the mark works on any background.

*Considered:* a CSS conic gradient. It cannot be used in a tab icon or a manifest icon, and two drawings of one logo would drift. *Considered:* smoothed wedges. Where they are narrower than a pixel the background shines through as a moire pattern, and wedges that share one edge leave a dark seam.

Each PNG icon records a hash of the drawing it came from, and a test fails when the logo has changed and the icons have not.

### 6. Adapters say "absent" and "broken" in different ways

An adapter method returns `null` when its tool is absent and throws when the tool is present but unreadable. The collector keeps its present handling: absent means no check and no alert, broken means a degraded check, and neither one clears an earlier alert. `isAvailable()` looks only at the adapter's own paths and never throws.

The collector and the sync engine take the adapters as an optional last argument, so existing callers and tests keep working.

Dictation counts as present only when the worker and `ffmpeg` are both installed. The upload endpoint answers 503 and names the capability when it is absent, so a client can tell "not set up" from "failed".

*Considered:* separate no-op classes for absent tools. Choosing a class at start-up would miss a tool installed later, and every method would exist twice.

### 7. The default vault folder has to identify itself

A vault folder named in the settings is read as before. The default `~/vault` is used only when it contains `_index/source-sync-state.json`, the file the vault updater writes. Otherwise the server has no vault: it reads nothing there and does not serve media from it.

*Considered:* dropping the default. A host that relies on it would lose its messages without a word.

### 8. Capabilities are booleans, checked on request

`/api/health` reports four booleans. It is open without a token, so it carries no paths, versions or account names. The check is a few file lookups, so it runs on each request, and a tool installed later shows up without a restart.

### 9. Settings lookup is per file, oldest folder first

Each settings file is looked up in `~/.config/command-inbox`, then in `~/.config/dusk`. The first folder wins, so an existing host never changes behaviour because a second folder appears. `COMMAND_INBOX_CONFIG` still overrides both. The folder list sits in the brand module, so a later rename adds a folder instead of dropping one.

### 10. Direction for Phases 2 to 4

- **Environments:** T3's own environment ID is the identity, and routes hang off it. Moving to a better route needs several good checks in a row, and moving away from a failed one is immediate.
- **Onboarding:** progress is stored on the server, so a phone and a desktop see the same state. The sample inbox is fixed data in the browser with no call to the action endpoints.
- **Connectors:** a fixed list states what each connector may do. The server checks that list before every outgoing request, so a connector cannot gain access through a settings change.
- **Credentials:** kept in server-side storage. The shared contracts have no field for them, and the schemas drop unknown fields.

## Risks / Trade-offs

- **A stale `packages/shared/dist` hides a change.** The root scripts rebuild it first. Anyone running a single package's script after editing the shared package has to run `pnpm build:shared`.
- **The service now depends on a workspace link.** A host that runs only `pnpm build` after pulling would fail to start. The migration steps say to run `pnpm install` first.
- **Pure JavaScript hashing is slower than Node's.** Measured on the host: a decision takes 9.9 µs instead of 2.3 µs, and a draft of 5,340 characters takes 67 µs instead of 14 µs. By estimate, not by measurement, that adds about 30 ms to a full sync. The server uses the shared functions, and tests compare them with Node's.
- **A snapshot still carries each workspace's routing patterns,** as it did before. Nothing in the browser reads them, and the schema drops them. Taking them out of the response is left to a later change.
- **The contracts for Phases 2 to 4 are written before the code that uses them.** Nothing outside their own phase depends on them yet, so each phase can still change its own file.
- **Without the kit's `t3-history` command, the T3 reader still raises a broken-connector alert.** T3 access is the core of the product, so a missing reader is a real fault today. Phase 2 replaces the reader.

## Migration Plan

1. Merge, then run `pnpm install` and `pnpm build` in the host's checkout.
2. Restart `command-inbox.service`. The settings folder, database, cookies and browser storage keep their names, so no data moves.
3. Check `GET /api/health`: the earlier fields are unchanged and `capabilities` lists what this host has.
4. To roll back, check out the previous commit and repeat step 1. Nothing is written in a new format.
