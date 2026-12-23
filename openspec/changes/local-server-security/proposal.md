## Why

Dusk runs on the person's own computer, holds their sign-ins for mail and tools, can read the chats they chose and can post into their T3 threads, where agents act on what they read. Its code is public, and people who did not build it are about to run it. This change is the result of a full review of two questions: who can reach the server, and what text written by somebody else can do once Dusk has read it.

## What Changes

One small pull request for each fault, worst first. Each has a test that fails without the fix.

- **Access token.** The server decides which few routes are open from the route that will answer the request, and from nothing else. Every other route needs the token, whatever the request looks like.

## Impact

- `server/src/index.ts`: the check in front of the API.
