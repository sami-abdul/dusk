## Context

A reply to a person goes to somebody outside, and nobody can take it back once it is there. So the one press has to be safe in other ways than a second press.

## Decisions

- **The server keeps the reply for the five seconds.** Alternative rejected: a wait in the page, because a phone stops the page when it goes dark. The reply would then go out hours later, or never.
- **The reply stands on its conversation**, as `linkedReply.outgoing`, with the ID of the press. Alternative rejected: a table of its own, because the page needs it beside the conversation and nothing else does.
- **The conversation stays open until the reply is out.** That it does not wait on the person any more is worked out from the reply that is on its way. Alternative rejected: closing it with the press, because Undo would then have to bring back the row, its card and its alerts.
- **"Going out" is stored before the service is called.** After a stop in the middle nobody knows whether the reply arrived, so it is never sent again by itself.
- **Half a minute after a restart, and no longer.** An update takes a few seconds, and the reply still goes out as expected. After a night with the computer asleep it would surprise both sides.
- **Replies in one conversation go one after the other.** Two that the person writes within seconds would otherwise overtake each other when the service is slow.
- **Undo answers with what is true:** taken back, going out, out, or not known. It also refuses a reply that has not come yet, so a page that got no answer can ask with the same call, and the reply then goes out once or not at all.
- **The words stay in the browser until the page shows what the server keeps.** Until then the reply is locked there, for every window of the browser. A page that is loaded again at any moment loses no words and sends none twice.
- **An agent's words are marked when they are put into the box**, and the mark goes when the box is empty. The reply carries it too, so it comes back with the words. Alternative rejected: comparing the words with the draft, because one changed letter would drop the slide.
- **Outlook does not wait.** It only saves a draft, which the person can drop there.

## Risks / Trade-offs

- [Somebody presses Enter where they wanted a new line] → Undo for five seconds, and Shift and Enter as everywhere else.
- [The other side writes again within the five seconds] → The reply goes out as it was pressed. The newer message waits as a conversation of its own.
