# A rig with two real T3 servers

Two T3 servers, "Laptop" and "Studio", run in containers from T3's own program. Laptop is linked to
Studio the way a person links two machines in T3. Dusk runs on Laptop, as on a normal install. All
threads are made up, and nothing in the rig can reach the internet.

T3's program is not part of this repository. You give the rig its path. The rig mounts that one file
read-only and copies it nowhere.

## Two-minute start

You need Docker, Node 24, pnpm and T3's program for Linux.

```sh
export T3_RIG=my-rig                                # a name of your own
export T3_RIG_PROGRAM=~/.t3/runtime/versions        # T3's program, or a folder of versions

pnpm install && pnpm build
node scripts/t3-rig/rig.mjs up --dusk .             # your build, uncommitted work included
```

It ends with the address of Dusk, such as `http://127.0.0.1:28010`. Open it. Dusk is new there, so
you see its setup, just as a person does on the first day. To skip setup and have both machines
paired, use `up --dusk . --ready`.

```sh
node scripts/t3-rig/rig.mjs dusk .                  # after your next pnpm build
node scripts/t3-rig/rig.mjs down                    # deletes the rig and its data
```

The first `up` on a host builds the image and needs the internet. After that a start takes about 20
seconds. Every rig has its own name, networks, ports and data, so several can run at once.

## What you get

| | |
|---|---|
| Dusk | the address `up` prints, open from this host only |
| Laptop | T3 on `127.0.0.1:3773` inside its container, as on a normal install, with T3's history reader when this host has one |
| Studio | T3 with three addresses that Laptop can reach |

| Route | Address of Studio | What it is |
|---|---|---|
| `tailscale` | `https://studio.example-rig.ts.net` | what Tailscale Serve gives, with a `tailscale` command that reports it |
| `connect` | `https://prod-<32 letters and digits>.t3coderelay.com` | the shape of a T3 Connect address |
| `lan` | `http://10.213.x.12:3773` | plain http on the home network |

The link in T3 carries the first two. T3 refuses to link a plain http address of another machine.

The names answer inside the rig only. The certificates come from the rig's own authority, which T3
and Dusk trust there.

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
| Speed up the search | Studio | `DONE`, and it started the next two |
| Measure the search on real pages | Studio | `NEEDS YOU`, but an agent started it |
| Read the search code and list its slow parts. | Studio | a subagent |

Every project is a git repository, so T3 sends its repository details as it does for a person.

No model runs. The agent is a small program that T3 starts like any other agent. It plays the steps
the rig gave it, and says `DONE` when it has none. Answer an ask, approve the command or answer the
question, and T3 runs a real turn.

## Commands

Run them as `node scripts/t3-rig/rig.mjs <command>`. A thread is named by its ID or by a part of its
title. A machine is `laptop` or `studio`.

```sh
status                                     # addresses, versions, what is cut
list                                       # every rig on this host
ready                                      # finish Dusk's setup and pair both machines

threads studio                             # what T3 itself lists
show laptop "Pick the headline"            # the messages T3 holds, so you can see what arrived

add laptop "Choose a name" --needs "Say yes or no" --default "yes"
add studio "Fix the login" --project Docs --say "All fixed."
add laptop "Delete the logs" --approve "rm -r logs"
add studio "Choose a colour" --ask "Which colour?" --option Blue --option Green
add studio "Build it" --fail "The build stopped."
add studio "Side job" --needs "Say if it may go" --by agent

say laptop "Choose a name" "One more thing." --needs "Say where it goes"
write laptop "Choose a name" "Yes."        # a person answers in T3, not in Dusk

offline studio                             # every address of Studio is gone, as with a closed laptop
online studio
cut studio tailscale                       # one address is gone, the others stay
restore studio tailscale
stop studio                                # T3 on Studio ends; its addresses answer 502
start studio
restart laptop
restart dusk

dusk 8df88e2                               # put another Dusk in the rig: a commit or a built folder
t3 laptop -- environment list              # T3's own command on that machine
sh laptop                                  # a shell there
logs dusk                                  # also: laptop, studio, agent
down --keep                                # stop, and keep the data for the next up
```

Options of `up`:

| Option | |
|---|---|
| `--dusk <folder or commit>` | which Dusk to run. Without it, the commit your checkout is on. A commit is built once and kept |
| `--laptop-t3 0.1.17`, `--studio-t3 0.1.17` | T3's version on one machine: the start of a version in `T3_RIG_PROGRAM`, or a path. Without it, the newest |
| `--ready` | finish Dusk's setup and pair both machines |
| `--no-reader` | no history reader for T3, as on a machine without that tool |
| `--allow-insecure-lan` | start Dusk with `COMMAND_INBOX_ALLOW_INSECURE_LAN=1` |
| `--no-content`, `--no-dusk` | leave the threads or Dusk out |

Settings: `T3_RIG`, `T3_RIG_PROGRAM`, `T3_RIG_HOME` for the data folder, `T3_RIG_HISTORY` for the folder
that holds the history reader, and `T3_RIG_BASE` for another base image.

## Good to know

- Inside the rig Dusk's home is `~/.cache/t3-rig/rigs/<name>/laptop/home`, with Dusk itself in `dusk`.
- After `restart studio` T3 ends the turns that were running, as it does for a person.
- T3 has no terminals and no web page of its own in the rig.
- `node scripts/t3-rig/rig.mjs help` lists everything.
