# Dusk

Every agent decision, in one calm inbox.

Dusk is a working name. The repository is called `dusk`. The service and the settings folder are still called `command-inbox`, and a rename never touches them.

Decision-first control plane and triage inbox sitting over unmodified T3 Code servers, host health probes, issue trackers, and local message logs.

## What v1 Includes

- **Anti-Burial `Needs You` Inbox:** Deduplicates unresolved `NEEDS YOU` closing blocks, failed runs, connector breaks, auth/grant requests, outbound draft approvals, and due tracker batches into persistent cards that stay open even when later worker turns or heartbeats land in the same T3 thread.
- **Direct T3 Dispatch & Account Switching:** Sends replies to a paired machine's threads over its authenticated T3 RPC session, and sends local replies, voice-transcribed decisions, lane switches (`min` / `max`), and live provider/model swaps through the official local `t3 thread send` and `t3 thread configure` CLI commands.
- **Workstreams:** Lists your Plane and Linear projects with their issues, live states and assignees, and the GitHub pull requests that match them. A label says what each review waits on, such as `Review by you` or `Code review blocked on Casey`. With GitHub connected, the pull requests that wait on you are listed too, also without Plane or Linear. The tab shows no T3 threads: the ones that wait on you are in Needs You.
- **Contexts:** Choose which areas of work the app shows. A hidden one keeps syncing and running in the background.
- **Per-Item Decisions:** A card with several asks shows each one with the exact default the agent proposes. Take the default, approve, override or hold item by item, take every safe default at once, and send the answers in one message through `POST /api/cards/:id/decide`.
- **Always-Open Ask and Reply:** The ask is shown in full at the top of the card's conversation and the reply field is always on screen, with file and image uploads, paste, dictation, the model menu and the lane switch.
- **Rich Agent Output:** Markdown tables, fenced CSV as a searchable table, code blocks, image cards with a viewer, and sandboxed HTML previews render inside the conversation. Raw HTML in a message is never executed.
- **Comms, One Row per Person:** Lists everyone who writes to you, over all channels, and says whose turn it is and since when. The conversation stands beside the list, and a panel tells what waits on you, what you wait for, which calls took place and which work belongs to that person. Nothing goes out unattended: a reply or a draft leaves only after you slide to confirm. The badge counts the people who wait on an answer from you. Automated senders, closing thanks, calls, and answered or archived conversations never raise it, and the `Waiting on you` tab lists exactly the people the badge counts.
  Slack can miss a mention in a reply if the original post is outside the 45 most recent posts Dusk has seen in that public channel.
- **Out-of-Band Health & Subscriptions:** Monitors connectors, `t3-watch`, host units, and subscription quotas independently of T3 threads so settling any chat thread cannot silence alerts.
- **Local Voice Replies:** Hold `Space` (or click Mic) to transcribe replies locally via `faster-whisper` under `uv`, with zero cloud audio uploads.
- **Tier-1 Web Push & Preference Memory:** Local VAPID Web Push notifies only on unresolved human blockers or broken connectors (never routine turn completions), while priority overrides (`P`) and hide reasons (`X`) persist as editable rules.

## Quick start

### On a Mac

To see your threads and send replies, install T3 Code on this Mac and leave it open. You can try the sample inbox without T3.

Save `dusk.tar.gz` in Downloads. Open Terminal and check your tools.

```bash
node --version
pnpm --version
```

Use [Node.js](https://nodejs.org/en/download) 24 or newer for the built-in SQLite database. If you install Node.js now, reopen Terminal. If you already have pnpm 10, 11 or 12, skip the next block.

To install pnpm for your account without administrator access, run these commands. Repeat the `export` line in each new terminal where you need pnpm.

```bash
npm install -g --prefix "$HOME/.local" pnpm@10
export PATH="$HOME/.local/bin:$PATH"
pnpm --version
```

The archive puts files directly in the folder you choose. Start with a new folder. If you already unpacked the code, open the folder containing `pnpm-workspace.yaml` in Terminal and skip this block.

```bash
mkdir "$HOME/dusk" && tar -xzf "$HOME/Downloads/dusk.tar.gz" -C "$HOME/dusk" && cd "$HOME/dusk"
```

### On Linux

Use the same commands in your terminal. Adjust the Downloads path if you saved the archive elsewhere.

### Install with one command

From the folder containing `pnpm-workspace.yaml`, run this. It says what it will do and asks before it changes anything. Then it fetches the packages, builds Dusk, starts it, and starts it again whenever you log in. It needs internet access, and pnpm only if you want to use your own.

```bash
sh scripts/install.sh
```

Open the address it prints and go on with [the first screen](#the-first-screen). If another program uses the port, the command names a free one to run it with.

### Build and run on either system

This does the same by hand, for example to work on the code. Run each command after the previous one succeeds. You do not need Git or the Wattson kit.

```bash
pnpm install
pnpm build
pnpm start
```

Leave the terminal open. When Dusk prints its address, open <http://127.0.0.1:8470>. To close Terminal and keep using Dusk, follow [Keep Dusk running](#keep-dusk-running).

### The first screen

The first screen says **Try a sample inbox**. Choose **Set up mine**. **Connect your T3** lists this device and every machine your T3 links to. Press **Connect**, and wait until each one says it is connected. A machine that cannot be connected says why, with a button that puts it right. If Dusk cannot find T3 on this device, open T3 and choose **Try again**. For a custom installation, check [Where Dusk looks for T3](#where-dusk-looks-for-t3).

If you went on without connecting, your inbox stays empty. Open T3, then connect your machines in **Settings > Connections**, or choose **Settings > Run setup again**. Both do the same, at any time and in any order.

A machine that your T3 does not link to takes a pairing link. Make one in T3 on that machine, under **Settings > Sharing & access**. In Dusk, choose **Settings > Connections > Add a machine** and paste it.

Dusk reaches a machine over Tailscale, your local network or T3 Connect, whichever your T3 has an address for. It uses the best one that answers and moves to another when that one stops.

A new install starts with two workspaces, Work and Personal. Anything no workspace's patterns name goes to Work. An inbox set up before this keeps the workspaces it had: Primary Client, Agency & Products and Personal, with the same names and sorting rules. You can hide workspaces in Settings or [choose your own names](#contexts).

### Keep Dusk running

`sh scripts/install.sh` does this for you. `pnpm start` stops when the terminal or agent that started it closes. If you use Dusk from another machine, [save the service access token](#access-from-another-machine) first. After `pnpm build`, stop any `pnpm start` you ran and install the login service.

```bash
scripts/keep-running.sh install
```

On macOS this writes a launchd agent to `~/Library/LaunchAgents/command-inbox.plist`, with logs in `~/Library/Logs/command-inbox.log`. On Linux it writes a systemd user unit to `~/.config/systemd/user/command-inbox.service`; read its logs with `journalctl --user -u command-inbox -f`, and run `loginctl enable-linger` once if Dusk should keep running after you log out. Neither needs `sudo`. The service restarts Dusk if it stops, and runs the `node` and `PATH` of the shell you installed it from, so run install again after changing Node.js. To move the folder, use [the command for it](#move-start-over-or-remove-dusk).

```bash
scripts/keep-running.sh status
scripts/keep-running.sh uninstall
```

`--name <name>` picks another service name. The script never replaces a service file it did not write.

### Where Dusk looks for T3

The app finds T3 in fixed places and never searches the disk:

| Variable | Names | When it is not set |
|---|---|---|
| `T3_DATA_DIR` | T3's data folder | `$T3CODE_HOME/userdata`, then `~/.t3/userdata`. On macOS, a T3 Code folder under `~/Library/Application Support` is used when it holds T3's files. |
| `T3CODE_HOME` | T3's home folder, as T3 reads it | `~/.t3` |
| `T3_CLI_BIN` | The `t3` command | The first `t3` on `PATH`, then the one T3 writes to `~/.t3/bin` (as T3 on macOS does), the launchers T3 lists in `~/.t3/runtime/launchers`, `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, T3's data `bin` folder, and on Linux the binary of the T3 server that is running |
| `COMMAND_INBOX_HOST`, `COMMAND_INBOX_PORT` | Where the app listens. Any address other than loopback needs an access token, or the app will not start | `127.0.0.1` and `8470` |
| `COMMAND_INBOX_API_TOKEN` | Access token for `pnpm start`. The login service does not inherit Terminal exports. [Set `apiToken` in its settings file](#access-from-another-machine) | No token, which works only on loopback |

`t3DataDir` and `t3CliBin` in `workspaces.json` do the same as the first and third. Settings below covers that file, and the Plane, Linear and GitHub sign-ins Workstreams uses.

### Use another T3

Dusk stays with the T3 it was first connected to on this computer. T3 can become another one, for example when it is installed again without its old data. Dusk then reads, pairs and runs nothing there, and setup and Connections say so.

If you still have the T3 you used before, open that one. To use the new one, [start over](#move-start-over-or-remove-dusk) with `sh scripts/start-over.sh`. Dusk then has an empty inbox and takes you through setup.

### Dictation

Speak instead of typing. Dusk writes down what you say on the computer it runs on and sends the recording nowhere else. Install [uv](https://docs.astral.sh/uv/getting-started/installation/), then run this in Dusk's folder:

```bash
uv run --project voice voice/transcribe.py --prepare
```

It downloads a few packages and a speech model of 145 MB, and says when dictation is ready. A microphone then appears in the reply field, with no restart. The plain reply box on the cards of paired machines has none yet.

## Update Dusk

Open a terminal in Dusk's folder and run one command. It is the same for a git checkout and for an unpacked archive, and Dusk can go on running.

```bash
sh scripts/update.sh
```

It says which version it found and what it will do, and asks before it changes anything. It builds the new version next to the old one and tries it on a copy of your inbox. Then it stops Dusk for a few seconds, copies your inbox and settings to `backups/`, and starts the new version. If that one does not start, the old one comes back by itself.

To return to the version before the last update, with your inbox as it was then, run this. The inbox you have now is kept in `backups/`.

```bash
sh scripts/update.sh --back
```

If you have the new version as a file, name the file: `sh scripts/update.sh ~/Downloads/dusk.tar.gz`. If you changed files that came with Dusk, the command names them and stops. Run it again with `--set-aside` to copy them to `backups/` and go on.

### A copy from before this command

If your folder has no `scripts/update.sh`, bring it along once like this. In a git checkout, run `git pull && sh scripts/update.sh`. For an unpacked archive, unpack the new one into a folder of its own and let it update the old folder:

```bash
mkdir ~/dusk-new && tar -xzf ~/Downloads/dusk.tar.gz -C ~/dusk-new
sh ~/dusk-new/scripts/update.sh --folder ~/dusk
```

Afterwards you can delete `~/dusk-new`. Your inbox stays in `~/dusk/data`.

## Move, start over or remove Dusk

Each of these commands says what it will do and asks before it changes anything. Run it in Dusk's folder.

To move Dusk with its inbox, name a folder that is not there yet, in one that is. The login service then starts it from there.

```bash
sh scripts/move.sh ~/dusk-moved
```

To begin with an empty inbox, run this. The inbox you have now goes to `backups/`, and your settings stay. It ends with the command that takes the old inbox back.

```bash
sh scripts/start-over.sh
```

To take Dusk off this computer, run this. It deletes the login service, the code, your inbox and your settings, and first copies what is yours to one folder in your home folder. Files in Dusk's folder that did not come with it stay, and so does a git checkout with work that is nowhere else. At the end it names what only you can remove, such as the access you gave in T3 Code.

```bash
sh scripts/remove.sh
```

`sh scripts/remove.sh --keep-nothing` keeps no copy.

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

`node scripts/t3-rig/rig.mjs up` starts two real, linked T3 servers in containers with made-up threads, and Dusk next to one of them. See [scripts/t3-rig/README.md](scripts/t3-rig/README.md). It needs Docker 28 or newer and your own copy of T3's program for Linux.

### Tests on GitHub

Each push runs `pnpm typecheck`, `pnpm build`, `pnpm start`, every test and `pnpm test:ui` on GitHub's machines and answers in about three minutes, as the commit status `dusk/tests`. The run's page lists the failing tests by name, and its files hold a picture of the screen where `pnpm test:ui` failed. A test file that fails runs once more, alone, before it counts as failed, and so does `pnpm test:ui`. A fork's pull request starts nothing.

A run with a failing test still ends as successful, because GitHub mails the owner about every failed run and work in progress fails often. For a normal failed run, set `gh variable set FAILED_TESTS_FAIL_THE_RUN --body true`.

A push that changes the install or update commands also tries them all on a clean machine, next to a real login service. The answer is the commit status `dusk/commands`, in about five minutes. When the last push did not change them, `gh workflow run commands.yml --ref <branch>` asks for it.

Once a day the newest commit of `main` is installed, built, tested and started with Node 24.0.0 and the newest Node, with pnpm 10, 11 and 12, and from an archive in a folder with a space in its name. The answer is the commit status `dusk/versions`. `gh workflow run versions.yml` does it now, in under ten minutes.

### Dusk on a real Mac

`pnpm check:mac` tries your pushed branch on clean Macs at GitHub and answers as the commit status `dusk/mac`. It types the commands of this README, keeps Dusk running and runs every test there. The [guide](scripts/mac-check/README.md) names the parts.

## Settings

Settings live outside git: `workspaces.json`, `linear.env` and `plane.env`. Each file is looked up on its own, in this order:

1. `~/.config/command-inbox/`
2. `~/.config/dusk/`

The first folder that has the file wins, so adding the second folder never changes a host that already works. `COMMAND_INBOX_CONFIG` names a settings file directly and overrides both.

### Access from another machine

There are two ways: Tailscale Serve, which needs no token, or an access token.

**With Tailscale Serve.** Dusk keeps listening on `127.0.0.1`, and Tailscale on the same computer publishes it to your tailnet:

```bash
tailscale serve --bg 8470
```

Set `tailscaleUrl` to the address that command prints, such as `https://laptop.example.ts.net`, and restart Dusk. It then opens on your own devices, the ones signed in to Tailscale as you, with nothing else to set up. Everybody else on the tailnet, and anyone who comes through Tailscale Funnel or another proxy, sees a page that says this Dusk is private.

- To let somebody else in, name their Tailscale login in `workspaces.json`: `"tailscaleUsers": ["sam@example.com"]`. They can then do everything you can.
- A computer that carries a Tailscale tag, such as a server, belongs to nobody. It lets you in by itself only on a tailnet that carries your login as its name and has nobody else on it. Otherwise name your own login the same way.
- Use the command above, not its `--tcp` form. That form passes on bare connections, and Dusk cannot tell them from your own computer. The same is true for a proxy that adds no headers. Set an access token if you use either.

**With an access token.** Dusk requires one to listen beyond this machine, and then asks for it on every device.

Alerts follow the same rule either way. A browser that would not be let in gets none. That goes for a phone you removed from your tailnet, and for every device after you change the token. A browser that is let in again gets its alerts back when it opens Dusk.

For `pnpm start`, you can export `COMMAND_INBOX_API_TOKEN` in the same terminal. On macOS and Linux, the login service saves only `PATH` from that terminal. Put `apiToken` in `~/.config/command-inbox/workspaces.json` before you install or update the service.

Create the file if needed and make it private before adding the token. If your only `workspaces.json` is in `~/.config/dusk/`, use that folder in all three commands instead. Creating a second file in `command-inbox` would hide your existing settings.

```bash
mkdir -p "$HOME/.config/command-inbox"
touch "$HOME/.config/command-inbox/workspaces.json"
chmod 600 "$HOME/.config/command-inbox/workspaces.json"
```

If you export `COMMAND_INBOX_CONFIG` in Terminal, the service will not see that path either. Merge your custom settings into the private file above. Keep any existing settings.

Add `apiToken` at the top level in an editor. Put your own long, random token between the empty quotes. Dusk refuses to listen beyond this machine if you leave them empty.

```json
{ "apiToken": "" }
```

Keep your listening address and port in `host` and `port` if you set them in Terminal. If the address you open in a browser differs from the listening address, set `tailscaleUrl` to the browser address, including the scheme and port. For example, if Dusk listens on `0.0.0.0` and you open `https://dusk.example.test`, use that URL for `tailscaleUrl`. Otherwise Dusk can reject the browser with “Host not allowed”.

### Contexts

A context is an area of work, such as one client or one product. Settings lists them all, each with a switch that shows or hides it. Each workspace is its own context unless it names one, and workspaces with the same `context` are shown and hidden together:

```json
{
  "workspaces": [
    { "id": "alpha", "label": "Alpha", "threadTitlePatterns": ["^alpha"], "commsFilePatterns": ["alpha"], "trackerSources": [] },
    { "id": "services", "label": "Studio: Services", "context": "Studio", "threadTitlePatterns": ["services"], "commsFilePatterns": ["services"], "trackerSources": ["linear"] },
    { "id": "launch", "label": "Studio: Launch", "context": "Studio", "threadTitlePatterns": ["launch"], "commsFilePatterns": ["launch"], "trackerSources": [] }
  ]
}
```

Threads, conversations and host alerts that no workspace's patterns name go to the workspace with `"fallback": true`, or to the second workspace when none has it.

`venture` is the older name of this setting. It still works, and `context` wins when a workspace has both.

Hiding a context takes its cards, conversations, workstreams, tracker items, activity and counts out of the app, and its cards send no push alerts. Nothing else changes: sync, automation and storage treat it like any other, so it is up to date the moment you show it again. Alerts about the host, such as a broken connector, show whatever is hidden. `GET /api/snapshot?includeHidden=1` returns hidden rows too.

A workstream belongs to its workspace's context until you pick another one from the menu on its row. The choice is kept in the database and survives a restart. It applies to the Workstreams tab only, so cards and conversations still follow their workspace. Pick the context marked default to undo it.

### Linear, Jira, Plane and GitLab

Press Connect in setup or under Settings, Connectors, and sign in on the company's own page. You make no key and register no app. Dusk registers itself with the company the first time, only reads, and renews the sign-in by itself.

If you open Dusk from a phone or another computer, Jira and Plane end on a page that does not open there. The panel says so before you press and takes the address of that page.

A key still works, behind "Use a key instead". Use one for Plane or GitLab on your own server, to change an issue from Dusk, or to see finished issues in Workstreams.

### Workstreams

The Workstreams tab reads Plane and Linear with the account you connect in Settings, Connectors. Until you connect one there, it uses the key in the settings file. The pull requests of the repositories in `workspaces.json` come through the `gh` command's own sign-in.

A GitHub account connected in Connectors adds the open pull requests that wait on you. Those are the reviews asked of you or your team, and your own once they have changes requested, failing checks or a merge conflict, or are approved or ready to merge. Of each kind it looks at the 50 that changed last. One that names a listed issue goes under that issue. The others go to the project their repository belongs to, or else get a row for the repository.

| Setting | Goes in | Holds |
|---|---|---|
| `LINEAR_API_KEY` | `linear.env` | A Linear API key |
| `PLANE_API_KEY` | `plane.env` | A Plane API key |
| `planeBaseUrl`, `planeWorkspaceSlug` | `workspaces.json` | Where Plane runs, and the workspace to read there |
| `trackerSources` | a workspace | The trackers it uses: `plane`, `linear` or both |
| `planeProjects`, `planeModules` | a workspace | Plane projects or modules that belong to it |
| `linearTeams`, `linearProjects`, `linearInitiatives` | a workspace | Linear teams, projects or initiatives that belong to it |
| `githubRepos`, `githubOrgs` | a workspace | Repositories, as `owner/name`, or organizations whose open pull requests belong to it |

The Plane and Linear lists take names, keys or IDs. An item that no list names goes to the first workspace that uses its tracker and has no such list. The server keeps each reading for two minutes, and the browser asks again every two minutes while the tab is open.

## Optional Host Tools

Your own threads need T3 Code. On a host that has the `t3-history` command from the `wattson-t3` kit, it reads that host's threads with it. Point `t3HistoryBin` at the command if it is not in the kit's folder. On any other host, connect T3 under Settings, Connections, and the threads come through T3's own interface.

Four more tools are optional. The app uses the ones a host has and stays quiet about the ones it lacks. `GET /api/health` lists what it found under `capabilities`.

| Capability | Adds | Found at | Setting |
|---|---|---|---|
| `quota` | Account usage, sign-in alerts and host checks | `~/.config/wattson-t3` | `wattsonDir` |
| `watch` | Status of the `t3-watch` monitor | `~/Projects/t3-watch/bin/t3-watch.js` | `t3WatchEntry` |
| `vault` | Conversations, connector state and media from a local vault | the folder you name | `vaultDir` |
| `voice` | [Dictation](#dictation) | `voice/.venv`, which `uv` makes | none |

Nothing searches the disk for these. With no `vaultDir` in the settings, the app uses `~/vault` only if it contains `_index/source-sync-state.json`, the file the vault updater writes. It leaves any other folder of that name alone. Set `vaultDir` to `""` to turn the vault off.

## Renaming the Product

Edit `BRAND` in `packages/shared/src/brand.ts` and run `pnpm build`. The tab title, sidebar, install name, notifications and messages follow. If you change the logo or the light canvas colour, also run `pnpm icons` and commit the two PNG files. This README, `DESIGN.md`, `PRODUCT.md` and `CLAUDE.md` name the product by hand.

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

Comms:

- `J` / `↓` and `K` / `↑`: Next and previous person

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
