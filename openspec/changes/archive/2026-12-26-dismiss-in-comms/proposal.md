## Why

A conversation in Comms can stand under "Waiting on you" even when the person needs to do nothing about it: they already reacted or handled it elsewhere, or the latest message needs no answer. Today the only way to clear it is Archive, which takes the person out of All as well and has no Undo.

## What Changes

- Add a **Dismiss** action for incoming conversations that are waiting on the operator, separate from Archive.
- Show a **Dismiss** button on every row in Comms that says "Your turn" (replacing the time while pointer or keyboard focus is on the row on pointer screens) and on the "Your turn. …" status line of the open conversation (including on touch screens).
- Pressing Dismiss removes the conversation from "Waiting on you", lowers the waiting count, moves on as after Archive, leaves the person under All without "Your turn", leaves any draft in the conversation untouched, and sends nothing to any external account.
- Show a "Dismissed" notice with **Undo** that puts the conversation back in its place, and record both actions in Recent activity.
- Persist the dismissed state across restarts, subsequent reads of the same messages, later contact or own-name resolution, and background tidying; reject stale requests when a newer inbound message arrived (`expectedLastInboundAt`, `expectedEventId`, `expectedBodyHash`); reopen automatically when a newer inbound message arrives that waits on the operator.
- Bind `E` in Comms to dismiss what is waiting (matching Needs you) and list it in the keyboard shortcuts dialog and `docs/shortcuts.md`.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: dismissing waiting conversations in Comms with Undo, persistence across reads and tidying, and a keyboard shortcut.

## Impact

- `packages/shared`: add `'dismissed'` wait reason and `'dismiss'` / `'undismiss'` comms actions.
- `server`: handle `dismiss` and `undismiss` in `handleCommsAction`, persist and restore suppression in `Store`, and show dismissed wording in `aboutPerson`.
- `web`: row and status-line Dismiss buttons, `useDismiss` with Undo toast, `E` shortcut in `useCommsKeys`, Recent activity icon, and shortcuts list plus `docs/shortcuts.md`.
