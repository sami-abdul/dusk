## Context

Two readers find what an agent asks. The history reader reads the threads of this computer. It filed a card for every closing block that asked for something, up to ten for each thread, and of more than ten the oldest stayed. In a busy thread those were days old and long settled. The newest question closed within a minute, before anybody saw it, and ten open questions about one matter kept any answer typed in T3 from closing one of them. The connection to T3 reads linked machines, and this computer too where no history reader is there. It had one open question for each thread, the newest. Both parse with `parseClosingBlock` and word their cards in `closing-card.ts`. One closing block is one card, and each `Needs operator:` with its `Default:` is one point on it.

In this text a report is a message that ends with `RUNNING` and a real `Needs operator:` line. A wish is the same under `DONE`. Both are asked in passing. The agent stops for a question under `NEEDS YOU`, and under `FAILED` when a point stands there.

## Goals / Non-Goals

**Goals**
- Every real question becomes visible, whatever the state word above it.
- The newest question of a conversation is always on the list, and those before it are not in its way.
- Reports that repeat each other stay one card.
- A question leaves the list only with an answer, or when its agent asks something newer. The card says which, and one press brings it back.

**Non-Goals**
- What a text means is for the plan to read. `answers-read-at-once` has it read the person's words, and another change is to have it read what agents ask. The one rule on wording that comes with this is for "nothing new", in section 14. So without a plan any words typed in T3 still close a question that asks one thing.
- Questions in plain words without a closing block are another change, `plain-questions`. Section 12 says how the two meet.

## Decisions

### 1. A conversation has one question, and beside it one asked in passing
The newest question that the agent stopped for takes the place of every older one of its thread, and of what the agent asked in passing before it. Beside it stands at most one card for what the agent has asked in passing since. The newest such message takes the place of the one before, whichever of the two words it has, and never that of a question the agent stopped for. So a conversation shows two cards at most, besides those of section 3.

Both readers follow this, each in its own loop, because they read different things. One set of tests runs on both.

The limit of ten goes. With it go its order, the step that opened a card again once there was room, and the line that said how many were left out.

Rejected: the limit with the newest first. The person would still face ten cards about one matter. Rejected: closing an older question only when the newer one asks the same. An agent words it anew each time, and what it has settled by itself would stay. Rejected: a report that takes the place of a `NEEDS YOU`. The quiet wish of a scheduled run would then hide what an agent stands still for.

### 2. A card goes on or closes
All that a thread asks in passing has one fixed fingerprint, so every step that looks for the card finds the same one without comparing words. The points of the newest message are the points of the card. The card goes on, with its ID, first time, typed text and snooze, when the newer message still speaks of the same thing. A question that the agent stops for takes that card over when it asks one of its points again.

Otherwise the older card closes and the newer question has a card of its own. The reason is "the agent asked again, on a newer card", at the time of the newer question. The card keeps its message and its points, so that whoever weighs the words of a thread later finds them. Recent activity has one line for each thread and each read, with Undo, and nothing rings. A newer message can show nothing, because the person dealt with all of it already. Then the older card closes with "the agent went on", and there is no line.

"none" closes a report, because each report says all that is open. When it only answers a question back from the person, it closes nothing. A wish stays until a `DONE` of its own run leaves it out, because a schedule in the same thread ends with "none" every hour. A state word alone, without the line, says nothing about the points.

Rejected: one card for each point, because words change with every report, and then an hourly report leaves a card behind whenever two wordings are not recognised as one question. Rejected: a fingerprint made of the words, because the card would ring again with each new wording.

"Answered in T3" stands only where words of a person closed a card. Whatever state word asked, a question that a later message of the agent was done with says that the agent went on.

Wishes from before the first start with the rule for `DONE` are not shown, so the update brings no wave.

### 3. What stays beside a newer question
- **A card that the person opened again.** When the agent stops once more for all of its points, in whatever words, the card goes on with that question, so nothing stands twice. When only some of them are asked again both cards stay, because the person opened the card for all of them. No report that asks something closes it: the report goes on with it, or gets a card of its own.
- **A card in Later.** Once its time is over, only a question from after that takes its place.
- **A card with a point that the person moved to another day**, by the rules of `answers-read-at-once`. It goes once the agent stops for all that is open there. A report names what is open every hour, so it takes nothing from that card, and gets one of its own only for what it asks besides. Rejected: a report that goes on with that card, because the point would be back under today with the next hour.
- **A draft that waits for a yes.** Section 13 says what takes its place.
- **What T3 itself asks, and a failed run without a point.** Such a failure takes only the place of another one.
- **A question in plain words**, by the rules of section 12.
- **Any question, while the newer one shows no card**: the person had dismissed the same words or has them in Later, or a rule of theirs hides them. The agent would wait otherwise, and nothing on the list would say so. This holds on this computer. Over the link the older question still gives way.

A question takes the place only of what was asked before it. When the newest message is deleted in T3 its card closes, and the question that had given way to it stays closed. Its line in Recent activity brings it back.

A point asked in passing that one of these cards or the open question asks already gets no card of its own, and an answer there is one to both. The passing card before it closes all the same.

On a linked thread three things stay as they were. A newer question takes the place of a card in Later too, of a draft that the agent stopped for, and of a failed run without a point.

### 4. Two points are the same when nothing speaks against it
`repeats` compares the words that name something, without word endings and filler. Words that only ask, such as "pick" and "which", count as one. Numbers, names and quoted words of the newer point must stand in the older one. If each side has a word the other lacks, the two are not the same. In doubt a point is shown: a card too many costs a press, one too few costs an answer. Only the snooze uses a looser rule, because a wrong guess there delays a point and does not lose it.

A point that somebody dealt with hides a newer one only when it knows each thing that one names, by the last word of the thing. "Approve the production deploy" does not hide "Approve the production deploy rollback". Rejected: any further word shows it again, because a report words the same point anew every hour.

### 5. What the person dealt with stays away
Decided once, when a report or a wish is first filed. A point is left out when another open card of the thread already asks it. It is also dealt with when the person answered it and the run that wrote the report cannot have read that very answer, by the run T3 names on each message. When the answer was read for this report too, the point stays on the card as answered, as with a question that the agent stops for, and it is open again when the agent never gets the answer. Otherwise the point is left out, and the card keeps it with the time of its answer, so the next report of that run leaves it out as well. The first report that knew the answer shows it again. If the person marked a point done or hid it without an answer, it stays away for as long as every message with the line still names it. When the agent drops it and asks later, or names another default, it shows again.

A card that the person closed on the card stays closed, with its answer, and the next report gets a new one. A card that its thread closed opens again when a report asks the same, and so does one that words typed in T3 closed, because those are only taken for an answer.

A card that a plan closed, by the rules of `plan-reads-the-asks`, stays closed however often its message is read again, also when the note says that the agent asked again on a newer card. The next report that asks the same shows it again until the plan has read that one too. Rejected: keeping it away, because the plan has not read those words yet, and in doubt a point is shown.

The day that a plan read for a point goes on with the point to the next report, until the plan has read that one. It does so only where the report says it in the same words on the same day, because "tomorrow" moves on, or where another message said it. A day that the person took back stays known as that. Rejected: leaving each report without a day until it is read, because a point for Thursday would then stand under today for some time after every report.

### 6. Alerts
As it comes, a card under `RUNNING` alerts only for a sign-in or a grant, whatever priority a rule gives it. A new sign-in on a card that was already there alerts as well. The alert names the sign-in, also when another point stands first, because the agent waits for nothing else. Rejected: the sign-in as the heading of the card, because an answer quotes that heading. A card under `DONE` is silent as it comes. A `NEEDS YOU` that takes over a report's card alerts like any other.

On the day that such a question names it alerts once, by the rules of `alert-on-its-day`. The other points of a report did not alert, so they say nothing then either, and the alert names what has come to its day. What comes in the evening for 08:00 tomorrow is too late for that, so it alerts as it comes. What comes on its own day stays silent. Rejected: silence on that day too, because a person who sees "by Tuesday" on Friday counts on hearing of it. A report with a sign-in alerts for that at once, and like any card that asks for something now it does not alert again. A day from before the update stays silent when only the update found the question.

The first start with this version finds asks that earlier ones could not read, such as the list below an empty line, and they can be days old. They alert nobody. What an earlier version last read tells them from an ask that came while the app was off for the update, which is news. A card that was there and had yet to alert, such as at the end of the quiet hours, still does. Rejected: holding back only what stands under `RUNNING`, because the old lists under `NEEDS YOU` would then all alert at once.

A linked machine can have been away when the earlier version last read, and what its agents stopped for meanwhile is news. So of its asks only those stay silent that no earlier version could read.

### 7. The list below the line
Lines below an empty `Needs operator:`, or below one that ends with a colon and is followed by a list, are read up to `Default:`, a state word or a rule. The first line decides: numbers, bullets or plain lines are one point each. Lines that are indented further belong to the point above. Defaults are matched by number, else by order, and a single one counts for all. The number of a day, as in "24. December", stays a part of the text.

Ordinary text after an empty line below the points is no question. It goes with the point above it as its explanation, unless it speaks to the person or a `Default:` follows it.

### 8. A message that is read in other words than before
The new parser words some old messages differently. A card is the same card when it shows the same message with the same text, so an answered one stays closed and an open one gets its list, without a second card.

An earlier version can have left a question of the message out, and then nobody has seen it. A closed card is the end of its message only when it showed every question, by the words of each. Otherwise it is filed anew, and a point keeps its answer and its day where it is surely the same one. What the person dismissed stays away. Over the link a card with an answer stays closed too, because the answer ended the ask there. Rejected: the number of points as the sign, because one point can have become two that the person has read as one.

Two messages of a thread can ask the same words. The older card is the card of the newer one only where nothing of its own message is left to show, so an open card does not go away beside an older one.

### 9. Words typed in T3
With `answers-read-at-once` a plan reads for each open question of a thread what the words settle there. This section says which question they are for, and what holds while no plan can read them.

The agent did not stop for a report or a wish, and the person types about many other things there. What it asked in passing therefore takes only words that are all about it. The same holds for a card that the person opened again beside the newest question. Any other words are for the question that the agent stopped for, and `Merge 12` closes it. A plan that reads a "yes" for the report hears of the question that waited beside it. Lines with numbers are for what the agent asked last when that has those numbers, so "1. green" and "2. the large one" answer the report, and the question beside it waits. Where no such question waits, words that name nothing, such as "yes", are for what the agent asked last. A question with a sign-in among its points closes only by words that say the sign-in is done. That the agent goes on after a message closes no report and no wish. Rejected: any words close it, as with a question the agent stopped for, because "How far are you?" would then close a question nobody has seen.

### 10. An answer from the card
It goes out only while the agent still asks the points it is for in the same words, and it closes only the question it was sent for. It always quotes the question, because the agent has written more since. T3 sends only the end of a long thread. A default or an approval for a question before that part goes out when Dusk has followed the thread since then without a gap. The person's own words always go, because they stand for themselves.

Words typed in T3 that closed an older card stay for that card alone at every later reading. Otherwise they would close the newest question too, as soon as the older one is out of the way.

### 11. The closing lines on the page
The page compares them with the card's decisions. It leaves them out only when every line stands in one of the decisions, word after word, or only counts or points, such as "Two things are yours:". One line that stands nowhere else keeps them all, as the agent wrote them. A closed card and one with a draft show them too. Rejected: leaving them out whenever the card shows decisions, because a line the server did not take as a question would be nowhere. Rejected: a mark from the server, because cards from before the update have none.

A list below `Default:` starts with its own numbers. Before, Markdown went on counting from the list above it.

### 12. A question in plain words on the same thread
Only the connection to T3 reads those. The agent stopped for such a question, so what it asks without stopping never stands in front of it, and both have a card. The question takes the card of a report only when it asks every point there, or the others would be gone. "Yes" typed in T3 is for the one it stopped for.

A report that asks something takes the question's place, because it says what is open now. A `DONE` with a wish takes only the place of a question from its own run. Rejected: of any question, as a `NEEDS YOU` does, because a schedule or another agent can lead to that `DONE`. The question would be gone without an answer, and the quiet wish would be all that is left. When a report or a wish asks what the question asked, the question's card goes on with it. Rejected: a new card, because it would lose the snooze, and the link in the alert would lead to a closed card.

### 13. A draft in a message that does not stop
A draft goes out from its card, so the card has to show the text the agent means. A message with a draft therefore waits for a yes of its own under every state word. It is never folded into the card of a report, nor hidden behind another question. A newer text to the same person in the same place takes the older one's place. A `DONE` that asks for the yes again without the text leaves the question to the card that has the text. Rejected: the rules for reports and wishes, because the card would then keep the older text, and a yes would send that one.

### 14. "Nothing new"
A need that begins with "nothing new", "nothing beyond" or "nothing for this" asks for nothing, and says that something from before still waits. So it closes nothing under any state word, and makes no card under `RUNNING` and `DONE`. An agent that stops with it waits all the same, so it is a question of its own while nothing from before it waits, and the next one takes its place. Rejected: no card in that case either, because the agent would stand still and nothing would say so. A failed run with these words has its own card, as one that asks for nothing. "Nothing new from the printer, shall I call them?" is a question. "nothing else" and "nothing more" stay a plain none under `RUNNING` and `DONE`.

### 15. The update from the limit of ten
When the server first starts with this version, it opens of each thread the newest question that the limit had put away, unless the thread has asked something since. The others count as asked again, at the time of the question after them. The first read then weighs what opened like any other question, so one that was answered in T3 closes with that, and what opened takes the place of the older ones that were open until then. No alert tells of it. Recent activity has a line only for those that a person could see until now.

When more than 500 messages came after a question, its message is not read any more. Of such cards, too, only the newest waits.

### 16. Tests that had more than one question in a thread
The tests of the limit went with it: its order, its reopening, and what the page said about it. Others need several cards side by side. The scenarios of `done-closes-what-it-answers` had three questions from three messages of one thread. Where the person answers on the cards, these are three points of one card now. Where the person types in T3, a question stands beside drafts that wait. Where a question had been left open by a `DONE`, the person opened it again. In `pr12-r1-t3-and-decisions.test.ts` older questions stand beside the newest one because the person opened them again. The same goes for `decision-words`, `t3-backend-pr11` and the last test of `qa-polish-final`, where all others keep only the newest of three. In `linked-machine-threads` and `long-texts` the older question is gone from the list, and in `one-kind-of-card` it is a failed run that asks nothing.

`answers-read-at-once` was built while a thread could have several questions. In its `asked-again-unread` the older of two has a point moved to another day, and the plan already reads the person's words when the agent asks for more.

## Risks / Trade-offs

- An agent that rewords a point beyond recognition brings back one that was marked done. That costs a press.
- A "none" from a run that knew nothing of the report closes it. That is the decided rule for reports.
- An agent that asks two things in two messages, and means both, shows only the second. The first has its line in Recent activity. An agent that lists both in one message has both on one card.
- A thread that asks something else every hour has a line in Recent activity for each hour.
- While no plan can read, any words typed in T3 close a question that asks one thing, also "I signed in to Copper" when the newest question is about Paper.
- Words that the person types in the seconds before the agent asks the same and more can arrive together with that newer question. No plan reads them for the older one then, and its point shows as open until the agent has the words.
- An answer that Dusk on another computer sends for a point settles nothing here when an older question of the thread had that point too, although that question is off the list. Nobody can tell which of the two it was sent for. The card goes once the agent goes on.
- A question in plain words that asks a point of the report before it again has a card of its own, so the point shows twice until the next report.
- The card of a thread with an hourly report keeps its first time, so it sorts as an old one.
- Where the card words a question differently from the agent, the closing lines show twice, in the message and as decisions. Nothing is missing then.
- A card that goes on keeps no trace of a point that the newer message left out.
