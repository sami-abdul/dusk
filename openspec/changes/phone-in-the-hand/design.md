## Context

Comms has layers for the back gesture since `comms-three-pane`: each open layer has one entry in the browser's history. The rest of the app has none.

## Decisions

**Return writes a line wherever the main pointer is a finger.** The field asks `(pointer: coarse)`, as the sizes do. The stock field of the registry sends with Return and is never edited, so the page around it stops the key before it gets there. A tablet with a keyboard writes a line too, and sends with Command or Control. Asking whether a keyboard is attached was the other way. No browser says so.

**The microphone goes where it cannot work.** With a mouse it stays grey, because its tooltip says why and where to set it up. A line of text under every reply would cost a phone a row for something the person may never want. Settings says how to set dictation up, and a phone's keyboard has a microphone of its own.

**No pull to load again.** The page has a button for it, and the list keeps itself up to date. A list that loses its place and a half-written answer to a finger that went too far costs more.

**One entry in the history for each open thing.** The hook of Comms is used for all of them, with one list of what lies on what: the view, the card or conversation, what lies over it, setup, a window, a menu, a picture. Setup has one entry for each screen, so back does what its Back button does. From the first screen it leads to Settings when setup was opened there, and leaves the page when it opened by itself. Menus have an entry only with a finger. With a mouse nobody goes back to close a menu, and each entry costs the browser's forward button its place.

**A way into T3 that a phone takes.** `t3-thread:` links open T3's app for computers. T3's phone app has a scheme of its own and takes the web addresses of threads, so nothing on a phone answers the old link. `safeT3Link` is the one place every way into T3 goes through, and it gives a phone the web address. A machine Dusk has no ID of has none, and the button goes. The other way was to ask in Settings, but the choice there is one for each computer, not for each phone.

## Risks

- Chrome skips entries that a page added before anybody touched it. A card that an alert opened then leaves the app with the first back, as it does today.
