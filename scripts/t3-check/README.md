# Check Dusk against two real T3 servers

Two T3 servers in containers, linked as a person links two machines, with Dusk next to the first. The
check uses Dusk for some minutes as a person does, restarts everything in every order, takes a machine
away and brings it back, and says for each point whether it holds.

```sh
node scripts/t3-check/run.mjs                       # the commit you are on, on GitHub's machines
node scripts/t3-check/run.mjs main                  # a branch or another commit
node scripts/t3-check/run.mjs --with my-branch      # with the check as it is on that branch
```

Allow about 25 minutes for the Flow job. It waits through outages and a full alert check after each expected alert.

You need the [GitHub CLI](https://cli.github.com), signed in as someone who may write to the repository,
and your commit pushed. The command waits and prints one line for each point, with the answer for both
setups. While another check runs it waits for that one first, so that the tests of pull requests keep
machines too. When GitHub takes no more calls from your login for now, it says until when and goes on then.

The newest commit of a branch is checked as that branch does it, so what you changed in the check counts.
Any other commit is checked as `main` does it, unless you name a branch with `--with`.

| Setup | Next to Dusk | On the linked machine | History reader |
|---|---|---|---|
| next T3 here | the newest nightly version of T3 | the version T3 gives everybody | yes |
| next T3 there | the version T3 gives everybody | the newest nightly version of T3 | no, as on most computers |

GitHub's page of the run lists every point with what was seen, and the commit gets the status `dusk/t3`.
No merge waits for it. Once a night it runs by itself for a `main` that was not checked yet, and then it
watches for ten minutes instead of four.

## The parts

| Part | What it does |
|---|---|
| `connect` | Setup ends, and Dusk finds T3 and pairs by itself. The linked machine connects over each route alone, without the one it would take first, and when the one in use is cut. |
| `open` | "Open in T3" on a card of each machine is pressed in a browser without T3's app, and has to show that thread on T3's own page. While T3 is closed, the button has to be gone. |
| `drafts` | Agents on both computers write drafts for people, also several in one very long message. Each shows once in Comms under its person, with its own words, and has a card when it asks something. Marked as sent or sent back for a change, its agent hears it once, in its own thread. One that a person goes back over in T3 cannot be marked as sent, and the next one takes its place. |
| `restarts` | Dusk and both T3 servers restart alone and in all six orders. The linked machine goes away and comes back with an ask that was made meanwhile. Every ask alerts once. |
| `stay` | Dusk is looked at twice a second. Answers are typed on its page and have to arrive once, in the right thread, also long after the agent asked. Runs fail, cards are snoozed, projects are added, and nothing else may change. |
| `update` | An older Dusk that alerted for its asks is updated to the commit. Threads and cards stay, a card that was done or snoozed stays away, and nothing alerts again. |
| `contract` | Both T3 servers are asked for all that Dusk relies on in T3's own interface: who may do what, what is refused and in which words, and what comes in which order. The list is `server/src/__tests__/t3-contract.ts`, from the same branch as the rest of the check. |
| `workstreams` | The person's work is found on both machines, and a repository that both have is one workstream. One of the linked machine is dismissed as out of date. It stays away while an agent works there, after a restart and while that machine is gone, and comes back with its name when the person writes in its thread there. |
| `endings` | With T3 Connect on, Dusk reads plans and settles a local thread without contacting the relay. A stand-in plan spots a question without closing lines on the linked machine. An answer from the card reaches that thread once and the card closes. |
| `looks` | On each machine an agent asks for a text to be sent that stands 3,000 messages earlier, in an order that has none of the words of the ask. A stand-in plan asks T3 for the places, and the card shows the lines. |
| `flow` | A shop supplies a list. Its questions, alerts and answers are checked against both T3 servers through restarts, outages and changes to the file. |

Each part is one file in `parts/`: a list of points, each with a title, what to do and what must be
true. A point that fails stops no other. `lib/jobs.mjs` says which parts share a rig. `lib/scene.mjs` knows what Dusk has to show of every thread, and
`lib/watch.mjs` notes each moment in which something was gone. The points are reported as in
`scripts/mac-check`, the same check on a real Mac.

## On your own computer

```sh
export T3_RIG_PROGRAM=~/.t3/runtime/versions     # or: node scripts/t3-rig/rig.mjs fetch
pnpm build && node scripts/t3-check/check.mjs
```

It needs what [the rig](../t3-rig/README.md) needs, and Chrome or Chromium for `open`, `drafts`, `stay` and `flow`. Without a T3
program it says so in one line and passes. `node scripts/t3-check/check.mjs restarts --keep` does one part
and leaves the rig up, so you can look at it. It goes down when nobody used it for 20 minutes. The part
`update` has to be the first one named, as it begins with an older version.

## Everything is public

GitHub's machines, their logs and pictures can be read by anyone, so all threads are made up and nothing
signs in to anything. T3's program comes from its maker's releases while a job runs. It is in no artifact
and no cache.
