## Why

Dusk runs on the person's own computer, holds their sign-ins for mail and tools, can read the chats they chose and can post into their T3 threads, where agents act on what they read. Its code is public, and people who did not build it are about to run it. This change is the result of a full review of two questions: who can reach the server, and what text written by somebody else can do once Dusk has read it.

## What Changes

One small pull request for each fault, worst first. Each has a test that fails without the fix.

- **Access token.** The server decides which few routes are open from the route that will answer the request, and from nothing else. Every other route needs the token, whatever the request looks like.
- **Private on a tailnet.** A copy without a token that Tailscale Serve publishes opens only on the devices of the person who owns the computer. Alerts follow the same rule.
- **Only Dusk's own page.** No other site can show Dusk in a frame, and no page but Dusk's own gets an answer from the API, also when it comes from another port of the same computer or from another device of the tailnet.
- **One message cannot take the page away.** Whatever a message holds, the page around it stays in use.
- **One text cannot hold up the server.** A thread, a mail, a chat or a name of any length, made of any characters, is read in a moment, and everything else goes on meanwhile.
- **One broken value costs only itself.** A date or a number that cannot be read counts as missing, and everything around it is still listed. A thread that cannot be read keeps no other thread away.
- **Tidying can only answer.** The model that sorts waiting conversations reads text written by other people. It gets no tools, tool servers, plugins, hooks or connectors of the person, works in an empty folder and keeps no copy of the text. The program starts from the same folder as in T3, so it finds the person's sign-in on a Mac too.

## Impact

- `server/src/index.ts`: the check in front of the API, and what every answer tells a browser.
- `server/src/own-devices.ts` and `server/src/adapters/tailscale.ts`: whose device a request came from.
- `web/src/App.tsx`: what somebody sees who is not let in, and an Inbox that fails.
- `web/src/components/InboxView.tsx` and `web/src/components/ChunkErrorBoundary.tsx`: what shows in place of a card that fails.
- `web/src/components/rich/` and `packages/shared/src/markdown-limits.ts`: how a message is drawn, and how much work it may take.
- `server/src/long-texts.ts`: how much of a text from outside is read.
- `server/src/collectors/`, `server/src/services/card-dedup.ts` and `packages/shared/src/`: the rules that look for a question, a time or a name in it.
- `server/src/adapters/whatsapp-mac.ts`, `server/src/whatsapp/intake.ts`, `server/src/person-time.ts` and `server/src/db.ts`: what a date or a number in a file from outside may be.
- `server/src/t3-host/asks.ts`, `server/src/t3-host/aggregator.ts`, `server/src/t3-host/types.ts` and `server/src/sync.ts`: what becomes of a thread that cannot be read.
- `web/src/components/T3CoverageBanner.tsx` and `web/src/components/InboxView.tsx`: how the inbox says so.
- `server/src/services/push.ts` and `server/src/db.ts`: which browsers an alert goes to.
- `web/src/hooks/usePushNotifications.ts` and `web/src/components/AutomationSettingsView.tsx`: how a browser keeps its alerts, and what Settings says when they may not come.
- A new setting `tailscaleUsers`, for people the owner lets in by their Tailscale login.
- `server/src/services/automation-llm.ts`: how the subscription's program is started.
- `server/src/services/provider-catalog.ts`: which folder T3's settings name for a subscription, if any.
