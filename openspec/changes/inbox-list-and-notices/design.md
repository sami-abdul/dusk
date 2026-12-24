## Context

The Inbox works out the open card on every render from the list and one chosen ID, and falls back to the first card. Nothing remembers the order the person saw, the other tabs, or how far a list was scrolled. The list animates each section on its own, and its rows do not take the ref that Motion needs to lift a leaving row out of the flow. Actions raise their notices one by one, each with its own words and its own kind of Undo.

## Goals / Non-Goals

**Goals:**
- One rule for the open card and the place of the list, used by every action, tab, reload and key.
- One way to undo, that puts back the exact earlier state.
- A person who only uses the keyboard, or only the mouse, never has to look for what happened.

**Non-Goals:**
- What a card says and which actions it offers.
- The reply field, its queue and its notices about sending.
- The phone's card layout.

## Decisions

- **The rule.** Each list, that is one tab in one workspace, remembers the order last shown and the open card. When the open card is gone: a card that clearly replaces it in the same thread, else the next one below in that order that is still there, else the nearest above, else the first. A first visit opens the first card.
- **The filter does not change the open card.** The list narrows, the card stays, and Enter or the arrow keys go to the hits. Opening the first hit at every letter would change the page while a person types and could take a half-written reply out of sight.
- **One flat list.** Headings and rows are siblings under one `AnimatePresence`, so a card that turns urgent glides to its new place and a heading leaves with its last row. The list is keyed by tab, workspace, thread and filter, so another list is simply there.
- **One weight.** The headline of the chosen row keeps its weight. A hidden bold copy would hold the height, but leaves an empty line under each headline that only wraps when it is bold. The plate shows the choice.
- **Undo restores states.** Every Undo sends the earlier status, snooze time and closing note through the batch restore route, guarded by the state the action left. That is exact, and a sync in between does not break it. The last 20 are kept after their notices are gone, for the key. One file holds the actions, their words and what can be undone, for cards of this computer and of linked ones, for one card and for many. Priority has no Undo here: it also saves a rule, and the server cannot put back the rule that was there before.
- **Hide asks nothing first.** It used to open a panel with a field, a reason and a rule that was filled in already, and only for cards of this computer. Now the card goes at once like with Done, and the notice offers the rule, when a person has just seen what Hide does. Undo takes both back. Rejected: a panel that offers to hide once or for good, because the common case then takes two steps and a choice.
- **What a rule goes by.** The thread, because that is what sends the noise, or the sender within the workspace for a card that has none. The offer names it, and with several workspaces the group of the card, because no screen names a workspace. A sender counts by the whole name, because a rule about Dan must not hide Dana Reyes. A rule of an earlier version may hold a part of a name and goes on by that. Nothing is offered for sign-ins and tool alerts, which no rule hides.
- **A rule by words** is made in Settings. A scheduled task in T3 starts a new thread at each run, so a rule for one thread would not hold for the next. Rejected: words typed in the notice, which ends by itself, and a guess from the headline, which hides more than a person knows.
- **The name of a thread** is kept with its rule, because its cards leave Closed after a while and the rule stays. As long as a card has the name of today, that one is shown. The rule goes to another group with its thread, and stays where it stood last when the thread is gone or its machine is away, so it stays out of Settings with a hidden group.
- **Undo opens the card** only in the Inbox, and not while the person selects cards or has a file waiting to be sent, because opening another card would end that. The notice names the card, and its name opens it from anywhere. The card on the screen is named without a link, because the press would change nothing.
- **Z** also works with Ctrl or Cmd, outside text fields. Away from the Inbox it works as long as the notice shows, so a stray key never moves a card out of sight. Pressed right after Done it means that one, also while the server has not answered yet.
- **Somebody was faster.** When a card changed before the press reached the server, the notice says that, and the page loads the card as it is now. If it already stands where the press would have put it, for example after an answer that got lost on its way back, the press counts.
- **Where notices stand.** On a computer they stand at the foot of the sidebar, above its buttons, as wide as the sidebar, and the workspace list gives them room when it is long. No other corner is free: the card has its actions at the top right and the reply at the foot, and the list has rows everywhere. On a phone they stay at the top. `gather` is off, which is the switch the component has for it.
- **Keys.** S, T, F, Z, and the left and right arrows for the tabs. Brackets need a modifier on many keyboards, and the digits are taken.
- **The list of keys** leaves out what does nothing on the open card, and says so. An alert, for example, has no priority and no reply. Rejected: one list for every card, because a key that is listed and does nothing looks broken.
- **A menu that closes** gives the keys back at once. It fades out with the focus still in it, for a second where the page is busy, and P, Enter and X in a row lost the X. A dialog that is open below the menu gets them, and not the page behind it.
- **A notice names its card in quotes**, by its headline. A headline that is a state, as "Run failed", would read as the result of the action above it, so the thread names that card. Rejected: always the thread, because the headline is what a person has just read in the list.
- **The guard for a field that vanishes** holds the keys back only for a sentence that is not finished, and lets go two seconds after its last key. A text that was just sent with Enter is finished, so after an answer the very next key counts. When Enter could not send, for example while a file is still uploading, the reply field says so and the text counts as unfinished. Rejected: asking whether the field was empty, because an override field still holds its text when it goes with its answer, and a person who has just pressed R is about to type.
- **What a row leaves out.** A word that stands on every row says nothing, so "No deadline", "Urgent" under its own heading and the name of the computer Dusk runs on are gone. A passed deadline is gone from Later and Closed. One that passes before a card in Later is back stays, because the person would miss it. Rejected: a second line for the machine or the return time, because a badge has the room and rows stay short.
- **The time at the right** is how long the question waits, and in Closed how long ago the card was closed. Both tabs are sorted by what their rows say. The server keeps the time a card was hidden as well, as it does for a batch.
- **A newer question** of the thread stands in a strip over the conversation, in its own words, with a press that opens it. The strip comes while a person reads, so the conversation moves by its height and the words stay where they were. Rejected: a notice, because it goes after some seconds and the question does not, and opening the newer card by itself, because the person may be in the middle of an answer.

## Risks / Trade-offs

- Undo with a key can bring back a card long after its notice. The guard refuses when the card has changed since, and the notice then says that nothing was changed.
- Other open changes touch the same files. The rule lives in its own file and the list keeps its props, so the parts can land in any order.
