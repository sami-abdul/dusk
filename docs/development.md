# Work on the code

## The parts

- `packages/shared/`: `@dusk/shared`, the brand, the API types with their Zod schemas, and the rules that the server and the web app share.
- `server/`: Node 24 with `node:sqlite`, Fastify, TypeScript, Zod, `web-push`, Vitest.
- `web/`: React 19, Vite, Tailwind CSS v4, components of Fluid Functionalism in `web/src/components/ui/`, Liquid Glass controls in `web/src/components/liquid-glass/`, and the Geist fonts. [DESIGN.md](../DESIGN.md) has the rules for the screens.
- `voice/`: a Python helper for dictation with `faster-whisper`, run by `uv`.
- `openspec/`: what each change is for and what it promises.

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

## Tests on GitHub

Each push runs `pnpm typecheck`, `pnpm build`, `pnpm start`, every test and `pnpm test:ui` on GitHub's machines. The answer comes in about three minutes as the commit status `dusk/tests`. The page of the run lists the failing tests by name, and its files hold a picture of the screen where `pnpm test:ui` failed. A test file that fails runs once more, alone, before it counts, and so does `pnpm test:ui`. A pull request from a fork starts nothing.

A push that would only repeat tests runs nothing. `main` takes its answer from the commit that has passed with the same files, and names it. While the repository variable `MERGE_LINE` is `true`, a push that only merges `main` into a branch that has passed answers `Not run`. Set it only when something tests every branch together with `main` before it lands: `gh variable set MERGE_LINE --body true`. `gh run rerun <run>` runs everything all the same.

A run with a failing test still ends as successful, because GitHub mails the owner about every failed run, and work in progress fails often. `gh variable set FAILED_TESTS_FAIL_THE_RUN --body true` changes that.

A push that changes the commands for install and update also tries them all on a clean machine, next to a real login service. The answer is the status `dusk/commands`, in about five minutes. When the last push did not change them, `gh workflow run commands.yml --ref <branch>` asks for it.

Once a day the newest commit of `main` is installed, built, tested and started with Node 24.0.0 and the newest Node, with pnpm 10, 11 and 12, and from an archive in a folder with a space in its name. The answer is the status `dusk/versions`. `gh workflow run versions.yml` does it now, in under ten minutes.

`pnpm check:mac` tries your pushed branch on clean Macs at GitHub and answers as the status `dusk/mac`. It types the commands of the README, keeps Dusk running and runs every test there. [Its page](../scripts/mac-check/README.md) names the parts.

## Another name for the product

Edit `BRAND` in `packages/shared/src/brand.ts` and run `pnpm build`. The title, the sidebar, the name on a Home Screen, the alerts and all messages follow. After a change of the logo or of the light background colour, also run `pnpm icons` and commit the two PNG files. The README, the pages in `docs/`, `DESIGN.md`, `PRODUCT.md` and `CLAUDE.md` name the product by hand.

The repository is called `dusk`. The login service, the settings folder and the database keep the name `command-inbox`, and a new name never touches them.
