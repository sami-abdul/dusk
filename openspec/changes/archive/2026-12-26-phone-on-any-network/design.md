## Context

The service worker shows its own page when nobody answers, and `lib/away.ts` knows when Dusk answers again. The way of an answer to T3 belongs to the change `inbox-reply-followups`: one loop in the browser that keeps and repeats it. This change covers what is left for a phone.

Browsers give a page the clipboard and the microphone only in a secure context: at `https`, or at `localhost`. A plain `http` address of a home network or a tailnet is none, and Dusk is used there with an access token.

## Decisions

- **The mark is drawn by the first file.** `index.html` holds it, and the build moves the stylesheet of the app below it. A browser draws what stands above a stylesheet in the body without waiting for it, and runs the program only after the stylesheet has arrived. Alternative rejected: loading the stylesheet on the side, because the app could then start without its looks. Alternative rejected: keeping the whole app in the service worker, because an old copy would then run beside a new server.
- **The mark comes after a third of a second.** An app that is there at once does not flash.
- **One function copies.** Every button uses it. Where the browser offers no clipboard, it selects the text in a hidden field and asks the browser to copy, in the window that is open, because one that covers the page keeps the keyboard to itself. The field that had the keyboard gets it back.
- **No microphone without a use for it.** With a finger there is no place for a hint, so the button is not there, and Settings says why. With a mouse it stays grey and the hint says why.
- **The recording waits in memory.** It is sent again when `lib/away.ts` finds Dusk. Alternative rejected: storing it, because a voice on the disk is more than a person expects of a reply field.
- **A recording belongs to its place, not to the field.** The page keeps it by the card it was spoken in. The field that is on the screen for that card shows it, can throw it away and gets its words. Alternative rejected: keeping it in the field, because the field goes when the person leaves the card or when Dusk refuses the page for a moment, and then nobody could see or stop the recording.
- **"Use" stays after the press, greyed out.** Alternative rejected: only the cross on the right, because a second tap on the same place would throw the recording away.
- **The question whether Dusk is there goes out again every second and a half.** At a plain address a browser keeps up to six connections and takes another one for each question, so one that works answers within seconds even when all the others are dead.
- **Over one shared connection the browser decides.** Tailscale Serve speaks HTTP/2 at every `https` address, and there all requests go through one connection. Chrome gave up a dead one 10 to 22 seconds after the first question. The page says meanwhile that Dusk does not answer, and connects as soon as it does. Alternative rejected: a second connection for requests without a sign-in, because the live connection cannot use it, and a device that signs in with a cookie would be refused there.

## Risks / Trade-offs

- [An older browser waits for a stylesheet in the body as it does for one in the head] → It shows what it shows today.
- [The older way of copying is marked as outdated in the standards] → Every browser still has it, and it is used only where there is no other.
- [A recording that waits is lost when the page is closed] → The line at the reply field says that it waits.
- [The engine of an iPhone, measured on Linux, did not give up a dead shared connection within a minute] → A connection dies without a sign only rarely there: Tailscale answers with a refusal for one that the other side dropped, and an iPhone closes the connections of an app it puts to sleep. A real phone has to show it. If it does not hold, the second connection above is the way.
