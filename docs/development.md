# Work on the code

## The parts

- `packages/shared/`: `@dusk/shared`, the brand, the API types with their Zod schemas, and the rules that the server and the web app share.
- `server/`: Node 24 with `node:sqlite`, Fastify, TypeScript, Zod, `web-push`, Vitest.
- `web/`: React 19, Vite, Tailwind CSS v4, components of Fluid Functionalism in `web/src/components/ui/`, Liquid Glass controls in `web/src/components/liquid-glass/`, and the Geist fonts. [DESIGN.md](../DESIGN.md) has the rules for the screens.
- `voice/`: a Python helper for dictation with `faster-whisper`, run by `uv`.
- `openspec/specs/`: what Dusk promises, one page for each part of it.

The [repository](https://github.com/sami-abdul/dusk) also holds the plan of each change and what runs the tests of each push. An archive of it leaves both out.

## Commands

[Build and run by hand](running.md#build-and-run-by-hand) first. Then these are there:

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm test:ui
pnpm icons
```

They build `packages/shared` first. After a change there, run `pnpm build:shared` before a script of one package alone.

`pnpm test:ui` needs a build and Chrome. It starts the built server with made-up data in a temporary folder, goes through the app in a hidden Chrome, and touches no real thread or message. `node scripts/capture-screens.mjs [--out <folder>] [--prefix <name>]` takes pictures of the main screens with the same data, in `data/screens` unless you name a folder. `node scripts/readme-picture.mjs` takes the one in the README.

`node scripts/t3-rig/rig.mjs up` starts two real T3 servers that are linked to each other, with made-up threads, and Dusk next to one of them. It needs Docker 28 or newer and your own copy of T3's program for Linux. [Its page](../scripts/t3-rig/README.md) says more.

## Another name for the product

Edit `BRAND` in `packages/shared/src/brand.ts` and run `pnpm build`. The title, the sidebar, the name on a Home Screen, the alerts and all messages follow. After a change of the logo or of the light background colour, also run `pnpm icons` and commit the two PNG files. The README, the pages in `docs/`, `DESIGN.md`, `PRODUCT.md` and `CLAUDE.md` name the product by hand. So does the copyright line in `LICENSE`, and the licence asks everybody else who passes a copy on to keep that line as it is.

The repository is called `dusk`. The login service, the settings folder and the database keep the name `command-inbox`, and a new name never touches them.
