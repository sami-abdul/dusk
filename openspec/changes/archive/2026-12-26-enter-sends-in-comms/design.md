## Context

A reply to a person goes to somebody outside, and nobody can take it back once it is there. So the one press has to be safe in other ways than a second press.

## Decisions

- **The server keeps the reply for the five seconds.** Alternative rejected: a wait in the page, because a phone stops the page when it goes dark. The reply would then go out hours later, or never.
- **The reply stands on its conversation**, as `linkedReply.outgoing`, with the ID of the press. Alternative rejected: a table of its own, because the page needs it beside the conversation and nothing else does.
- **The conversation stays open until the reply is out.** That it does not wait on the person any more is worked out from the reply that is on its way. Alternative rejected: closing it with the press, because Undo would then have to bring back the row, its card and its alerts.
- **"Going out" is stored before the service is called, with one conditional update.** Only the server that moves a reply from `waiting` to `going` hands it to the service, and resuming runs only after the server listens, so two servers sharing one database never send the same reply twice. After a stop in the middle nobody knows whether the reply arrived, so it is never sent again by itself, and nothing new goes out for that message until the person says whether it arrived.
- **Five seconds again after a restart, within half a minute of the press.** Nobody could press Undo while Dusk was off, so a waiting reply gets five seconds again when Dusk starts, as long as it is still within about half a minute of the press. After a night with the computer asleep it comes back instead of surprising both sides.
- **Checked again when it leaves.** Before writing `going`, Dusk checks the account's switches, sign-in and whether the conversation was answered or closed in the account itself. If it cannot leave, it comes back with the reason; when its message no longer has a box, a notice above the composer shows the words and lets the person copy, drop or reuse them.
- **Archive waits while a reply is on its way.** Archiving a conversation with a reply in `waiting` or `going` is refused on the server and held on the page with a tooltip and notice, while putting only a draft away still works.
- **Replies in one conversation go one after the other.** Two that the person writes within seconds would otherwise overtake each other when the service is slow.
- **Undo answers with what is true, and repeats itself when Dusk does not answer:** taken back (with the words and whether an agent wrote them), going out, out, or not known. It also refuses a reply that has not come yet, so a page that got no answer can ask with the same call, and the reply then goes out once or not at all. An unanswered Undo repeats every second for the first minute and every fifteen seconds after that.
- **The window that sent keeps the words in its own storage until the page shows what the server keeps.** The box only holds unsent text, and the other windows see only the lock, so a second window never shows or wipes its own typed words. A page that is loaded again at any moment loses no words and sends none twice.
- **An agent's words are marked when they are put into the box**, and the mark goes when the box is empty. The reply carries it too, so it comes back with the words. Alternative rejected: comparing the words with the draft, because one changed letter would drop the slide.
- **Outlook does not wait.** It only saves a draft, which the person can drop there.

## Risks / Trade-offs

- [Somebody presses Enter where they wanted a new line] → Undo for five seconds, and Shift and Enter as everywhere else.
- [The other side writes again within the five seconds] → The reply goes out as it was pressed. The newer message waits as a conversation of its own.
