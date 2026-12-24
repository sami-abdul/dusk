## MODIFIED Requirements

### Requirement: Per-Decision Matrix with Persisted Drafts
For an open card with decision items the Inbox SHALL show one row per item with the exact ask and the exact proposed default (`Agent will: ...`, `Agent will, once you approve: ...` for an irreversible default, `The default is: ...` or `Once you approve: ...` for one that only answers the question, or, without a default to take, `The agent waits for your answer` with the reason it gave, or `If you do not answer: ...` with its own words). It SHALL offer per row only the choices the server accepts: `Take default`, or `Approve` when the default cannot be undone or the agent waits for a yes, or `I did it` when the item is a step of the person, and none of these when only words answer it; `Something else` beside a default and else `Answer`, both with inline text; and `Not now`. `Take default` on the only open item SHALL send at one press. The Inbox SHALL offer `Take all defaults` only when several items are open, each is reversible with a default and no row holds words of the operator, and `Use N safe defaults` on mixed cards without sending. It SHALL keep the draft with the card's reply box in the browser, one copy for every open window, SHALL show the words that go out before they do, and SHALL send through `POST /api/cards/:id/decide` with `expectedAskMessageId` on every call and `expectedDefaultAction` on every `default` and `approve` choice.

#### Scenario: Mixed card sends one default and one override
- **WHEN** a card has item 1 with a reversible default and item 2 with no default, and the operator chooses `Take default` on item 1 and types an answer on item 2
- **THEN** one `POST /api/cards/:id/decide` request carries `{ index: 0, choice: "default", expectedDefaultAction }` and `{ index: 1, choice: "override", overrideText }` with `expectedAskMessageId`

#### Scenario: The default of the only open item
- **WHEN** one item is open, its default can be undone, and the operator presses `Take default`
- **THEN** the answer goes out at that press, and the button says `Sent` once it is out
- **AND** when it did not go out the button says `Not sent`, and the next press sends the same message again, or a new one in its place when the item was answered elsewhere since

#### Scenario: The default behind a message that was not sent
- **WHEN** an earlier message of the card was not sent and the operator presses `Take default`
- **THEN** the button says `Waiting`, a notice says that the earlier message has to be sent or removed first, and the default goes out once after it

#### Scenario: Something was added after the default was not sent
- **WHEN** `Take default` did not go out, the operator writes a note, attaches a file or picks a lane, and presses it again
- **THEN** nothing goes out, the note, the files and the lane stay in the box, and a notice points to `Edit` on the earlier message, which brings both together

#### Scenario: Irreversible default needs explicit approval
- **WHEN** an item has a default that cannot be undone
- **THEN** the row offers `Approve` instead of `Take default`, the bulk `Take all defaults` control is not shown, and `Use N safe defaults` leaves that row unselected

#### Scenario: A step of the operator
- **WHEN** an agent asks the operator to sign in somewhere
- **THEN** the row offers `I did it`, `Answer` and `Not now`, and nothing to approve
- **AND** the agent reads `I did it.`, or `1. Done.` for one of several steps, which no other server takes for all of them

#### Scenario: Draft survives leaving the card
- **WHEN** the operator selects choices on a card, opens another card, and returns
- **THEN** the earlier choices, the typed answers and the note are restored

#### Scenario: Keyboard triage on a multi-decision card
- **WHEN** an open card has two or more pending decisions and focus is outside text fields
- **THEN** `1`-`9` focus a row, `D` chooses its first answer, and nothing where only words answer it, `O` opens the field for an answer, `H` chooses `Not now`, `⇧D` selects every safe default, and only `⌘↵` sends
