## MODIFIED Requirements

### Requirement: Per-Decision Matrix with Persisted Drafts
For an open card with decision items the Inbox SHALL show one row per item with the exact ask and the exact proposed default (`Agent will: ...`, `Agent will, once you approve: ...` for an irreversible default, or, without a default to take, `The agent waits for your answer` with the reason it gave, or `If you do not answer: ...` with its own words), SHALL offer per row only the choices the server accepts (`Use default` or `Approve`, `Override` with inline text, `Hold`, and `Done on my side` on `auth_grant` cards), SHALL offer `Take all defaults` only when every pending item is reversible with a default and `Use N safe defaults` on mixed cards without sending, SHALL keep the draft with the card's reply box in the browser, one copy for every open window, SHALL preview the exact outgoing reply, and SHALL send through `POST /api/cards/:id/decide` with `expectedAskMessageId` on every call and `expectedDefaultAction` on every `default` and `approve` choice.

#### Scenario: Mixed card sends one default and one override
- **WHEN** a card has item 1 with a reversible default and item 2 with no default, and the operator chooses `Use default` on item 1 and types an override on item 2
- **THEN** one `POST /api/cards/:id/decide` request carries `{ index: 0, choice: "default", expectedDefaultAction }` and `{ index: 1, choice: "override", overrideText }` with `expectedAskMessageId`

#### Scenario: Irreversible default needs explicit approval
- **WHEN** an item has a default that cannot be undone
- **THEN** the row offers `Approve` instead of `Use default`, the bulk `Take all defaults` control is not shown, and `Use N safe defaults` leaves that row unselected

#### Scenario: Draft survives leaving the card
- **WHEN** the operator selects choices on a card, opens another card, and returns
- **THEN** the earlier choices, override text, and note are restored

#### Scenario: Keyboard triage on a multi-decision card
- **WHEN** an open card has two or more pending decisions and focus is outside text fields
- **THEN** `1`-`9` focus a row, `D`, `O`, and `H` set the focused row, `⇧D` selects every safe default without sending, and `⌘↵` sends
