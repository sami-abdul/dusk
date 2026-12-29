## Why

Whoever connects a mailbox gets "Reply: ..." cards for newsletters, receipts and sales mails from strangers. Dusk makes the card before a plan has read the mail, never sees the marks of a list on an unread mail, and keeps the card against the plan's "no" whenever the mail holds a question. A sales mail always does.

## What Changes

- The headers of unread mails are read once a trial has shown that this leaves them unread. Newsletters then go before a card or a plan.
- The plan learns whether the person ever wrote to the sender. The address itself never goes to it.
- The question to the plan has a rule for mail.
- For a sender the person never wrote to, the plan's "no" counts also when the mail asks something or is long. Everybody else keeps today's protection.
- The Inbox card of a new mail comes once the plan says that somebody waits, or at once without a plan, or after ten minutes. Until then the mail stands in Comms.

## Capabilities

### Modified Capabilities
- `zoho-mail`: the headers of unread mails, and whether the person ever wrote to a sender
- `background-tidying`: what the plan is told about a mail, when its "no" counts, and when the card comes

## Impact

- `server/src/linked-accounts/zoho-mail.ts`, `connectors/zoho/`: two more kinds of reading with the rights that are there
- `server/src/comms/turn-question.ts`, `turn-reading.ts`, `turns.ts`: the rule, the fact and the guards. Waiting conversations are read once more after the update
- `server/src/linked-accounts/account-reads.ts`, `db.ts`: the mark on a mail that nobody judged yet, and the one place that makes its card
- `packages/shared`: two optional fields
