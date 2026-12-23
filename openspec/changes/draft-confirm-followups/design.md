## Rules

The rule from the last change stands: refuse on facts, ask when something came after the draft, send otherwise. Nothing here reads meaning out of wording.

**A note is a record.** Before a note goes out, `dispatched_replies` gets a row with the draft's ID and, for a change, a hash of the note. The row's own ID gives the message its IDs in T3, so every try over the connection is the same message, and T3 takes it once. A later try reads the row and looks in T3: by those IDs, and by the exact words since the row was made as long as T3 has not said that the note went out, because the `t3` command gives it an ID of its own. The words name the draft, so equal words mean the same note.

- Found, and the operator was told it failed: finish as sent. Nothing is posted.
- Found, and the operator was told it was sent: a confirm finishes as sent, a change gets the question.
- Not found: post again, under the same record and so as the same message. When T3 still takes the first one late, the two are one, so nobody is asked to look in the thread first. Only after a try through the `t3` command the old question stays: the record then loses the ID until T3 answers and has the note, so the next press looks before it posts, whichever way it goes. A try through the command that found no T3 changes nothing.

**The hold is in memory.** The draft stays for 30 minutes after a question, and after a note that failed or got no answer. A note that goes through ends it. A restart in that time drops the hold, and the draft can still be confirmed because an archived draft is no longer refused. A column would add a state to clean up for a case that needs a DONE inside one sync, an unanswered question and a restart.

**Paired by ID.** A card holds the ID of the draft it shows. Only that draft moves with the card. Another draft of the same message stays in Comms. A card with a second ask stays open when its draft is archived in Comms, because that ask is still unanswered.

**What a DONE closes.** When the last message to the agent was a note about a draft, its DONE finishes every draft of the thread that had a note, and every ask except one whose message holds a draft without a note. So the second of two drafts waits, and an older version that was sent back does not stay behind. After any other message a DONE closes the whole thread, as before. A sync that took its list of notes before this one went out cannot tell what the DONE answers, so it leaves the thread's drafts to the next sync. On a real T3 with 80 threads on a busy machine a sync took 14 to 20 s, longer than the agent's answer.

**Which way a note goes.** A note goes over the connection to this device's T3 while it is there or was within the last minute, also into a settled thread, which T3 then opens again. The `t3` command takes over when there is no connection, or when that sent nothing, such as for a thread it cannot read in time. Before the command goes out, and before a second try that cannot be the same message as the first, Dusk asks T3 for its name, the cheapest thing it answers, and looks for the note once more. A T3 that hangs finishes later what it was sent, so as long as it does not answer nothing goes out another way, and the operator reads that T3 does not answer. A look that fails counts the same: not found is an answer, a locked database is not.

**Where a draft ends.** As before at `Used:`, `Assumed:`, a line that starts with NEEDS YOU or DONE, and the next draft. Now also at a `Needs operator:` line, and at a line that is only a state word when nothing or such a line stands below it. The last state word of a message closes it whatever follows, which is how the server reads a message's state everywhere else. In any other place a bare FAILED can be the heading of a list the person is meant to get, and half a list is worse than a line too many, so it stays.

The ID of a draft is a hash that holds its text. It is still made of the text with the closing lines, or every draft that was confirmed or closed would come back as a new one. For the same reason a stored draft no longer opens again when its text differs under the same ID: only this cut can cause that. Rows the sync does not read any more are cleaned when the store opens.

## What stays, with numbers

- A replacement that lands between the last read and the post. The note now names the draft, so the agent knows which text went out, and the newer draft stays open in Comms. The gap was the start of the `t3` command: 0.8 s on a quiet machine, 4 to 9 s on a busy one. Over the connection T3 had the note 0.11 to 0.42 s after the last read, in 8 confirms on a busy machine.
- A first try through the `t3` command that lands after a second one was posted. Over the connection this cannot happen. The command gives no ID, so T3 would have to answer Dusk, not have the note at that moment, and store it in the milliseconds after. Before the question to T3 was added, T3 was stopped at 12 points between 450 and 1000 ms after the press: 4 tries got no answer in 60 s and never landed, 8 had already been sent and were answered as sent, none landed late.
- The wait while T3 hangs. The first answer comes after 13 s, 8 s for the thread over the connection and 5 s for T3's name, and the next ones after 5 to 8 s. Before, the command waited its 60 s as well, 66 to 69 s in all.
- An answer in the operator's own words, on the card or in T3, closes the card and leaves the draft in Comms until the agent writes a new version or DONE. It is still the newest draft, and the operator may still send it.
- A finished message that changes its text. T3 has no such step for an agent's message: it changes only while it is written, when T3 recovers after a crash, and by a rollback.
- An ask at the end of a message that the agent was still writing when the operator wrote gets no Inbox card. The draft now shows in Comms. The ask rules serve every card and are not changed here.
- A message without closing lines, whose draft has a bare FAILED or RUNNING as a heading, ends its draft there. The server already reads such a message as failed or running.
- A draft whose agent ruled a line (`---`) under it keeps that line, as it did before NEEDS YOU and DONE.
