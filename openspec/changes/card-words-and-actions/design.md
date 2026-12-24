## Context

"The agent" below stands for its name: Claude, Codex, Gemini and so on. "Dusk" is the product name from `brand.ts`.

## The table

| Card | First line | Offers | What it does | What the person sees afterwards |
|---|---|---|---|---|
| **Question with a default** | The question. Under it "Agent will: ..." and the time the agent named, in the person's own time. If it cannot be undone: "Agent will, once you approve: ..." | **Take default** | Sends the default to the agent at once | "Sent". The card is in Closed with the question and the answer |
| | | **Approve**, in place of Take default when it cannot be undone | Shows the words. Send posts them | The same |
| | | **Something else** | Opens a field. Send posts the words typed there | The same |
| | | **Not now** | Send tells the agent to wait | The card stays open and says "You said not now", also when the agent finishes its other work |
| **Yes or no, and the agent waits** (`Default: wait` or `none`) | The question. Under it "The agent waits for your answer", with its reason if it gave one | **Approve**, **Answer**, **Not now** | Approve shows the words, Send posts them. The word "wait" is never sent as an answer | As above |
| **Open question** | The same | **Answer**, **Not now**. No Approve, because a yes answers nothing | As above | As above |
| **Several questions** | The first one still open, and how many there are | The same per question. **Take all defaults** only when every default can be undone | One message with all answers | Answered ones show the answer. The card closes with the last one |
| **Approval** (T3) | What the agent wants to run | **Allow**, **Deny** | T3's own answer | Closed when T3 has it. Made in `one-kind-of-card` |
| **Failed run** | What the agent needs to go on, or "The run stopped" with the reason when it asks nothing. Small above it: "Failed run" | As the question it asks. The reply box says that a reply starts the agent again | Posts to the same thread | As a question. One turn makes one card, also when the run failed and the agent asked |
| **Draft to send** | "Send this to Dana Reyes on WhatsApp" | **Copy** | Puts the text on the clipboard. Nothing is sent | "Copied" |
| | | slide **I sent it** | Tells the agent that it was sent, with the words when they were changed | Closed: "You sent this to Dana Reyes" |
| | | **Ask for a change** (reply box) | Posts the wish to the agent | The card waits for the new draft |
| **Sign-in an agent needs** | The step, such as "Sign in to the payments dashboard" | **I did it** | Send tells the agent that the step is done | Closed, with what was told |
| | | **Answer**, **Not now** | As a question | As a question |
| **Signed-out plan** | "Sign in to Gemini again". Under it that agents cannot use this plan until then. In the head since when | A link to T3's own page for it, when the web address of T3 is known. Else the card says where that is in T3 | Opens that page | The card stays until the plan works again, then closes by itself and says so |
| | | **Check again** | Reads the state now | "No change yet", with the time of that look, or the card closes |
| **Account that stopped** | "Connect GitHub again", "Linear does not accept the key" or "Nothing new from Linear for a while". Under it what does not arrive | **Connect again** when it refused | Opens the row of that tool in Settings | As a signed-out plan |
| | | **Check again** when it only does not answer | As above | As above |
| **Machine that has to be connected again** | "Connect Studio again" | **Connect it again** | Opens Connections | The card is gone once it is connected |
| **Something Dusk reads does not answer** | "T3's history could not be read". Under it what may be missing | **Check again** | As above | As a signed-out plan |
| **Tidying has no plan** | "Pick a plan for tidying" | **Pick a plan** | Opens that setting | Closes when one is picked, or with Done when the person wants no tidying |
| **Pull request of an agent** | As a question | As a question, and a link **Open on GitHub** | | As a question |
| **GitHub or tracker item from an account** | Who wants what: "Priya Nair asks for your review: ..." | **Open on GitHub** | Opens it there | Closes by itself when it is done there |
| **Tracker items due** | "5 items due in Linear, 1 late" | per item **Tomorrow**, **Close** | After 5 seconds, changes it in the tracker. Until then **Undo** takes it back and nothing reaches the tracker | The row stays in its place: "Closed in Linear", "Moved to tomorrow", or that it failed, with **Try again** |
| **Message** | Who wrote, and the words | **Reply in Comms** | Opens the conversation | Closes when it is answered |
| **Agent finished** | | | An agent that finished makes no card | A card it finished shows the question and the answer in Closed |

In the head of a card:

| Action | On which cards | What it does | What the person sees |
|---|---|---|---|
| **Done** | all but alerts. The card about tidying has it, and so has an alert that says only that nothing new came | Moves the card to Closed. Sends nothing | On an agent's card: "The agent was not told." Undo |
| **Snooze** | all but the card of a machine, which is not stored | Moves it to Later until the time picked | The time it comes back. Undo |
| **Priority** | all but alerts | Changes this card. A switch, off by default: "Also later cards from ..." with the name of the thread or person | The new place in the list |
| **Hide** | all but alerts | Hides this one card. "Hide later ones too" is a second step that says in words what the rule hides | In Closed. A card hidden by a rule names it, with **Remove rule** and **Show this card** |
| **Link** | cards that have one | "Open in T3", "Open on GitHub", "Open in Linear" | |

The reply box is on a card only when an agent is there to read it.

## Decisions

- **One file holds the table.** `cardFace(card)` in the web app gives the kind's name, who asks, the link's name and what is offered. The head, the rows, the dock and the keys ask it. A test walks through every kind. Rejected: a condition in each part, which is how the kinds came apart.
- **Reading a deadline.** Every time in the ask and in the default counts, except one that is part of what the agent asks about. So the reader looks at what each sentence of the ask does. A question about the time itself, the past or a wish ("Did Dana pay by Friday?") gives nothing. Any other question ("Restart it now?", "Is the plan OK by 22:00?") gives only a time after "by", "before", "due" or "no later than", and only when the default names none. A request, and any other sentence, keeps its time. A default that agrees takes the time in the question, so "Deploy at 22:00?" with "yes" is due at 22:00. When the ask and the default both say when, the earlier one counts. Rejected: a score over both lines, because any time in the question could win. Rejected after the second review: a list of the wordings that may hold a deadline, because every wording it missed lost one.
- **Zone.** A time without a zone is read in the person's zone, the one saved with quiet hours, else the server's own, with the offset it has at the moment of the deadline. Rejected: Pakistan's for everybody, and one offset for the day of the question, which is an hour off when the clocks change before the deadline.
- **A time with a zone keeps it.** Offsets count in the forms people and programs write ("+08", "GMT+1", "UTC-3:30"), and so do the names of places ("Europe/Berlin", "US/Eastern") and short names ("PKT", "ET"). In small letters "est", "ist" and "et" are words, so they count only right after "pm". Some short names mean two zones. "CST" is China's for a person who lives in China and Chicago's for everyone else. A short name the reader does not know is read as the person's own zone, because agents write the clock of the computer they run on. In "09:00-11:00" the second time is the end of a range, not a zone.
- **A range counts from its start**, because that is when the agent goes on. A range that had begun when the agent asked counts until its end. What stands after the end belongs to both times: the zone in "09:00-11:00 UTC", the "pm" in "1-3 pm", the day in "09:00-11:00 on Friday". "09:00 until 11:00" counts as 11:00, and "moved from 09:00 to 11:00" as well. Each line is written with its times in one plain form before anything else reads it or cuts it into parts. Rejected: reading the two times one by one, because every step that forgets the other one takes the wrong zone, day or half of the day.
- **The words of an alert are made once**, from the check it comes from, in the shared package. The card, its notice on a phone, Health and the bar over the app say the same. Which checks are alerts, and which of them ask for a new sign-in, is decided there too. No time and no count of minutes is in the words, so an alert does not change every minute. Rejected: words made in the page, because a notice on a phone has no page.
- **An alert has no Done.** Done closed it while the plan was still signed out. Snooze is there for a person who cannot deal with it now. The server refuses Done, Hide and an answer on it, because a page from before an update still offers them. The two cards about tidying keep Done: a person may want no tidying. So do the two alerts that say only that nothing new came, from WhatsApp and from the checks of the computer, and the one that says only that some plan is signed out. Nobody can tell a fault there from something the person no longer uses.
- **A cause that was taken away is gone.** An account that was removed, or a program this computer no longer has, closes its alert, because nobody else could close it now. A check has to be missing twice in a row, since one that could not be read is missing too. A signed-out plan that no reading names for a day counts as gone, and so does a source of the agents' notes that their list leaves out for a day. So does all that a program on this computer said, once nobody could read it for a day in which the computer was on. What it wrote more than a day ago counts as not read, because its files can stay when the program is gone. The list of the sources of the agents' notes counts for a week, because its program runs once a day.
- **An alert offers a button only when it leads to the repair.** One that only does not answer has Check again, and the card says that Dusk tries again by itself. Rejected: a button to Health on every alert, which shows the same words once more.
- **A tool the person connected is judged by its own reads**, and never by a model: at once when it refused, else after it failed for 15 minutes. A limit that was reached ends by itself, so it counts after two hours, and its time does not count toward a fault that follows it. A tool that answers in part does not alert, also when one of its projects refuses: the key works for the others. While not one of several tools answers, the computer has no network, and none of them alerts. Rejected: an alert for each, because they all have one cause that the person can see.
- **A plan that T3 calls signed out is an alert only when it was signed in before.** T3 lists every plan it knows, also those nobody ever used. So the plans that were signed in are remembered, and one that T3 still calls signed out a minute later raises the alert. While T3 does not know or is not there, nothing changes. A program that gets an update is missing for a moment, so a plan counts as gone only when T3 was there and did not find it for 15 minutes. A plan turned off in T3 has no alert, whatever anybody else says of it, also after a restart. Rejected: an alert for each plan that T3 calls signed out, which would ask for sign-ins to programs the person never used.
- **On a computer with the operator's kit, its readings go first.** They come every few minutes and know more. Once the last one is an hour old, a plan that T3 calls signed in is signed in, and the alert of that reading closes. The same goes for every reading from before the moment an alert of T3's own ended, because somebody signed in to that plan or turned it off. Such a reading counts no more after that, so the next sign-out is a new alert. The kit can also say only that some plan is signed out. That gives way to a plan of this computer that is known by name, until the kit says it anew. Rejected: both side by side, because one plan would then have two alerts.
- **The card of a plan leads to T3's own page for plans** when the person opens the threads of that machine on the web. Else it says where in T3 the plans are. Rejected: the link for everybody, because that page asks for an account that not everyone has.
- **Check again asks the tool itself**, also when its last read failed a moment ago or the tool had asked for a pause. Rejected: answering from the last error, because the card would say that it looked just now.
- **A rule for the priority of an alert holds under its former name.** Earlier versions named an alert after its check, such as "Linear Tracker", so the card keeps that name for the rules.
- **Undo holds the change in the page, it does not reverse it in the tracker.** Others see a closed and reopened item as two events. Leaving the card or the page sends what is waiting at once.
- **Reopen is stored on the card** as the rules the person overruled, and rules skip those cards. Rejected: switching the rule off, which would bring back every other card.
- **A put-off question is remembered on the card** and only the person, or the agent asking something in its place, closes it. A DONE from the agent does not.
- **Lane shows only when a thread has one.** It comes from the operator's own kit, and a person without it cannot use it.

## Risks

- The reader works on words, so a rare wording can still be read wrongly. A sentence it cannot place keeps its time, as before.
- Other changes work in the same files. Each part here lands as its own small pull request.
