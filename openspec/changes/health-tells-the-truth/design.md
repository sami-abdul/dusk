## Context

Health is drawn from the stored health rows, the plans of the kit and the coverage notice. No row says anything about a machine, so a missing T3 leaves the page green. The page also has no notion of being out of touch with the server. A person without the kit gets no plans at all.

## Decisions

### T3 has a field of its own in the state

`snapshot.t3` says how T3 stands: `connected`, `connecting`, `offline` or `missing`, whether the T3 on this computer runs another profile, and every machine with its name, kind and state. `server/src/t3-host/machine-health.ts` makes it from the machines in Connections, with the state and the reason that `connector.ts` gives them there, so the two pages never disagree. It is not stored and not a health row: rows are made at each sync, which can be half a minute old, and the tidying and the alert cards read them.

- `connecting` lasts until the first check after a start is done. A missing T3 is said only after that.
- A machine is `silent` once it has had no connection for a minute. T3 that starts again, or a computer that wakes up, is quicker than that, so neither shows a fault for a few seconds.
- An offline machine carries the time it last answered, from its routes, which are checked every 15 seconds. The time of its last event would be wrong: a quiet machine sends none for hours.
- A machine that is online carries no time, so the state stays the same while nothing happens.
- T3 read through its history counts as connected, so nobody who reads it that way is told that it is missing. When it is a machine in Connections, that is a T3 that does not answer: its threads show, and none can be answered.

Rejected: health rows with ids such as `machine:<id>`. They have no place for the kind of the machine or for its status, and their time of the last check would change every 15 seconds for every open page.

### What counts

`t3Faults` in `packages/shared/src/sorting.ts` names what is wrong with T3: it is missing, it runs another profile, it does not answer on this computer, or a machine must be connected again. `getActionableHealthSummary` counts these beside the rows it counted before. It is the one source of the badge, the strip and the list. Another machine that is only offline is no fault: a laptop that sleeps is normal. Nor is one that can only be read, because a person can choose that when they pair it. The sentence on top names both.

The stored row about another profile stays for the alert cards, and Health does not list it a second time.

### Words live in one place in the web app

`web/src/components/health/health-words.ts` turns that summary into the list of what needs a look, one entry for each thing that counts: tone, picture, title, one line, one button. The page and the strip read it.

The rows keep their stored texts. `linked-accounts/intake.ts` and the tidying read those, so the plain words are made in the web app.

### When the page may say that everything works

Only when T3 is connected, the list is empty, the page is in touch with the server and the last check is recent. While T3 connects, the page says so. When there are machines and none answers, it says that no machine is connected.

When the live connection is lost, the page says from when its facts are, and shows nothing in green. Why Dusk does not answer is said by the line on top of every screen, so the page does not say it a second time. A short break puts nothing above a list that stands, so the page does not jump.

### Plans come from T3 itself

`GET /api/plans` lists every plan the T3 on this computer has, with the room left. The numbers come from `quotaFor` in `services/maintenance-plans.ts`, and the words from `components/tidying/plans.ts`, so Health and the tidying cards never say two things about one plan. A plan that is off in T3, or whose program is not on this computer, is left out. When T3 did not send the plans just now, the page says so and gives none of them a tick.

A plan that ran out does not count on the badge, and neither does one that is signed out from the start. T3 also lists a program that the person never signed in to, and a count that never goes away means nothing. A plan that was signed in before and is not any more counts, because `card-words-and-actions` raises an alert for it.

### Tools

The rows come from `GET /api/connectors/setup`, like the list in Settings. The page asks for tools and plans once it opens, and again after every check. What stands below the machines waits for both answers, for a second and a half at most, so nothing on the page moves.

WhatsApp is read by the server on its own. When the chats cannot be read, the server adds one health row, so the badge counts it too.

### The host row

Memory in use, as `server/src/adapters/memory.ts` counts it, and what to do when it is short. No load numbers, and not how long the computer has been running: beside "runs on Studio" that reads as the time Dusk runs, and nobody acts on it. The page names the computer as the list of machines does. It is the last line of the page. The rows that the operator's own kit adds stand in a closed part above it, because a person without the kit has none.

## Risks

- `sync.ts`, `t3-host/routes.ts` and `App.tsx` are shared with other open work, so each gets a few lines and no more.
- The texts of the old page are pinned in `pr12-r1-web-hardening`, `slice4-frontend`, `scripts/e2e-smoke.mjs`, `scripts/capture-screens.mjs` and `scripts/lib/synthetic-app.mjs`. Each changes with the page, and none is loosened.
- The page gets a new layout, so a picture goes to the maintainer before the merge.
