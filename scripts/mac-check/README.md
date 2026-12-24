# Check Dusk on a real Mac

GitHub gives a public repository real Macs for nothing. Each one is clean, has a signed-in user and a
running launchd, and is thrown away after its job. This check does there what a person does, and tells
what that person would see.

```sh
node scripts/mac-check/run.mjs                      # every part, on the branch you are on
node scripts/mac-check/run.mjs readme,tests         # only these parts
node scripts/mac-check/run.mjs --branch main
node scripts/mac-check/run.mjs --mac macos-26       # Apple silicon. The wait for one can be long
```

You need the [GitHub CLI](https://cli.github.com), signed in as someone who may write to the
repository, and your commits pushed. The command waits, prints each point that failed with what was
seen, and names the folder with the logs and pictures. GitHub's page of the run lists every point. The
commit gets the status `dusk/mac`, or `dusk/mac (tests)` after a run of only that part.

It also starts by itself when a change to what sets Dusk up on a Mac reaches `main`.

## The parts

| Part | What it does | Takes |
|---|---|---|
| `readme` | Types the README's own commands into zsh, with Node.js from its site: install, start over, the address for other devices, move and remove. Goes through setup in Chrome and in Safari's engine. | 5 min |
| `commands` | Installs, updates, lets an update fail, goes back, moves and removes, with three made versions. The same as `dusk/commands` does under systemd. | 10 min |
| `keep-running` | The login service: install, install again, status, kill, restart, remove, with Node.js from Homebrew, from nvm and from its site, in a folder with a space, and while another copy runs. | 6 min |
| `tests` | Type check, build and every test of the suite. | 13 min |
| `sign-ins` | Where Claude Code and Codex keep their sign-in when a home folder is set, with made-up entries in the Keychain. | 4 min |

Each part is one file in `parts/`. It is a list of points: a title, what to do, and what must be true. A
point that fails stops no other, and one that needs a failed one is "not reached". To add one, write
another `report.point(...)`. A part that was cut off counts as failed.

The parts share machines as `lib/machines.mjs` says, since an account gets five Macs at once. When no
Mac comes for 13 minutes the run is cancelled, and the command above starts those parts again.

## Everything is public

The machines, logs and pictures can be read by anyone. A part never signs in to anything and uses no
secret, no account and no real name. Node.js, Claude Code, Codex and the other programs come from their
makers while the check runs. They are in no artifact and no cache.

A run ends as successful even when points failed, because GitHub mails the owner about each failed run.
`gh variable set FAILED_TESTS_FAIL_THE_RUN --body true` changes that, here and for the tests.

## What only a person with a Mac can try

- Sleep and wake, and closing the lid.
- A real notification on the screen.
- The microphone.
- Scanning WhatsApp's code with a phone, and the chats that come then.
- A real sign-in: T3 Connect, Claude Code, Codex, GitHub and the other tools.
