## Context

`currentStep` in the API and in the database is a number, and until now it was also the screen's place. The order changes for people who may be in the middle of setup, and a window of an earlier build may be open while Dusk is updated. Such a window goes on in its own order and saves its own numbers.

## Decisions

- **A screen's number is its name, not its place.** The numbers that builds have saved so far stay: 1 sample, 2 T3, 4 plan, 5 tools, 6 alerts. The new screen gets 7, and no number is ever given to another screen. The place comes from the order alone. So nothing in the database has to be converted, and a number means the same screen whoever saved it. Rejected: a one-time conversion of the saved number, since a window that is still open would save an old number after it. Rejected: the screen's name as a new field beside the number, since both would have to be kept in step for the same result.
- **Number 3, the screen of threads, opens the plan.** It stood before the plan, so whoever was there has not answered that yet.
- **The number 6 opens the alerts, also for somebody who has not seen the new screen.** It is where they were, and the new screen is one press back.
- **The first pull request changes the order only.** The screen of threads stays as it is in its new place until the server can name the work.
- **The step is made of the parts of the Workstreams page.** The menu, the field for a name, the one for a context, and what reads and changes the list are the same files, so the step and the page say and do the same. Rejected: smaller parts for setup alone, which would drift apart from the page.
- **Each row has a cross beside its dots.** It opens the same menu at the reasons to dismiss. Setup is where a person first sees rows that are out of date or there twice, and behind the dots each of them would take two presses more. Rejected: a cross that dismisses at once, since the reason decides what happens to the work of that row.
- **A newer list waits while a menu is open or something is typed, and shows right after.** Nothing moves under a finger or a caret.
- **Leaving the step saves what is typed first and waits for a change on its way, at most 4 seconds.** A change that was refused keeps the person on the step, with the reason. Rejected: going on at once, since nobody would see that the change was refused.
- **On a small phone the sentence of the plan step comes after the plans.** It stays at the bottom of a larger one, and its height is measured, since it takes 5 to 12 lines. Rejected: smaller letters or a sentence that folds, since it says what the person agrees to.

## Risks

- While the first pull request is on main without the step, setup shows the threads after the tools. It says nothing untrue there.
- An earlier build that opens a database with the number 7 shows its last screen. The plan was answered by then.
