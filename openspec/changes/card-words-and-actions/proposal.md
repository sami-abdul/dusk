## Why

One day of use found 29 faults in what a card says and offers. A time inside a question became its deadline. A card for a signed-out plan offered "Approve" and "Completed" and then said "Answer sent", though nothing was sent. A tracker item closed for good on one press. A rule hid cards without saying so, and hid them again after "Reopen". Raw lines such as "NEEDS YOU, Default: none" and times such as `2026-12-23T15:38:04.018Z` stood on the screen.

The cause is the same each time. Every kind of card went through the parts made for one kind, an agent's question with a default, and each part guessed on its own what fits.

## What Changes

- One table, in `design.md`, says for every kind of card what its first line is, what it offers, what each action does and what the person sees afterwards. One file in the web app holds that table, and every part of a card asks it.
- A deadline comes from the agent's default or from a stated deadline, never from a time inside the question. A time without a zone is read in the person's own zone.
- An alert says since when and what it means, has the one button that helps, and closes when its cause is gone, and only then. It has no answer rows and no reply box.
- Close and Tomorrow on a tracker item wait a few seconds with Undo before they reach the tracker. Rows keep their place while the card is open.
- Hide hides this one card. Making a rule is a second step that says in words what it hides. A hidden card names its rule and can remove it. Reopen wins over the rule.
- A question put off with "Not now" stays open when the agent goes on and finishes.
- An edited draft is reported to the agent with the words that were really sent.
- A closed card keeps its question and shows the answer.
- The one who asks has a name and a logo. A link is named after the place it opens.
- A card whose computer does not answer says so, since when, and that an answer goes out by itself once it is back. It said "Out of date", which reads as "too late to answer".

## Capabilities

### New Capabilities
- `card-words-and-actions`: what each kind of card says, offers and does.

### Modified Capabilities
- `command-inbox`: a row without a default says that the agent waits, and why.

## Impact

- `server/src/collectors/deadlines.ts`, `server/src/collectors/t3.ts`, `server/src/person-time.ts`, `server/src/onboarding/quiet-hours.ts`, `server/src/t3-host/linked-cards.ts`: deadlines, zones, the agent's reason to wait, questions put off.
- `server/src/collectors/comms.ts`, `server/src/comms/summaries.ts`, `server/src/comms/people.ts`: the times of chats and mails, and the day of a call.
- `packages/shared/src/decision-policy.ts`, `packages/shared/src/types.ts`, `packages/shared/src/schemas.ts`: the reason to wait, stored with an item.
- `packages/shared/src/alerts.ts`, new, with its entry in `package.json`, `index.ts` and `README.md`: the words of every alert and what it offers.
- `server/src/services/alert-cards.ts`, new, in place of `connector-alert.ts`: the card of an alert and when it closes. `server/src/services/automation.ts`, `server/src/sync.ts`, `server/src/collectors/health.ts`, `server/src/linked-accounts/`, `server/src/connectors/sign-in/`, `server/src/services/push.ts`, `server/src/t3-host/`, `server/src/contexts/service.ts`, `packages/shared/src/sorting.ts`: the parts that find a fault and use them, and Check again. `server/src/t3-host/plan-checks.ts`, new: the plans that T3 calls signed out.
- `web/src/components/health/health-words.ts`: Health and the red bar say of an alert what its card says.
- `server/src/services/preferences.ts`, `server/src/index.ts`, `server/src/db.ts`, `server/src/services/decisions.ts`: rules, Reopen, closed cards, edited drafts.
- `web/src/components/inbox/`, `web/src/components/decision/`, `web/src/components/chat/`, `web/src/components/rich/`, `web/src/components/composer/`, `web/src/components/InboxView.tsx`, `web/src/components/CommandPalette.tsx`, `web/src/lib/card-kinds.ts`, `web/src/lib/closed-reason.ts`, `web/src/lib/api.ts`.
- `web/src/lib/open-in-t3.ts`, new: how a thread opens from this page. `web/src/App.tsx`, `web/src/components/comms/`, `web/src/components/environments/`, `web/src/components/side-panel.tsx`, `web/src/lib/comms-about.ts`, `web/src/lib/environments-api.ts`: the places that open one. `packages/shared/src/contracts/environments.ts`, `environments.schema.ts`, `server/src/adapters/t3-install.ts`: what the server says for that. `docs/t3.md`, `README.md`.
- `web/src/components/composer/useSendAtOnce.ts`, new: a button that sends at one press, never sends the same answer twice, and says where a message stands that does not go out by itself. `web/src/components/environments/MachineAway.tsx`, new: the line on a card whose machine does not answer. `web/src/components/ShortcutsModal.tsx`, `web/src/components/onboarding/`, `web/src/lib/sending.ts`, `DESIGN.md`, `docs/features.md`, `docs/shortcuts.md`: the same words there.
- `scripts/t3-rig/`, `scripts/t3-check/`, `scripts/lib/synthetic-app.mjs`: T3's own page in the rig, and a check that opens threads there.
- Two optional fields on stored cards and one on stored conversations, so an older page and an older database keep working.
- Tests: `server/src/__tests__/deadline-reading.test.ts`, `reason-to-wait.test.ts`, `message-times.test.ts`, `comms-summaries.test.ts` and `person-day.test.ts`, the tests whose times were Pakistan's, and `scripts/e2e-smoke.mjs`.
- Tests of alerts: `packages/shared/src/__tests__/alerts.test.ts`, `server/src/__tests__/plan-checks.test.ts` with `stand-in-t3.ts` and `t3-contract.ts`, `server/src/__tests__/alert-cards.test.ts`, `web/src/components/inbox/__tests__/alert-card.test.tsx` and `open-card.test.tsx`, `server/src/__tests__/sign-in-items.test.ts`, `linked-messages.test.ts`, `web/src/components/health/__tests__/health-words.test.ts`, and the tests that named the old words.
- Tests of the buttons: `web/src/components/inbox/__tests__/card-table.test.tsx`, new, which walks through every kind of card, `server/src/__tests__/decision-words.test.ts`, new, `web/src/components/decision/__tests__/logic.test.ts`, `refused-answer.test.tsx`, `linked-card.test.tsx`, and the tests that named the old buttons.
- Tests of the way to a thread: `web/src/lib/__tests__/open-in-t3.test.tsx` with `t3-state.ts`, `server/src/__tests__/open-in-t3.test.ts`, `t3-discovery.test.ts`, `t3-rig.test.ts`, `web/src/components/inbox/__tests__/phone-card.test.tsx`, and the tests that expected a link for T3's app everywhere.
- Out of scope: the list, notices and keys (`inbox-list-and-notices`), the reply box and its queue (`inbox-reply-followups`), and questions and approvals from T3 and cards of other machines (`one-kind-of-card`), which use the same table.
