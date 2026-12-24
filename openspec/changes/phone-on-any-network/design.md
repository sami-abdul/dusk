## Context

The service worker shows its own page when nobody answers, and `lib/away.ts` knows when Dusk answers again. The way of an answer to T3 belongs to the change `inbox-reply-followups`: one loop in the browser that keeps and repeats it. This change covers what is left for a phone.

Browsers give a page the clipboard and the microphone only in a secure context: at `https`, or at `localhost`. A plain `http` address of a home network or a tailnet is none, and Dusk is used there with an access token.

## Decisions

- **The mark is drawn by the first file.** `index.html` holds it, and the build moves the stylesheet of the app below it. A browser draws what stands above a stylesheet in the body without waiting for it, and runs the program only after the stylesheet has arrived. Alternative rejected: loading the stylesheet on the side, because the app could then start without its looks. Alternative rejected: keeping the whole app in the service worker, because an old copy would then run beside a new server.
- **The mark comes after a third of a second.** An app that is there at once does not flash.
- **One function copies.** Every button uses it. Where the browser offers no clipboard, it selects the text in a hidden field and asks the browser to copy, in the window that is open, because one that covers the page keeps the keyboard to itself. The field that had the keyboard gets it back.
- **No microphone without a use for it.** With a finger there is no place for a hint, so the button is not there, and Settings says why. With a mouse it stays grey and the hint says why.
- **The recording waits in memory.** It is sent again when `lib/away.ts` finds Dusk. Alternative rejected: storing it, because a voice on the disk is more than a person expects of a reply field.

## Risks / Trade-offs

- [An older browser waits for a stylesheet in the body as it does for one in the head] → It shows what it shows today.
- [The older way of copying is marked as outdated in the standards] → Every browser still has it, and it is used only where there is no other.
- [A recording that waits is lost when the page is closed] → The line at the reply field says that it waits.
