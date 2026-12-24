# Settings

Most settings are in the app. A few are in files outside Dusk's folder, so an update never touches them:

| File | Holds |
|---|---|
| `workspaces.json` | Everything on this page that is not a key |
| `linear.env` | A Linear API key |
| `plane.env` | A Plane API key |

Dusk looks for each file in `~/.config/command-inbox/` first and in `~/.config/dusk/` second. The first folder that has the file wins. `COMMAND_INBOX_CONFIG` names a settings file of your own instead, for a Dusk that you start in a terminal.

`workspaces.json` is one JSON object, and each setting below is one entry in it. After a change, start Dusk again:

```bash
sh ~/dusk/scripts/keep-running.sh install
```

If you installed Dusk with `--no-service`, press `Ctrl+C` in its terminal and run `sh ~/dusk/scripts/start.sh` instead.

| Entry | What it sets | When it is not there |
|---|---|---|
| `port`, `host` | Where Dusk listens. `COMMAND_INBOX_PORT` and `COMMAND_INBOX_HOST` do the same in a terminal. | `8470` and `127.0.0.1` |
| `tailscaleUrl`, `tailscaleUsers`, `apiToken` | [Who opens Dusk from another machine](access.md) | Only this computer |
| `t3DataDir`, `t3CliBin` | [Where T3 is](t3.md#where-dusk-looks-for-t3) | The usual places |
| `workspaces` | Your areas of work, see below | Work and Personal |

## Workspaces

A workspace is an area of work, such as one client or one product. **Settings** lists them all, each with a switch that shows or hides it. Workspaces with the same `context` are one line there, and are shown and hidden together:

```json
{
  "workspaces": [
    { "id": "alpha", "label": "Alpha", "threadTitlePatterns": ["^alpha"], "commsFilePatterns": ["alpha"], "trackerSources": [] },
    { "id": "services", "label": "Studio: Services", "context": "Studio", "threadTitlePatterns": ["services"], "commsFilePatterns": ["services"], "trackerSources": ["linear"] },
    { "id": "launch", "label": "Studio: Launch", "context": "Studio", "threadTitlePatterns": ["launch"], "commsFilePatterns": ["launch"], "trackerSources": [] }
  ]
}
```

What no pattern names goes to the workspace with `"fallback": true`, or to the second one when none has it. `venture` is the older name of `context` and still works. When a workspace has both, `context` wins.

Hiding a workspace takes its cards, conversations, projects and counts out of the app, and its cards send no alerts. Nothing else changes, so it is up to date when you show it again. Alerts about the computer, such as a broken connection, always show. `GET /api/snapshot?includeHidden=1` answers with the hidden rows too.

In **Workstreams** you can give a project another workspace from the menu on its row. That counts for this screen only. Cards and conversations stay where they are. To undo it, pick the one marked default.

## Linear, Jira, Plane and GitLab

Press **Connect** in setup, or in **Settings** under **Connectors**, and sign in on the company's own page. You make no key and register no app. The first time, Dusk registers itself with the company. It only reads, and it renews the sign-in by itself.

When you open Dusk from a phone or another computer, the sign-in to Jira and Plane ends on a page that does not open there. The panel says so before you press, and takes the address of that page.

A key still works, behind **Use a key instead**. You need one for Plane or GitLab on a server of your own, to change an issue from Dusk, and to see finished issues in Workstreams.

## Workstreams

Connect Linear and Plane in **Settings** under **Connectors**, and the screen shows their issues. Until you connect one there, Dusk uses the key in its key file.

A GitHub account that you connect there adds the open pull requests that wait on you. Those are the reviews asked of you or your team, and your own once they have changes requested, failing checks or a merge conflict, or are approved or ready to merge. Of each kind Dusk looks at the 50 that changed last. One that names a listed issue goes under that issue. The others go to the project their repository belongs to, or get a row for the repository. The pull requests of the repositories you name below come in through the sign-in of the `gh` command.

| Setting | Goes in | Holds |
|---|---|---|
| `LINEAR_API_KEY` | `linear.env` | A Linear API key |
| `PLANE_API_KEY` | `plane.env` | A Plane API key |
| `planeBaseUrl`, `planeWorkspaceSlug` | `workspaces.json` | Where Plane runs, and the workspace to read there |
| `operatorEmail`, `operatorNames` | `workspaces.json` | Who you are in Plane: your email there, or a list with your name there. Without them Dusk asks Plane whose key it is |
| `trackerSources` | a workspace | The trackers it uses: `plane`, `linear` or both |
| `planeProjects`, `planeModules` | a workspace | Plane projects or modules that belong to it |
| `linearTeams`, `linearProjects`, `linearInitiatives` | a workspace | Linear teams, projects or initiatives that belong to it |
| `githubRepos`, `githubOrgs` | a workspace | Repositories, as `owner/name`, or organizations whose open pull requests belong to it |

`operatorEmail` and `operatorNames` also say which messages in your [vault](#optional-tools) are yours. With `operatorEmail` set, mail there counts as yours only when it came from that address. The list in `operatorNames` takes the place of `me` and `you`, as some files call you, so keep these two in it.

The lists for Plane and Linear take names, keys or IDs. An item that no list names goes to the first workspace that uses its tracker and has no such list. Dusk reads each source at most every two minutes while the screen is open.

## Optional tools

Dusk needs none of these. It uses the ones it finds in their places and says nothing about the others. `GET /api/health` lists what it found under `capabilities`.

| Name there | Adds | Found at | Setting |
|---|---|---|---|
| `quota` | How much of each plan is used, sign-in alerts and checks of the computer | `~/.config/wattson-t3` | `wattsonDir` |
| `watch` | The state of the `t3-watch` monitor | `~/Projects/t3-watch/bin/t3-watch.js` | `t3WatchEntry` |
| `vault` | Conversations, sign-in state and media from a local vault | the folder you name | `vaultDir` |
| `voice` | [Dictation](features.md#dictation) | `voice/.venv` in Dusk's folder, which `uv` makes | none |
| `lanes` | A choice between "min lane" and "max lane" in the reply field, for agents that know the two words | `~/.config/wattson-t3` | `wattsonDir` |

On a computer with the `t3-history` command from the `wattson-t3` kit, Dusk reads the threads of this computer with it. `t3HistoryBin` names the command when it is not in the kit's folder. Everywhere else the threads come through T3's own interface.

Without `vaultDir`, Dusk uses `~/vault` only when it holds `_index/source-sync-state.json`, the file its updater writes. `"vaultDir": ""` turns the vault off.
