# Check Dusk on a real Mac

GitHub gives a public repository real Macs for nothing. Each one is clean, has a signed-in user and a
running launchd, and is thrown away after its job. This check does there what a person does, and tells
what that person would see.

```sh
pnpm check:mac                      # every part, on the branch you are on
pnpm check:mac readme,t3            # only these parts
pnpm check:mac --branch main
pnpm check:mac --mac macos-26       # Apple silicon. The wait for one can be long
```

You need the [GitHub CLI](https://cli.github.com), signed in as someone who may write to the
repository, and your commits pushed. The command waits, prints each point that failed with what was
seen, and names the folder with the logs and pictures. GitHub's page of the run lists every point. The
commit gets the status `dusk/mac`.

It also starts by itself when a change to what sets Dusk up on a Mac reaches `main`.

## The parts

| Part | What it does | Takes |
|---|---|---|
| `readme` | Unpacks an archive of the branch and types the README's own blocks into zsh, with Node.js from its site. Opens Dusk in Chrome and in Safari's engine, walks through setup, closes the window. | 6 min |
| `keep-running` | The login service: install, install again, status, kill, restart, remove, with Node.js from Homebrew, from nvm and from its site, in a folder with a space, and while another copy runs. | 15 min |
| `tests` | Type check, build and every test of the suite. | 20 min |
| `sign-ins` | Where Claude Code and Codex keep their sign-in when a home folder is set, with made-up entries in the Keychain. | 5 min |
| `t3` | The real T3 for Mac: found, paired, threads that ask, an answer from Dusk, both programs restarted in both orders. | 8 min |
| `linked` | A second T3 on the same Mac, under a name and a certificate of its own, that this Mac's T3 is linked to: connected in setup, its threads and cards in Dusk, an answer from Dusk, each of the three programs restarted. | 6 min |
| `tools` | What Dusk finds: the GitHub CLI from Homebrew, and tools added in Claude Code, Codex, Cursor and Claude Desktop. | 20 min |
| `whatsapp` | WhatsApp for Mac up to the code to scan, the permission Dusk needs, and made-up chats in WhatsApp's own file. | 10 min |

Each part is one file in `parts/`. It is a list of points: a title, what to do, and what must be true. A
point that fails stops no other, and one that needs a failed one is "not reached". To add one, write
another `report.point(...)`.

The parts share machines as `plan.mjs` says, since an account gets five Macs at once. When no Mac comes
for 13 minutes the run is cancelled, and `pnpm check:mac` starts those parts again.

## Everything is public

The machines, logs and pictures can be read by anyone. A part never signs in to anything and uses no
secret, no account and no real name. T3 for Mac, Claude Code, Codex, WhatsApp and the other programs
come from their makers while the check runs. They are in no artifact and no cache. A code to scan is
covered before a picture is kept.

A run ends as successful even when points failed, because GitHub mails the owner about each failed run.
`gh variable set FAILED_TESTS_FAIL_THE_RUN --body true` changes that, here and for the tests.

## What only a person with a Mac can try

- Sleep and wake, and closing the lid.
- A real notification on the screen.
- The microphone.
- Scanning WhatsApp's code with a phone, and the chats that come then.
- A real sign-in: T3 Connect, Claude Code, Codex, GitHub and the other tools.
- The switch in System Settings for Full Disk Access. The check writes what the switch writes.
