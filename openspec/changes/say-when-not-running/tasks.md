## 1. The open page

- [x] 1.1 Ask `/api/health` while the live connection is lost, and tell stopped, silent and offline apart
- [x] 1.2 One line on top of every screen with the words, the time and the command
- [x] 1.3 Load everything again as soon as Dusk answers, the rows of Workstreams too, and connect at once when the page is looked at again
- [x] 1.4 The reply box says that the answer is kept, in place of its two old notices
- [x] 1.5 Start a lost connection once, and leave a state that is still arriving on a slow phone alone, unless its connection is from before Dusk was gone

## 2. Requests

- [x] 2.1 A request without an answer carries plain words, and still counts as uncertain
- [x] 2.2 A proxy's 502 counts as no answer, and an error of Dusk itself does not
- [x] 2.3 A notice gives the same reason as the line on top

## 3. Opening Dusk while it is stopped

- [x] 3.1 A page of Dusk's own from the service worker, for page openings only, after ten seconds at the latest
- [x] 3.2 The page opens Dusk as soon as it answers, and gives it time to open
- [x] 3.3 A start that fails or takes longer than usual offers to reload

## 4. Screens opened while Dusk is stopped

- [x] 4.1 Load every part of the page after the Inbox, and reload for a missing part only when Dusk answers
- [x] 4.2 Each screen reads again what it could not load, as soon as Dusk is back, also each request that hung over that moment
- [x] 4.3 A part that got lost on the way is loaded again when Dusk is back, with its looks

## 5. Checks

- [x] 5.1 Tests that fail without each part
- [x] 5.2 On the rig with a real stop and start: 1440x900, 1100x760 and 390x844, light and dark, by keyboard, in setup, in a window and with a slow network
