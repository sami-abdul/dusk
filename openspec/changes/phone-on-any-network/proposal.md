## Why

A phone is often on a slow network or asleep in a pocket, and some people open Dusk at a plain `http` address of their own network. Four things break there. The first opening at 400 kbit per second is an empty page for eight seconds. A minute of dictation is thrown away when the connection drops while it is being written down. And without https a browser hides the clipboard and the microphone from the page: the microphone answered with an error from inside the program, and several "Copy" buttons only said that they could not. Back from the pocket, the page took messages from before it froze for a sign that its connection works, and showed the old list for 20 seconds more.

## What Changes

- The product's mark shows as soon as the first file has arrived, before the stylesheet and the program. The words for a long wait stand under it.
- A recording is kept until it is written down. When Dusk cannot be reached, it is sent again as soon as Dusk answers, and the person can throw it away meanwhile. Words that come late join the text of their card, also when the card is open again or the agent asked again.
- A page that was frozen connects anew at once. The question whether Dusk is there goes out again when no answer comes, at a plain address over another connection.
- Every "Copy" button works at a plain `http` address too.
- The microphone shows only where the browser records. Settings and the hint at the microphone say why it does not, and what helps. A refused, missing or busy microphone gets words that say what to do.

## Capabilities

### New Capabilities
- `phone-on-any-network`: how the app behaves on a slow or broken connection and at an address without https.

### Modified Capabilities

## Impact

- `web/index.html`, `web/vite/brand-shell.ts`.
- `web/src/lib/copy-text.ts`, used by every button that copies.
- `web/src/hooks/useVoiceRecorder.ts`, `web/src/lib/dictation.ts`, `web/src/lib/draft-store.ts`, `web/src/components/composer/PromptComposer.tsx`, `web/src/components/NewWorkstreamModal.tsx`, `web/src/components/settings/VoiceSection.tsx`.
- `web/src/lib/away.ts`.
