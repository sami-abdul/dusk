## Context

Two readers find what an agent asks. The history reader reads the threads of this computer and keeps several open questions per thread. The connection to T3 reads linked machines, and this computer too where no history reader is there. Both parse with `parseClosingBlock` and word their cards in `closing-card.ts`. One closing block is one card, and each `Needs operator:` with its `Default:` is one point on it.

In this text a report is a message that ends with `RUNNING` and a real `Needs operator:` line. A wish is the same under `DONE`.

## Goals / Non-Goals

**Goals**
- Every real question becomes visible, whatever the state word above it.
- Reports that repeat each other stay one card.
- A question never leaves without an answer, except when a later message of the agent replaces a report, as decided for reports.

**Non-Goals**
- A linked thread still keeps one open question of the `NEEDS YOU` kind, and any words a person types there still count as the answer to that one.
- Questions in plain words without a closing block are another change, `plain-questions`. Section 12 says how the two meet.

## Decisions

### 1. One card per thread for reports
All reports of a thread have one fixed fingerprint, so every step that looks for a card finds the same one without comparing words. The newest report's points are the card's points. Its ID, first time, typed text and snooze stay. Rejected: one card for each point, because words change with every report, and then an hourly report leaves a card behind whenever two wordings are not recognised as one question.

### 2. What replaces a report
A later message with a `Needs operator:` line, whatever its state word, and every `NEEDS YOU`. A state word alone, without the line, says nothing about the points. That also holds when the person had opened the card again by hand and a newer report has gone on with it since. A `DONE` without it closes a report by the same rules as any question. A message that says "none" and only answers a question back from the person closes nothing. When a `NEEDS YOU`, a `DONE` or a `FAILED` asks a point of the report again, it takes over the card. Else the report's card closes.

A wish is taken over only by a message that names all its points, because nothing replaces it as a later report does.

A closed card says why. "Answered in T3" stands only where words of a person closed it. Whatever state word asked, a question that a later message of the agent took over or was done with says that the agent went on.

### 3. A wish is a question of its own
It has its own card, closes like any question, and a report does not replace it. A wish that asks the same again takes over the card of the one before. Wishes from before the first start with the rule for `DONE` are not shown, so the update brings no wave.

A wish that another card of the thread asks already gets no card while that one is on the list, and an answer there is one to both. When the other card goes without an answer, the wish gets a card. On a linked thread that happens whenever the agent stops for something else, because there the newest question it stopped for takes the place of the one before. Rejected: leaving such a wish out for good, because the question would then be on no list although the agent still names it.

A linked thread keeps its ten newest wishes, as many as the inbox shows of one thread. The oldest closes when another comes, unless the person opened it again. Rejected: no limit, because a schedule that ends with `DONE` and another number every hour would fill the inbox.

### 4. Two points are the same when nothing speaks against it
`repeats` compares the words that name something, without word endings and filler. Words that only ask, such as "pick" and "which", count as one. Numbers, names and quoted words of the newer point must stand in the older one. If each side has a word the other lacks, the two are not the same. In doubt a point is shown: a card too many costs a press, one too few costs an answer. Only the snooze uses a looser rule, because a wrong guess there delays a point and does not lose it.

A point that somebody dealt with hides a newer one only when it knows each thing that one names, by the last word of the thing. "Approve the production deploy" does not hide "Approve the production deploy rollback". Rejected: any further word shows it again, because a report words the same point anew every hour.

### 5. What the person dealt with stays away
Decided once, when a report or a wish is first filed. A point is left out when an older open card of the thread already asks it. It is also left out when the person answered it and the run that wrote the report cannot have read that very answer, by the run T3 names on each message. The card keeps such a point with the time of its answer, so the next report of that run leaves it out as well, and the first one that knew the answer shows it again. If the person marked a point done or hid it without an answer, it stays away for as long as every message with the line still names it. When the agent drops it and asks later, or names another default, it shows again.

A card that the person closed on the card stays closed, with its answer, and the next report gets a new one. A card that its thread closed opens again, and so does one that words typed in T3 closed, because those are only taken for an answer.

### 6. Alerts
A card under `RUNNING` alerts only for a sign-in or a grant, whatever priority a rule gives it. A new sign-in on a card that was already there alerts as well. The alert names the sign-in, also when another point stands first, because the agent waits for nothing else. Rejected: the sign-in as the heading of the card, because an answer quotes that heading. A card under `DONE` never alerts. A `NEEDS YOU` that takes over a report's card alerts like any other.

The first start with this version finds asks that earlier ones could not read, such as the list below an empty line, and they can be days old. They alert nobody. What an earlier version last read tells them from an ask that came while the app was off for the update, which is news. A card that was there and had yet to alert, such as at the end of the quiet hours, still does. Rejected: holding back only what stands under `RUNNING`, because the old lists under `NEEDS YOU` would then all alert at once.

A linked machine can have been away when the earlier version last read, and what its agents stopped for meanwhile is news. So of its asks only those stay silent that no earlier version could read.

### 7. The list below the line
Lines below an empty `Needs operator:`, or below one that ends with a colon and is followed by a list, are read up to `Default:`, a state word or a rule. The first line decides: numbers, bullets or plain lines are one point each. Lines that are indented further belong to the point above. Defaults are matched by number, else by order, and a single one counts for all. The number of a day, as in "24. December", stays a part of the text.

Ordinary text after an empty line below the points is no question. It goes with the point above it as its explanation, unless it speaks to the person or a `Default:` follows it.

### 8. A message that is read in other words than before
The new parser words some old messages differently. A card is the same card when it shows the same message with the same text, so an answered one stays closed and an open one gets its list, without a second card.

### 9. Words typed in T3
The agent did not stop for a report or a wish, so the person types about many other things there. Words that name exactly one open question are for that one. Words that name none, such as "yes", are for what the agent asked last, unless it stopped for an answer before that. A question with a sign-in among its points closes only by words that say the sign-in is done. That the agent goes on after a message closes no report and no wish. Rejected: any words close it, as with a question the agent stopped for, because "How far are you?" would then close a question nobody has seen.

### 10. An answer from the card
It goes out only while the agent still asks the points it is for in the same words, and it closes only the question it was sent for. It always quotes the question, because the agent has written more since. T3 sends only the end of a long thread. A default or an approval for a question before that part goes out when Dusk has followed the thread since then without a gap. The person's own words always go, because they stand for themselves.

### 11. The closing lines on the page
The page compares them with the card's decisions. It leaves them out only when every line stands in one of the decisions, word after word, or only counts or points, such as "Two things are yours:". One line that stands nowhere else keeps them all, as the agent wrote them. A closed card and one with a draft show them too. Rejected: leaving them out whenever the card shows decisions, because a line the server did not take as a question would be nowhere. Rejected: a mark from the server, because cards from before the update have none.

A list below `Default:` starts with its own numbers. Before, Markdown went on counting from the list above it.

### 12. A question in plain words on the same thread
Only the connection to T3 reads those. The agent stopped for such a question, so what it asks without stopping never stands in front of it, and both have a card. "Yes" typed in T3 is for the one it stopped for.

A report that asks something takes the question's place, because it says what is open now. A `DONE` with a wish takes only the place of a question from its own run. Rejected: of any question, as a `NEEDS YOU` does, because a schedule or another agent can lead to that `DONE`. The question would be gone without an answer, and the quiet wish would be all that is left. When a report or a wish asks what the question asked, the question's card goes on with it. Rejected: a new card, because it would lose the snooze, and the link in the alert would lead to a closed card.

### 13. A draft in a message that does not stop
A draft goes out from its card, so the card has to show the text the agent means. A message with a draft therefore waits for a yes of its own under every state word. It is never folded into the card of a report, nor hidden behind another question. A newer text to the same person in the same place takes the older one's place. A `DONE` that asks for the yes again without the text leaves the question to the card that has the text. Rejected: the rules for reports and wishes, because the card would then keep the older text, and a yes would send that one.

## Risks / Trade-offs

- An agent that rewords a point beyond recognition brings back one that was marked done. That costs a press.
- A "none" from a run that knew nothing of the report closes it. That is the decided rule for reports.
- A question in plain words that asks a point of the report before it again has a card of its own, so the point shows twice until the next report.
- The card of a thread with an hourly report keeps its first time, so it sorts as an old one.
- Where the card words a question differently from the agent, the closing lines show twice, in the message and as decisions. Nothing is missing then.
- A linked thread with more than ten open wishes closes the oldest without an answer. It stays in Closed.
