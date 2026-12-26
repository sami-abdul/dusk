## Context

The running copy, the source and the build output share one folder. `vite build` empties `web/dist` before it writes, and `pnpm install` replaces packages the server may still load. An archive has no history, so nothing says which version it is or whether a file was changed.

## Goals / Non-Goals

**Goals:** at every moment, after any failure or power cut, Dusk starts as a complete old version or a complete new one, with the inbox that belongs to it.

**Non-Goals:** updating by itself, telling the person that a new version exists, Windows, and system services that need an administrator.

## Decisions

- **One folder per version, one pointer.** `.versions/<date>-<commit>/` is a full copy: source, packages and build. `.versions/current` is a link to the one that runs, replaced with one rename. Swapping `server/`, `web/` and `node_modules/` in place was rejected: that is some fifteen renames, and a power cut between two of them leaves a mix. Renaming the whole folder was rejected too, because a terminal that is open in it would then sit in the old copy.
- **A service file never changes.** Login services run `server/dist/start.js` or `index.js` in the folder a person knows. Install and update put a launcher of a few lines there, which starts what `current` names. So a service from before this change, or one written by hand, runs the right version from then on. Rewriting service files was rejected, because some are not ours.
- **A build by hand still works.** `pnpm build` in the folder writes a real build over the launcher, and then that build runs. The next update copies it to a version folder first, so going back to it is the same as to any other version.
- **The inbox stays where it is.** `data/` keeps its place. Each version folder holds a link to it, so the server needs no new setting.
- **The version is in the archive.** `git archive` fills in `scripts/lib/version.txt`, on GitHub too, with the commit, its date and its tree. The tree hash of the files in a folder then tells whether anything was changed since they were handed out, without a list to keep in step and without the internet.
- **Try first, then stop.** The new version loads and opens a copy of the inbox before the old one stops, so the likely failures cost no downtime. After the switch the page and the health answer must come from the new build. If not, the inbox from before the switch comes back and then the pointer, in that order, because an old version must never open an inbox that a newer one changed.
- **A terminal is a service too.** `scripts/start.sh` and `pnpm start` run a small parent. An update stops the server and asks this parent to start the next version, so it goes on in the terminal the person already has open. An earlier part of this change let the server ask for a restart with exit code 75. That is gone, because the server now replaces itself in place.
- **Everything between stop and start is written down first.** `.versions/state.json` names the two versions, the copy of the inbox and how Dusk ran. A run that was cut off is ended by the next run: the version in place stays when it answers, and otherwise the old one comes back.
- **Only Dusk's own files are deleted.** `remove.sh` works from the list of files that came with the version and never deletes a folder as a whole, because an archive can be unpacked into a folder that holds other things.
- **Commands are Node, their first lines are `sh`.** The `sh` part only finds Node.js and says so when it is missing or too old. The rest uses Node's own modules, so it runs before any package is installed. The documentation writes `sh scripts/update.sh`, because some tools lose the mark that makes a file a program when they unpack an archive.
- **pnpm is not needed to install.** When there is none, or an old one, npm, which comes with Node.js, fetches pnpm 10 for that one build.

## Risks / Trade-offs

- Two versions take more space. The one before the current is kept and older ones are deleted.
- Going back restores the inbox as it was before the update. What came in since is kept in `backups/`, not merged.
- The tests use small stand-ins for the program, systemd and launchd. `scripts/ci/try-commands.mjs` runs the real program under a real systemd on a machine of GitHub's, for each push that changes a command. A real launchd needs a Mac.
