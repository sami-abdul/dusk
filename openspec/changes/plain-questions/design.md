## Context

A paired machine's threads come in over T3's own connection. `asks.ts` keeps what each thread waits on, `aggregator.ts` decides that from what T3 sent, and `linked-cards.ts` files a card for it. An ask is a request of T3's own, a message with closing lines or a failed run.

## Goals

- Agents that never heard of Dusk get cards for their questions, with no switch and no setup.
- As few cards as possible that ask nothing. A person who is called for nothing twice stops looking.
- No change for agents that write the closing lines.

## Decisions

**The rule reads one message and nothing else.** `readPlainAsk(text)` returns what is asked and whether it is an offer, or null. Everything about the thread, such as whether the agent stopped, is decided where the other asks are decided. So the rule can be held against a list of real endings.

**What a sentence wants decides, not its question mark or its place.** The first version looked for a question mark in the last paragraph. Held against 184 last messages that Claude and Codex wrote on made-up tasks, it found 35 of the 68 that ask: three in four ask without a question mark, and one in five asks in the middle, with a list or reasons after it. So each sentence is read for what it wants: an answer, a yes, something the agent lacks, or a go-ahead it waits for. Code, quotes, links and tables are left out, because their words are not the agent's to the person. The agent itself has to need, wait or go on, so "the form needs your name" is a report about a form.

**Whether the work is done separates an ask from an offer.** "Tell me and I'll add it" is both. A message says at its start whether the asked work is done: "I haven't changed anything yet", or "Fixed." The rule reads that and takes the same words for an ask or for an offer.

**A "no" is read for what it denies.** "No action needed from you" and "I don't need anything else from you except the API key" begin alike, and only the second one waits. So what a sentence denies is taken out first, and what is left is read for a need: an exception stays, and so does "There is no decision from you yet", which says that one is missing. The tests hold whole families of such sentences, because a repair for one of them broke its neighbour more than once.

**A question that the message answers itself is no question.** Agents write "Why did I move it? Because the old place ran twice." and "Can I delete it? Yes, nothing reads it." They also ask in the words of their reader: "What do you need to do? Restart the app once." Only the person can answer "Should I delete it?", so for such a question only a plain yes or no after it is an answer. "It is still used by the nightly job." is a reason, "Yes: I do it today. No: I leave it." are choices, and "No need to reply before Monday." says that there is no hurry.

**What is past is told apart from what is open.** "I still don't have everything I need from you" waits, and "I now have everything I need" does not. "I haven't sent it before you confirm the address" waits, and "I didn't notice it before you pointed it out" does not. The words that make the difference say whether something is still missing, not decided or not begun.

**The numbers.** The rule was tuned on one half of the 184 and then counted once on the other, unread half: 22 of 23 asks, 2 of 16 offers taken for asks, none of 29 reports, among the messages whose reading is not in doubt. A part of the list is in the tests.

**No model reads the messages.** The rule reaches what was aimed for, and a model would need a plan before the first card could come. What the rule misses is mostly a sentence that never asks.

**An offer is a card, and a quiet one.** "Want me to add tests as well?" is the most common end of a finished run. It is a question to the person, so it is on the list. The agent is done without the answer, so it gets the low priority, which never alerts.

**The newest question since the person last wrote stands, whatever the agent does after it.** An agent that asks in plain words says nowhere when that is over. It also goes on without the person: a test in the background ends, a helper sends its result, a schedule starts, another agent writes. The first version closed the question with the agent's next message, and each of these lost it. Now the search goes back from the newest message, and ends at a message of the person or at closing lines that ask for something. Of what it finds before that end, the newest question has the card. An offer never takes the place of a question.

**Asking back leaves the question open.** "Should I publish it?", "What does it cost?", "Five euros a month." Nobody has said yet whether to publish it. A version before this closed the card with the agent's reply, because the reply can also end the matter. But then only the person's memory holds the question. So the card stays, without another alert, until the person answers it or puts it away. One card too many costs less than a question that is lost.

**A `DONE` closes only what its own run asked.** A question with closing lines has that rule already, and `settles` decides it for both. The first version took any `DONE` for the end of all before it. But a schedule, a helper or another agent leads to a `DONE` too, and that says nothing to a question from an earlier run. A `DONE` from before the machine was connected still closes, so an old thread brings no question that its agent has long passed over. For this the first connection counts, because what was asked while T3 had signed Dusk out must not be lost.

**`RUNNING` ends nothing, and neither does a failure that needs nothing.** `RUNNING` says only that the agent goes on. A `Needs operator:` line under it makes no card today, so closing the question would leave the person with nothing. `FAILED` with nothing needed tells of its own run, and the question from before that is as open as it was. Once such lines have a card because they ask for something, they take the question's place like the other closing lines: `takesOver` asks the same function that opens the card.

**An answer to one card is no answer to the other.** A question and a failed run of the same thread can both have a card. "Try again" on the failed run says nothing to the question, so that stays. Words that the person writes in T3 count for both, because nothing there says which one they are for.

**What the person opens again stays.** The card of a question that somebody put away and opened again closes only with what they write from then on. Nothing puts it behind another ask, and a newer question gets a card of its own next to it.

**By when it was begun.** T3 can touch an old message again, which changes when it was last updated. It does not change when the agent began it.

**The last message of a run counts whole, any other only when it is surely for the person.** An agent that asks and then writes one more line in the same run still asked. But agents also talk to themselves while they work: "I need the log first", "How far is the build?" So a message that the agent went on after counts only when its question speaks to the person, or when it says that it waits for them. The same holds for the last message of a run that failed or was stopped, because the agent did not choose to end there. Of 1,723 notes that agents wrote in the middle of runs on this project, the rule takes none for an ask, and it finds 50 of the 63 real asks. A run the person took back asks nothing.

**What an agent asks another agent is not for the person.** When another agent's message began the run, the question goes back to that agent. When the person wrote into the same run, it can be for them.

**A schedule is not the person.** T3 names the person who made the schedule as the one who wrote its prompt. Dusk took that for an answer, which closed every kind of card of that thread. The prompt carries the ID of its task, so it no longer counts.

**A run is over once its last message is here.** T3 says so in its list and in the thread's own stream, and the two do not wait for each other. When the list is first, the newest message that Dusk holds is one from the middle of the run, such as "Is the build through?" It would alert a second before the answer to it arrives. So a question counts only when the thread itself has said that the run is over, or has been read since. Dusk keeps that for each run, because the next one can begin before the last one is read.

**A run that T3 stops naming is over.** A read holds every run that goes on, and of the others only the newest and the last that stands. When the connection breaks during a run and more runs follow, T3 never says how that one ended. It would count as at work for good, and the person's message in it as unheard, so no question of that thread could make a card. So a read that leaves out a run which went on before says that it is over.

**What the agent has not heard yet.** A message that the person wrote while the agent worked waits until the run is over. The question at the end of that run may be answered by it, so there is no card until the agent has read the message and stopped again.

**Put away and closed are two things.** While T3 asks something itself in the thread, or closing lines have a card, the question has none: one card for one stop. The same holds for the card of a failed run that asked the question itself. It closes with a note of its own, `behind_another_ask`, and opens again by itself, without a second alert, when nothing else waits there. An approval says nothing to a question. The answer to one of T3's forms does: agents write what they want to know and then ask it with the form. So it closes the text before the form, and a form that T3 took away without an answer closes nothing.

What stands in front is the other card, not what it asks. When the person puts that card away, or a rule of theirs hides it, T3 still waits for an answer to it, but nothing of the thread is on the list any more. So then the question has its turn. A version before this went by what was asked, and the question was lost with a card that the person was done with. It is the same for closing lines and a failed run behind an approval, and for a question whose own run failed.

An ask without a card is in front of nothing either. Closing lines that were answered can look open again for a moment: while a question back is on its way to T3, and T3 no longer sends the answer to those lines. Only the store of asks knows then that they are dealt with, so it decides.

One that was just answered here is the exception. That answer is also for the question that waited behind it. But T3 needs a moment to show the answer, and the question would come up in between and alert. So until then the answered ask still counts as in front of that question. One that has a card of its own, or that the agent asked after the answer went out, has nothing in front of it. A form of T3 that was answered here stays in front in the same way, also of closing lines, until T3 says how it ended.

A question that waits is stored like any other ask. Its turn can come after days, when T3 has long stopped sending its message.

**A run that fails later has its card next to the question.** A schedule, a helper or a test in the background can begin a run in a thread that waits for an answer, and that run can fail. A version before this showed the question alone. That hid a failure which Dusk reported before it knew such questions, and it kept hiding it after the person had put the question away. After a start the failed run had a card all the same, because T3's list comes before the messages. These are two stops, so both have a card, and one message of the person closes both. An offer waits as long as the failure is the last word of the thread, because its agent is done. That stays so when the person puts the failed run away: the work that the offer adds to is the work that failed.

**A kind of its own.** The ask store calls such an ask `plain`. A Dusk from before this change that reads one finds no closing lines in its message and closes it.

**Off where the kit is.** The kit tells agents never to end with a question unless they mean it, and to write the lines when they do. Its folder is what says that it is there. Dusk notes when it last saw the folder. Only once it has been gone for ten minutes do questions count, and only those asked since it was last there, so an update that moves the folder brings no flood. A question that is on the list when the folder appears stays there: the person has not answered it.

**One alert for a machine that is back.** After a week away, a machine can bring sixty questions at once. All of them get a card, and one alert says how many there are. It goes out when all threads are read, or half a minute after the first card. The card of a form waits a moment for its words, and the alert waits with it. What is asked after the machine sent its list alerts by itself. The cards count as alerted only once that alert has reached a browser. From the moment each of them has its card, Dusk keeps in its database that they belong together, so a restart in that half minute, quiet hours, a push service that refuses or a later restart make no more than one alert out of them either, and no card is left out because another one of them closed. After a start, the cards that no alert told of yet wait for the rest of what their machine brings, half a minute at most. A card that is snoozed, or put away while T3 asks something in its thread, still belongs to the group when it comes back. When only one card is left, it alerts with its own words. A browser that signed up after some of them hears of the group too. The other way is worse: the most urgent card is often the oldest, and with it alone deciding, the newer browser would hear of none.

**When the machine was first connected decides which questions are too old.** Pairing a machine again sets the time from which asks alert. It must not hide what its agents asked while T3 had signed Dusk out, so the first time is kept next to it.

## Risks

- A question that the agent settled by itself stays on the list until the person writes there or puts it away. Losing one is worse, and tidying clears such cards.
- A question in plain words after closing lines that still wait has no card of its own. The thread has one already, whose conversation shows it. Mostly it is the same question once more, in other words. When the person answers that card, the later question counts as dealt with. When they put it away, the question comes up.
- T3 sends the messages of the 75 newest steps of a thread and a few from before them. A question that was asked while Dusk was away, with more steps than that after it in later runs, is not among them, and Dusk never sees it. It is the same with closing lines. One that Dusk has seen stays on the list.
- Languages: the question mark counts in all of them. Asks without one are known in English, German, Spanish, French, Japanese, Arabic and Hindi, with fewer ways of asking than in English.
- An offer whose message does not say that the work is done looks like an ask, so it alerts.
