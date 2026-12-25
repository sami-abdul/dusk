# A rig with real, linked T3 servers

Two T3 servers, "Laptop" and "Studio", run in containers from T3's own program. Laptop is linked to
Studio the way a person links two machines in T3. Dusk runs on Laptop, as on a normal install. All
threads are made up, and no machine of the rig can reach the internet.

T3's program is not part of this repository. You give the rig its path, or let it download one from its
maker. The rig mounts it read-only, with the files of T3's own page that lie next to it, and never puts
them into an image. It keeps a copy for itself on your computer, because T3 updates itself and deletes
older versions, also while a rig runs on one.

## Two-minute start

You need Docker 28 or newer, Node 24, pnpm and T3's program for Linux.

```sh
export T3_RIG=my-rig                                # a name of your own
export T3_RIG_PROGRAM=~/.t3/runtime/versions        # T3's program, or a folder of versions

pnpm install && pnpm build
node scripts/t3-rig/rig.mjs up --dusk . --ready     # your build, uncommitted work included
```

Without a T3 on your computer, leave the second line out and run `node scripts/t3-rig/rig.mjs fetch`. It
downloads the version T3 gives everybody, and `fetch nightly` the newest of all.

`up` ends with the address of Dusk, such as `http://127.0.0.1:28010`. Open it. Both machines are paired
and their threads are there. Without `--ready` Dusk is new, so you go through its setup yourself, as a
person does on the first day.

```sh
pnpm build && node scripts/t3-rig/rig.mjs dusk .    # your next build, in the same rig
node scripts/t3-rig/rig.mjs down                    # deletes the rig and its data
```

The first `up` on a host builds the image and needs the internet. When Docker Hub refuses the base
image, the rig asks up to three times. After that a start takes under a minute and about 1 GB of
memory. Every rig has its own name, networks, ports and data, so three can run at once. They start
one after another, and a fourth `up` waits until one of them is down.

A rig that nobody used for 20 minutes goes down by itself. Its data stays, and `up` starts it
again. Give `up` the same options as before: it does not remember them.

## What you get

Dusk answers on this host only. Laptop's T3 is on `127.0.0.1:3773` inside its container, as on a normal
install, with T3's history reader when this host has one. Laptop reaches Studio on three addresses:

| Route | Address | What it is |
|---|---|---|
| `tailscale` | `https://studio.example-rig.ts.net` | what Tailscale Serve gives. A `tailscale` command on each machine reports it |
| `connect` | `https://prod-<32 letters and digits>.t3coderelay.com` | the shape of a T3 Connect address |
| `lan` | `http://10.213.x.12:3773` | plain http on the home network |

The link in T3 carries the first two. T3 refuses to link a plain http address of another machine. For a
link that carries the home network too, a script gives `up` or `link` of `lib/rig.mjs` the routes, and
T3 gets `https://studio.local`. The names answer inside the rig only. Their certificates come from the
rig's own authority, which T3 and Dusk trust there.

### The threads

| Title | Machine | State |
|---|---|---|
| Pick the headline for the home page | Laptop | `NEEDS YOU`, one ask |
| Move the nightly import to the new server | Studio | `NEEDS YOU`, three numbered asks |
| Publish the help pages | Studio | `FAILED` with an ask |
| Fix the broken links in the footer | Laptop | `DONE` |
| Build the app for the store | Laptop | the run failed |
| Clean up the old test files | Laptop | waits for approval of a command |
| Add a report for March | Studio | asks a question with three answers |
| Translate the guide to Spanish | Studio | still running |
| Send the reminder for invoice 1042 | Laptop | `NEEDS YOU`, snoozed for three days |
| Check the totals of the January invoices | Laptop | settled |
| Old notes about the first version | Studio | archived |
| Speed up the search | Studio | `DONE`, and it started the next one |
| Read the search code and list its slow parts. | Studio | a subagent |
| Check the words on the start page | Laptop | `NEEDS YOU`, started with T3's own command |
| Copy the orders to the archive | Studio | the run failed, started with T3's own command |
| Measure the search on real pages | Studio | `NEEDS YOU`, but an agent started it |
| Try the app on an old phone | Laptop | asks a question, and an agent started it |
| Delete the pages nobody reads | Studio | waits for approval of a command, and an agent started it |
| Give this to another agent | both | no ask. Its agent started one of the last three |

Every project is a git repository, so T3 sends its repository details as it does for a person.

No model runs. The agent is a small program that T3 starts like any other. It plays the steps the rig
gave it, and says `DONE` when it has none. Answer an ask, approve the command or answer the question,
and T3 runs a real turn.

## Commands

Run them as `node scripts/t3-rig/rig.mjs <command>`. A thread is named by its ID or by a part of its
title. `help` lists everything.

```sh
status                                     # addresses, versions, what is cut
list                                       # every rig on this host, and whether it runs
ready                                      # finish Dusk's setup and pair every machine
dusk 8df88e2                               # put another Dusk in the rig: a commit or a built folder
```

**Threads**

```sh
threads studio                             # what T3 itself lists
show laptop "Pick the headline"            # the messages T3 holds, so you can see what arrived

add laptop "Choose a name" --needs "Say yes or no" --default "yes"
add studio "Fix the login" --project Docs --say "All fixed."
add laptop "Delete the logs" --approve "rm -r logs"
add studio "Choose a colour" --ask "Which colour?" --option Blue --option Green
add studio "Build it" --fail "The build stopped."
add studio "Side job" --needs "Say if it may go" --by agent       # started by another agent
add studio "Night job" --needs "Say if it may go" --by command    # started with "t3 thread start"
add studio "Long job" --work 60 --say "Finished."

say laptop "Choose a name" "One more thing." --needs "Say where it goes"
                                           # the agent of that thread posts a message
write laptop "Choose a name" "Yes."        # a person writes in T3, not in Dusk
answer laptop "Delete the logs" allow      # a person approves in T3; also: deny, or a question's answer
back laptop "Choose a name"                # a person goes back to before its last turn, as with T3's "Edit from here"
mark studio "Fix the login" settled        # also: archived, snoozed, deleted and their opposites
```

**Machines and addresses**

```sh
offline studio                             # every address of Studio is gone, as with a closed laptop
online studio
cut studio tailscale                       # one address is gone, the others stay
restore studio tailscale
slow studio 50                             # 50 kilobytes a second over https; 0 ends it
stop studio                                # T3 on Studio ends; its https addresses answer 502
start studio
restart laptop
restart dusk

code studio --ttl 1m --route connect       # a pairing code and link, as T3 prints them there
unlink studio                              # Studio is removed in Laptop's T3
link studio
```

**More of everything**

```sh
up --machines 4                            # also "Office" and "Attic", linked to Laptop
up --t3 studio=0.1.17                      # an older T3 on one machine; --t3 0.1.17 is for all
fill studio 5000                           # a list like after months: most settled or subagents
plan laptop Shop --used 20 --week 35       # an agent with a paid plan, and how much of it is used
plan laptop Shop --used 100                # now it is out of room
plan laptop Work --signed-out
add laptop "Paint the door" --plan Shop    # a thread that runs on that plan
expect laptop "words in a prompt" "the answer"
                                           # what the agent says whenever a prompt has these words. Also what a
                                           # plan says to a question that Dusk itself puts to it, without a thread
```

**Looking inside**

```sh
t3 laptop environment list                 # T3's own command on that machine
sh laptop                                  # a shell there
logs dusk                                  # also a machine's name
alerts on                                  # turn Dusk's alerts on, as its page does each time it opens
alerts                                     # the alerts it sent since then, as a browser shows them
down --keep                                # stop, and keep the data for the next up
```

Options of `up`:

| Option | |
|---|---|
| `--dusk <folder or commit>` | which Dusk to run. Without it, the commit your checkout is on. A commit is built once and kept |
| `--ready` | finish Dusk's setup and pair every machine |
| `--t3 <version>` | T3's version: the start of a version in `T3_RIG_PROGRAM`, or a path. Without it, the newest |
| `--machines <2 to 4>` | how many machines |
| `--no-reader` | no history reader for T3, as on a computer without that tool |
| `--own-reader` | the rig's own small history reader, for a host that has none, such as GitHub's |
| `--allow-insecure-lan` | start Dusk with `COMMAND_INBOX_ALLOW_INSECURE_LAN=1` |
| `--idle <minutes>` | after how long without use the rig goes down. Without it 20, and 0 is never |
| `--no-content`, `--no-dusk` | leave the threads or Dusk out |

Settings: `T3_RIG`, `T3_RIG_PROGRAM`, `T3_RIG_HOME` for the folder with all rigs, `T3_RIG_MOST` for how
many may run at once, `T3_RIG_HISTORY` for the folder that holds the history reader, `T3_RIG_REPO` for
the checkout that commits come from, and `T3_RIG_BASE` for another base image.

## Good to know

- Use is a command of the rig, or a request from this host to its Dusk or T3. While a script has the
  rig open through `lib/rig.mjs`, it is in use. Dusk's pages for setup and for connections ask every few
  seconds, and so does an open thread whose agent works, so close them when you are done.
- `fill` lets T3 make one family of threads of each kind, then copies their rows with new IDs and
  older dates while T3 is stopped. Everything else is made through T3's own interface.
- After `restart studio`, T3 ends the turns that were running. It takes back an approval that was open,
  and a question can then only be answered with a message. It does the same for a person.
- T3 has no terminals in the rig. Its own page is there: `status` names the addresses for this host, and
  `code laptop` gives a code to sign in with.
- "Open in T3" on a card leads to `http://127.0.0.1:3773`, the address T3 has on Laptop. On this host that
  is another T3 or none. Chrome finds Laptop's when you start it with
  `--host-resolver-rules="MAP 127.0.0.1:3773 127.0.0.1:28011"`, with the port that `status` names.
- The copies of T3's program are in `~/.cache/t3-rig/programs`, so `--t3 0.1.17` works after T3 deleted
  it. A copy goes when no rig used it for a week.
- A machine's home is `~/.cache/t3-rig/rigs/<name>/<machine>/home`, with Dusk in `dusk` on Laptop.
- A thread's steps can do more than the options above: `machine/steps.mjs` lists them, and a script can
  use `lib/rig.mjs` directly, as the tests do.
