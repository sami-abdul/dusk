## Context

The running copy, the source and the build output share one folder. `vite build` empties `web/dist` before it writes, and `pnpm install` replaces packages the server may still load. An archive has no history, so nothing says which version it is or whether a file was changed.

## Goals / Non-Goals

**Goals:** at every moment, after any failure or power cut, Dusk starts as a complete old version or a complete new one, with the inbox that belongs to it.

**Non-Goals:** updating by itself, telling the person that a new version exists, Windows, and system services that need an administrator.

## Decisions

- **One folder per version, one pointer.** `.versions/<date>-<commit>/` is a full copy: source, packages and build. `.versions/current` is a link to the one that runs, replaced with one rename. Swapping `server/`, `web/` and `node_modules/` in place was rejected: that is some fifteen renames, and a power cut between two of them leaves a mix. Renaming the whole folder was rejected too, because a terminal that is open in it would then sit in the old copy.
- **The inbox stays where it is.** `data/` keeps its place. Each version folder holds a link to it, so the server needs no new setting.
- **A build by hand still works.** `pnpm build` in the folder itself points `current` at that folder, so what was built last is what runs.
- **The version is in the archive.** `scripts/lib/version.txt` is filled in by `git archive`, on GitHub too, with the commit, its date and its tree. From the tree the command can tell whether an unpacked folder is exactly what was handed out, without a list to keep in step.
- **Try first, then stop.** The new version loads and opens a copy of the inbox before the old one stops, so the likely failures cost no downtime. After the switch the page and the health answer must come from the new build. If not, the pointer goes back and so does the inbox as it was before the switch.
- **A terminal is a service too.** `pnpm start` runs a parent that starts the server again on exit code 75, and waits while a command holds it, so an update goes on in the terminal the person already has open.
- **Only Dusk's own files are deleted.** `remove.sh` works from the list of files that came with the version and never deletes a folder as a whole, because an archive can be unpacked into a folder that holds other things.
- **Commands are Node, their first lines are `sh`.** The `sh` part only finds Node.js and says so when it is missing or too old. The rest uses Node's own modules, so it runs before any package is installed.

## Risks / Trade-offs

- Two versions take more space, about 200 MB each. The one before the current is kept and older ones are deleted.
- Going back restores the inbox as it was before the update. What came in since is kept in `backups/`, not merged.
- launchd can only be tested with a stand-in here. The steps that need a Mac are listed in the pull request.
