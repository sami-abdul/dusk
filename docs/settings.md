# Settings

Most settings are in the app. **Dusk in T3** there puts Dusk into [the window of T3's desktop app](t3.md#dusk-in-t3s-window), says which version of T3 Code it is for, and takes it away again.

In **Settings > General**, choose a card under **Tidying plan**. Press **Tidy with** and the plan name to save your choice. Without a plan, Dusk sends nothing to a model.

If you choose **Go on without a plan**, Dusk stops using any current plan when you finish setup. Dusk remembers your answer even if you press **Skip** on a later step. You can pick a plan here whenever you like.

**Keep the plan in use** clears your choice in setup and leaves tidying as it is. If T3 had no plan to offer and you chose **Pick a plan later**, Needs You asks once a plan is ready.

A few settings are in files outside Dusk's folder, so an update never touches them:

| File | Holds |
|---|---|
| `workspaces.json` | Everything on this page that is not a key |
| `linear.env` | A Linear API key |
| `plane.env` | A Plane API key |

Dusk looks for each file in `~/.config/command-inbox/` first and in `~/.config/dusk/` second. The first folder that has the file wins. `COMMAND_INBOX_CONFIG` names a settings file of your own instead, for a Dusk that you start in a terminal.

After a fresh install the folder and `workspaces.json` may not exist yet. This makes the folder and leaves one that exists as it is:

```bash
mkdir -p ~/.config/command-inbox
```

`nano ~/.config/command-inbox/workspaces.json` opens the file in the terminal, or a new one. `Ctrl+O` and then Enter saves it, and `Ctrl+X` leaves. If yours is in `~/.config/dusk/`, open that one instead, because a new file in `command-inbox` would hide it.

`workspaces.json` is one JSON object, and each setting below is one entry in it. If you create the file, begin it with `{` and end it with `}`. After a change, start Dusk again:

```bash
sh ~/dusk/scripts/keep-running.sh start
```

If you installed Dusk with `--no-service`, press `Ctrl+C` in its terminal and run `sh ~/dusk/scripts/start.sh` instead.

| Entry | What it sets | When it is not there |
|---|---|---|
| `port`, `host` | Where Dusk listens. `COMMAND_INBOX_PORT` and `COMMAND_INBOX_HOST` do the same in a terminal. | `8470` and `127.0.0.1` |
| `tailscaleUrl`, `tailscaleUsers`, `apiToken` | [Who opens Dusk from another machine](access.md) | Only this computer |
| `t3DataDir`, `t3CliBin` | [Where T3 is](t3.md#where-dusk-looks-for-t3) | The usual places |
| `workspaces` | Your own [groups](#groups) | Work and Personal |
| `flowFile` | The [list of work your program writes](flow.md), for example `~/plans/flow.json`. Every thread that your list names counts as yours. | Dusk looks for no list |

## Tidying plan

Pick any plan in **Settings** under **Tidying plan**. **May be billed by use** means that each question could cost you money. Dusk uses that plan only if you pick it.

Claude Code sends Anthropic no usage figures or error reports while it tidies for Dusk. Figures that your company collects itself still go to your company. When you run Claude Code yourself, your usual settings apply.

If your plan cannot run, Dusk tries another fixed-price plan for that pass. If none can run, the fixed rules still run and **Give tidying a plan** explains why Dusk is waiting.

## Groups

A group is an area of work, such as one client or one product. Dusk finds the groups of your work by itself, and you can set your own in the file. There each entry of `workspaces` is a group, and entries with the same `context` are one group together:

```json
{
  "workspaces": [
    { "id": "alpha", "label": "Alpha", "threadTitlePatterns": ["^alpha"], "commsFilePatterns": ["alpha"], "trackerSources": [] },
    { "id": "services", "label": "Studio: Services", "context": "Studio", "threadTitlePatterns": ["services"], "commsFilePatterns": ["services"], "trackerSources": ["linear"] },
    { "id": "launch", "label": "Studio: Launch", "context": "Studio", "threadTitlePatterns": ["launch"], "commsFilePatterns": ["launch"], "trackerSources": [] }
  ]
}
```

A card or a draft stands in the group of its thread's workstream, and follows when you move that. What is in no workstream goes by the patterns, and what no pattern names to the entry with `"fallback": true`, or to the second one when none has it. `venture` is the older name of `context` and still works. When an entry has both, `context` wins.

**Settings** lists every group, each with a switch that shows or hides it. The menu of a group in **Workstreams** hides it too, and the foot of that page lists the hidden ones. Hiding one takes its cards, conversations, workstreams and counts out of the app, and its cards send no alerts. Nothing else changes, so it is up to date when you show it again. Alerts about the computer, such as a broken connection, always show. `GET /api/snapshot?includeHidden=1` answers with the hidden rows too.

## Linear, Jira, Plane and GitLab

Press **Connect** in setup, or in **Settings** under **Tools**, and sign in on the company's own page. You make no key and register no app. The first time, Dusk registers itself with the company. It only reads, and it renews the sign-in by itself.

When you open Dusk from a phone or another computer, the sign-in to Jira and Plane ends on a page that does not open there. The panel says so before you press, and takes the address of that page.

A key still works, behind **Use a key instead**. You need one for Plane or GitLab on a server of your own, to change an issue from Dusk, and to see finished issues in Workstreams.

## Workstreams

Connect Linear and Plane in **Settings** under **Tools**, and their issues stand under the work they belong to. Until you connect one there, Dusk uses the key in its key file.

A GitHub account that you connect there adds the open pull requests that wait on you. Those are the reviews asked of you or your team, and your own once they have changes requested, failing checks or a merge conflict, or are approved or ready to merge. Of each kind Dusk looks at the 50 that changed last. One that names a listed issue goes under that issue. The others go to the workstream their repository belongs to. When several workstreams use that repository, they stand in one line at the end of the group. The pull requests of the repositories you name below come in through the sign-in of the `gh` command.

While you have Dusk open, it also asks GitHub about the pull requests on your threads: whether their tests pass, who was asked to review them and who did. A pull request that landed is asked about once. When you disconnect the account, what it said goes.

| Setting | Goes in | Holds |
|---|---|---|
| `LINEAR_API_KEY` | `linear.env` | A Linear API key |
| `PLANE_API_KEY` | `plane.env` | A Plane API key |
| `planeBaseUrl`, `planeWorkspaceSlug` | `workspaces.json` | Where Plane runs, and the workspace to read there |
| `operatorEmail`, `operatorNames` | `workspaces.json` | Who you are in Plane: your email there, or a list with your name there. Without them Dusk asks Plane whose key it is |
| `trackerSources` | an entry of `workspaces` | The trackers it uses: `plane`, `linear` or both |
| `planeProjects`, `planeModules` | an entry of `workspaces` | Plane projects or modules that belong to it |
| `linearTeams`, `linearProjects`, `linearInitiatives` | an entry of `workspaces` | Linear teams, projects or initiatives that belong to it |
| `githubRepos`, `githubOrgs` | an entry of `workspaces` | Repositories, as `owner/name`, or organizations whose open pull requests belong to it |

`operatorEmail` and `operatorNames` also say which messages in [Comms](features.md#comms) are yours, next to the names Dusk learns by itself. A full name fits a longer one that begins with it, except on a mail in the vault. With `operatorEmail` set, mail counts as yours only when it came from that address or from an account you connected. The list in `operatorNames` takes the place of `me` and `you`, as some files in a [vault](#optional-tools) call you, so keep these two in it.

The lists for Plane and Linear take names, keys or IDs. An item that no list names goes to the first entry that uses its tracker and has no such list. Dusk reads each source at most every two minutes while the screen is open.

## Optional tools

Dusk needs neither of these, and says nothing when they are not there.

**Dictation** turns what you say into a reply. [Features](features.md#dictation) says how to get it.

**A vault** is a folder of notes in which another program of yours files your conversations. Dusk shows what it finds there in Comms. Name the folder as `vaultDir` in `workspaces.json`. Without that, Dusk uses `~/vault` when it holds `_index/source-sync-state.json`, the file that such a program writes. `"vaultDir": ""` turns the vault off.
