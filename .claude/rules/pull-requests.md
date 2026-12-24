# Pull requests

For agents that change this repository. `CLAUDE.md` holds the rules for the code, and goes into the archive that people install Dusk from. This page and the rest of what `.gitattributes` names do not.

- One OpenSpec change for each piece of work, in `openspec/changes/<name>`: a short proposal, the tasks and what the specs say after it.
- The title of a pull request is news. `scripts/update.sh` shows the newest four to everybody who updates Dusk, so say in plain words what they will notice.
- Push before you open a pull request and wait for a green `dusk/tests` on your commit. GitHub runs `pnpm typecheck`, `pnpm test`, `pnpm build` and `pnpm test:ui` there. Run them here only when GitHub is down.

## Merge Policy

Agents may merge their own pull requests into `main` in this repository once `pnpm typecheck`, `pnpm test`, `pnpm build` and `pnpm test:ui` pass on exactly the commit that lands, as `dusk/tests` on GitHub says, and the PR review loop completes with zero unfixed critical or high findings. A pull request that changes a file listed in `.github/workflows/commands.yml` also needs a green `dusk/commands` from after the last change to those files, main's included. GitHub starts it when a push changes one of them, and on request: `gh workflow run commands.yml --ref <branch>`. A green answer that begins with `Not run` is no pass: that commit only brings `main` into a branch that had passed, and the two have to be tested together before they land. After merging, fast-forward local `main`, rebuild if needed, and restart `command-inbox.service`.
