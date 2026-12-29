# What GitHub's machines check

For work on the repository itself. The scripts in this folder run there, called by the files in `.github/workflows`. An archive that people install from holds neither.

Each push runs `pnpm typecheck`, `pnpm build`, `pnpm start`, every test and `pnpm test:ui` on GitHub's machines. The answer comes in about six minutes as the commit status `dusk/tests`. The page of the run lists the failing tests by name, and its files hold a picture of the screen where `pnpm test:ui` failed. A test file that fails runs once more, alone, before it counts, and so does `pnpm test:ui`. A pull request from a fork starts nothing.

No workflow keeps a cache. Any job can write one, also one without rights that runs other people's code, and what is taken out of it later runs as ours.

The server's tests run in three shares, each on a machine of its own. `SLOW_FILES` in `answer.mjs` keeps the slowest test files apart. The log of a share that finished names its five slowest files. A share that reaches its limit of seven minutes names none, so look before that.

A push that would only repeat tests runs nothing. `main` takes its answer from the commit that has passed with the same files, and names it. While the repository variable `MERGE_LINE` is `true`, a push that only merges `main` into a branch that has passed answers `Not run`. Set it only when something tests every branch together with `main` before it lands: `gh variable set MERGE_LINE --body true`. `gh run rerun <run>` runs everything all the same.

A run with a failing test still ends as successful, because GitHub mails the owner about every failed run, and work in progress fails often. `gh variable set FAILED_TESTS_FAIL_THE_RUN --body true` changes that.

A push that changes the commands for install and update also tries them all on a clean machine, next to a real login service. The answer is the status `dusk/commands`, in about five minutes. When the last push did not change them, `gh workflow run commands.yml --ref <branch>` asks for it.

Once a day the newest commit of `main` is installed, built, tested and started with Node 24.0.0 and the newest Node, with pnpm 10, 11 and 12, and from an archive in a folder with a space in its name. The answer is the status `dusk/versions`. `gh workflow run versions.yml` does it now, in under ten minutes.

`node scripts/mac-check/run.mjs` tries your pushed branch on clean Macs at GitHub and answers as the status `dusk/mac`. It types the commands of the README, keeps Dusk running and runs every test there. [Its page](../mac-check/README.md) names the parts.

`node scripts/t3-check/run.mjs` tries it against two real T3 servers and answers as the status `dusk/t3`. [Its page](../t3-check/README.md) names the parts.

The workflows `t3 builds` and `t3 build` check nothing of Dusk's. They make the interface of T3 with Dusk in it for each version of T3, try it in T3's app and publish it. [Its page](../t3-builds/README.md) says how to switch it on and off.
