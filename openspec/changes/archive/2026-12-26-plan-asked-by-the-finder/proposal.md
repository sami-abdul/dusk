## Why

A plan can sort the person's work since `plan-sorts-the-work`, but nothing asks it. So the page still shows the list of the rules, also to somebody who agreed that their plan sorts it, and it does not say why.

## What Changes

- The picked plan gets its first question by itself, as soon as the person has agreed and their work is found. The list of the rules is there meanwhile, and the answer changes it when it comes. No look and no page waits for a plan.
- After that it is asked again only when something is new that the rules could not put into a row it knows: at most once an hour, or after a minute when much is new, as when a tool was just connected. A press asks at once, and to pick another plan is as good as one. With tidying "only by hand", only a press does.
- When the person turns tidying off or takes the agreement back, a question that is out stops.
- What it said is stored and laid over every later look, also after a restart, so the same names and groups stand and nobody asks twice.
- A question without an answer is repeated after a quarter of an hour, then after twice as long each time. One that nobody could take because the plan had no room costs nothing, so room is looked for every quarter of an hour.
- The list says who sorted it. Until a plan has, it says in one sentence why none did. When a plan has sorted it before, that list stands, and only somebody who pressed hears why there is no new one.
- The page's number of threads and projects that are not sorted yet counts what no plan has placed, also what a question had no room for. That comes first in the next one.
- A row and a group keep the name that the person reads. A new thread whose title has that name goes there.

## Capabilities

### New Capabilities

### Modified Capabilities
- `found-workstreams`: when a plan is asked, what the list says meanwhile, and how its answer stays

## Impact

- `server/src/workstreams/found/planning.ts` decides when to ask and keeps the answer, `finder.ts` lays it over each look, and `store.ts` has a table for it
- `server/src/workstreams/found/last.ts` says what is new since the last answer, and knows rows and groups by the names that the person reads
- `server/src/index.ts` hands the picked plan to the finder, and `server/src/services/sorting-plan.ts` tells it when another one may sort or none any more
- The page shows all of this already
