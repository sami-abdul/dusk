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

It also starts by itself when a change to what sets Dusk up on a Mac reaches `main`. That run leaves out
`t3`, `linked`, `old-copy` and `tidying`, so two of the five Macs stay free, and its status is
`dusk/mac (by itself)`. Before you give a version to somebody, run every part on it.

## The parts

| Part | What it does | Takes |
|---|---|---|
| `readme` | Types the README's own commands into zsh, with Node.js from its site: install, start over, the address for other devices, move and remove. Goes through setup in Chrome and in Safari's engine. Compares Health with the Mac's processor, memory and disk readings. | 5 min |
| `newcomer` | With the real T3 for Mac open: unpacks a file as the README says, installs, sets Dusk up, updates with a newer file, goes back, and meets a version that does not start. Moves Dusk to another folder, starts over with an empty inbox and takes the old one back, removes Dusk and installs it again with its inbox. Then the update of a git checkout and of an unpacked archive from before the update command, as `docs/running.md` says. After each step the pairing, the cards and the settings must still be there. | 20 min |
| `keep-running` | The login service: install, install again, status, kill, restart, remove, with Node.js from Homebrew, from nvm and from its site, in a folder with a space, and while another copy runs. | 6 min |
| `commands` | The trial of the commands that also runs on Linux, what Safari leaves of a file in Downloads and the README's line for it, an install from there, and an update while Dusk runs in a Terminal window. | 15 min |
| `tests` | Type check, build and every test of the suite. | 13 min |
| `sign-ins` | Where Claude Code and Codex keep their sign-in when a home folder is set, with made-up entries in the Keychain. | 4 min |
| `voice` | Dictation as `docs/features.md` sets it up. The Mac speaks a sentence, and the words have to come back from Chrome's recording, from Safari's, and in the reply field of a card. | 8 min |
| `t3` | The real T3 for Mac: found, paired, threads that ask, an answer from Dusk, both programs restarted in both orders. | 6 min |
| `linked` | A second T3 on the same Mac, under a name and a certificate of its own, that this Mac's T3 is linked to: connected in setup, its threads and cards in Dusk, an answer from Dusk, each of the three programs restarted. Then this Mac sleeps: every program on it stands still for three minutes while an agent on the second machine asks for something. | 9 min |
| `old-copy` | A git checkout from before the update command, set up with the real T3 for Mac. That T3 is linked to a second machine at an address like those of T3 Connect, which the old version never connected. Updates it as the guide says, then connects that machine with one press in Settings. Last, the update while the old version runs in a Terminal window. | 12 min |
| `tidying` | Claude Code from its maker with a made-up sign-in in the Keychain, in T3 for Mac and picked in setup. A stand-in on the same Mac answers for Claude: which sign-in it gets, what it gets to read, and what Dusk does with the answer. | 6 min |
| `tools` | What Dusk finds as a login service: the GitHub CLI from Homebrew, and tools added in Claude Code, Codex, Grok Build (the app that was called Cursor) and Claude Desktop. Then a search for machines while Tailscale's app is there and not set up. | 10 min |
| `whatsapp` | WhatsApp for Mac up to the code to scan. Then made-up chats in WhatsApp's own file, which Dusk may not read at first, and a look for words in them. | 5 min |

Each part is one file in `parts/`. It is a list of points: a title, what to do, and what must be true. A
point that fails stops no other, and one that needs a failed one is "not reached". To add one, write
another `report.point(...)`. A part that breaks off, or says nothing for 20 minutes, counts as failed. It
is stopped with all it started, and the parts after it still run. For one that said nothing, the result
names each program that still ran under it.

The parts share machines as `lib/machines.mjs` says, since an account gets five Macs at once. When no
Mac comes for 13 minutes the run is cancelled, and the command above starts those parts again. The commit
then says that the check was stopped, and not that it failed.

## Everything is public

The machines, logs and pictures can be read by anyone. A part never signs in to anything and uses no
secret, no account and no real name. Node.js, Claude Code, Codex and the other programs come from their
makers while the check runs. They are in no artifact and no cache.

A run ends as successful even when points failed, because GitHub mails the owner about each failed run.
`gh variable set FAILED_TESTS_FAIL_THE_RUN --body true` changes that, here and for the tests.

## What only a person with a Mac can try

- Closing the lid for a night. The check only holds every program still for three minutes, and the network stays.
- A real notification on the screen.
- The microphone.
- Scanning WhatsApp's code with a phone, and the chats that come then.
- The permission to read WhatsApp's file. GitHub's Macs run without System Integrity Protection, so macOS
  guards no app's files there and never asks.
- A real sign-in: T3 Connect, Claude Code, Codex, GitHub and the other tools. So the relay of T3 Connect
  is never in a check, only an address like the ones it gives.
