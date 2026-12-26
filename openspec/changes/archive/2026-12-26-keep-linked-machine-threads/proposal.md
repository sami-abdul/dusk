## Why

T3 sends two messages of the kind `snapshot` on its thread list stream. The first is the full list. The second carries details of the projects' repositories and an empty thread list. It can follow the full list at once, and it comes again whenever a repository's details change. Dusk took both for the full list. So each details message emptied a paired machine's thread list, closed every open card of that machine as gone from T3, and stopped the live updates of its running threads. A card closed that way never opened again, even when the next full list named its thread.

## What Changes

- A message with repository details changes nothing: no thread, no card, no live update.
- Every other kind of message T3 can send on this stream is handled or ignored on purpose. A thread row Dusk cannot read closes nothing, and Dusk keeps up with that thread through what the thread itself sends.
- A card that closed only because its thread was missing from T3's list opens again when T3 lists the thread and the thread still waits on the person. When T3 shows that the person answered meanwhile, that the run recovered or that a later message replaced the ask, the card closes for that reason instead.
- Cards that come back after the update, and cards for asks the fault kept out of the inbox, raise no alert.
- The cards of a thread snoozed in T3 stay hidden after a restart too, while its machine cannot be reached.
- A failed run alerts once. Before, the card for the run and the card for the agent's own report on it each sent an alert. The link of that alert opens the card the run has now.
- A failed run, a question and an approval keep their card when a row of T3's list is a moment behind the thread's own messages. Before, such a row closed the card for good. Cards closed that way come back after the update, without an alert.
- A run that T3 tries again and that fails again has its card back.
- A failed run counts as being from when it ended, so an old one does not alert because its thread got a new title.
- A read of an idle thread that fails is tried again, so one slow answer does not keep a card away until the next reconnect.
- A machine whose T3 no longer takes the pairing alerts, once each time that happens. Before, only its card said so, and nothing the machine asked arrived.

## Capabilities

### New Capabilities

### Modified Capabilities
- `t3-environments`: only a full list changes what a machine holds, and a card returns with its thread.

## Impact

- `server/src/t3-host/rpc-client.ts`, `aggregator.ts`, `asks.ts`, `adapter.ts`, `types.ts`, `routes.ts`, `server/src/services/push.ts`, and tests.
- `web/src/components/InboxView.tsx` for the alert's link, and one new optional field, `runId`, in `EnvironmentSource`.
- The inbox database gets one new `kv_meta` row, which says how old an ask must be to come back without an alert, and one new column in `environment_asks`, the end of a thread's snooze.
