## Context

`CardDetail` stacks a head, the conversation and a dock. The dock may take 60 percent of the height, and on a phone the head wraps onto two rows. The app's own bars take another 220 pixels. Rules for short screens let the whole body scroll, which turned the conversation into a small window inside a scrolling page.

The new Comms screen, on its own branch, already covers a phone with an open conversation and marks the bars behind it as inert. A card does the same, with the same hook for the visible area, so both screens feel like one app.

## Decisions

- **One question decides: is this a phone?** `usePhoneLayout()` is true under 768 pixels of width, and on a touch screen under 1024 pixels of width and 500 pixels of height, which is a phone on its side. Alternative rejected: width alone, because a turned phone is as wide as a small tablet.
- **The card lies over the app, the app stays where it is.** The list keeps its place and its scroll under the card, and nothing is measured again on the way back. Alternative rejected: taking the bars out of the page, which moves the list when they return.
- **The card stays mounted behind the list, as today.** Attached files and a staged lane live in it, and going back to look at the list must not drop them.
- **Decisions move, the state does not.** `DecisionPanel` stays one component with one state. On a phone it is rendered at the end of the conversation, and its row with the send button goes through a portal into the dock, so the button is in view as soon as one answer is chosen.
- **Folding goes.** The list could fold to make room for the conversation. In the conversation it takes no room from it.
- **A sheet in place of three menus.** Snooze and priority each open a menu from a small icon today. In a sheet every choice is one press away from More, near the thumb, and can be 44 pixels high.
- **The view keeps its foot, not its top, when the keyboard opens.** What the person reads before typing is mostly right above the reply field.

## Risks / Trade-offs

- [Done, Snooze and Priority are one press further away on a phone] → Done stays in the head, in words. The other two were bare icons that had to be guessed.
- [A turned phone still has the computer's side bar around the list] → The card covers it. The list on a turned phone is a change of its own.
- [Comms brings the same hook and the same two `inert` lines] → They are written the same way here, so the branches join without a choice to make.
