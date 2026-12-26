## Why

Somebody who has just connected their machines cannot start a thread. The list of projects comes from a history reader that only the operator's own computers have, and the start goes through the `t3` command of the computer the app runs on. Without that reader the command is hidden, and with it a thread can start on this computer alone. After a start nothing opens the new thread. When the answer gets lost the window sends the person to T3 to look, and a second try can start a second thread. One thing has three names on the way: "Start a new thread", "Start new workstream" and "Launch workstream".

## What Changes

- Every connected machine that takes replies names its projects. The window asks for the machine, when there is more than one, the project, the plan and the first message, and one button starts the thread there.
- The plan is filled in as T3 would pick it for that project. The list shows the plans of the picked machine and which of them cannot run now.
- The start goes over the connection to that machine's T3, with an ID made from the press. T3 takes such an ID once, so pressing again after a lost answer never starts a second thread.
- A machine that is offline, or that can only be read, is named with its reason and cannot be picked.
- After the start a notice opens the thread in T3.
- One name everywhere, "Start a new thread", and plain words in the window. The title and a worktree of its own stand in a closed part.
- The way through the `t3` command stays for a computer whose T3 is not connected and whose history can be read.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: what the window asks for, where a thread can start, and what it says when the answer is missing.
- `t3-environments`: how a thread starts on a machine, and why it starts once.

## Impact

- `server/src/t3-host/`: `types.ts`, `rpc-client.ts` and `aggregator.ts` read the projects T3 sends with its thread list; new `new-thread.ts` with the start; a third ID in `reply-ids.ts`; `adapter.ts` sends it
- `server/src/index.ts`: `POST /api/threads/start` takes `environmentId`, and `GET /api/providers/catalog` takes a machine
- `packages/shared`: `T3Project` names its machine and the plan T3 would pick
- `web/src/components/NewWorkstreamModal.tsx`, `CommandPalette.tsx`, `App.tsx`
