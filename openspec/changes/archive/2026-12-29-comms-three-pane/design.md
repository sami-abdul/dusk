## Context

`CommsView.tsx` is one file of 1,500 lines that holds the list, the conversation, four kinds of composer, and the rules that keep a draft from being confirmed twice or in an outdated form. Those rules came out of many reviews and must survive the split.

### What the screen does today

This list is the check for "nothing gets lost".

1. Three tabs, a channel filter with counts, a search over contact, subject, preview and channel, and a count of who waits.
2. The first row is open without a choice. A press, a touch or focus inside the conversation pins it, so a newer arrival never swaps what the operator acts on.
3. Opening from a card or the palette works once per request, widens the list to All, and shows "Conversation unavailable" for a missing or archived target. It never opens another conversation in its place.
4. A draft with an open card in Needs you is left out of Drafts and marked "In Needs you" under All.
5. Archive names the exact body, event and last inbound time the operator saw.
6. Internal comments of a team inbox show as notes without delivery marks.
7. A draft can be edited. Edits stay in this browser per draft, survive a reload, and are kept with a notice when the agent changes the draft. "Load latest" and "Reset draft" go back.
8. Copy puts the edited text on the clipboard. The slider confirms that the operator sent it, with the exact body, event, contact and channel, and one request ID per body.
9. A confirmation with an unknown outcome offers a retry that names itself as one.
10. The server's question about later activity shows in place of a send, for a confirmation and for a revision.
11. A revision note is kept per draft. A revision with an unknown outcome is never sent again by Enter, survives a reload, and offers Retry and Dismiss with the same request ID.
12. Reply in Slack, Missive and Outlook: write, review, slide. Outlook saves a draft only. Since `enter-sends-in-comms` one press sends the person's own words.
13. WhatsApp on the Mac: a person's chat opens with the reply typed in, a group's reply is copied.
14. Number keys do not switch views while something is unsaved.

## Goals / Non-Goals

**Goals:**
- One place per person, with the state and the next step always in view.
- No path sends twice, and none sends something the operator did not see.
- Every rule above keeps its test.

**Non-Goals:**
- Collecting the facts of the panel, or the server rules for drafts. Other changes own them.
- Sending a WhatsApp message or an agent's draft from here.

## Decisions

- **Selection stays by conversation ID.** A person is looked up from the open `CommsItem.id`, so cards, links and saved selections keep working. Picking a person opens the conversation that waits on the operator, then one with a draft, then the newest.
- **A closed conversation stays on screen.** When the open conversation is archived or gone after a sync, the pane says that it closed and offers the next person. It does not fall through to another row.
- **Drafts join the conversation they answer.** A draft and the conversation with the same person in the same channel are one view: messages above, draft in the composer. With several email threads the draft goes with the thread of the same subject. A draft without such a thread is its own entry, and says that it starts a new conversation. A draft that is open stays where it is open when a mail with another subject arrives. A linked mail account stores every mail by itself, so the mails of one thread are put together by the thread they name. Alternative rejected: guessing the newest thread, because the operator would read the wrong context.
- **Counts are of people.** A person counts once however many conversations wait. The badge, the tabs and the list use one function, and search and channel filters never change the counts. The workspace filter in the menu is the app's own filter, so the badge moves with it.
- **Send and next is a choice beside the step that sends.** It names the person who comes next, and applies after the server confirmed. Alternative rejected: a second send button, because there would be two ways out of one box.
- **Copy asks from a kept answer.** The page asks for later activity when the draft opens, when the window gets focus and when the data changes, so a press rarely waits. A press while the answer is on its way waits up to three seconds.
- **Unknown delivery locks.** After an answer that leaves delivery open, the reply stays locked with its text, across a reload, until the operator says it arrived or did not.
- **Long conversations.** The newest 60 messages render first and older ones join in steps while reading up, with the position held. Opening a point from the panel renders as far back as its message.
- **Layers on a phone.** The conversation and the panel each add one history entry, and the back gesture closes the top one. The conversation layer is sized to the visual viewport, so the composer stays above the keyboard.

## Risks / Trade-offs

- [The badge number drops when one person waits in two conversations] → It now equals the number of rows, which is what the operator acts on.
- [Two people share a full name in one workspace] → They would join. The joining rule lives in one shared function with its own tests.
