## Why

A person answers a card with several items in their own words, such as "accept on all", while the agent is still at work. Nothing on the card changes. When the agent ends its run it repeats the same items, because it has not read the answer yet, and they come back as a new card. In one case this took 19 minutes.

Two rules decide today what such words settle. On a card for a sign-in, words that do not say "I signed in" leave everything open. On a card with decisions the same words close all of them, also those that they do not speak of. Neither can know what the person meant. The words have to be read.

## What Changes

- The person's words go to T3 at once, as before. At the same moment the plan that tidies for them reads which of the open items they settle. The send never waits for it.
- What is settled closes at once, with the person's words under it. When nothing is left, the card leaves the list, with Undo.
- An item that the words do not settle stays open, also when the rules would have closed it. So does everything that the plan is not sure of, and everything when the person asks something back.
- The item stays closed when the agent repeats it in a message that it wrote before it had read the answer. It comes back when the agent asks again after that, and when the message never reaches the agent.
- The same holds for an answer written in T3 itself, on this computer or on a linked one, and for several messages in a row.
- While it is read, the card says so. After about ten seconds it is as before, and an answer of the plan that comes later still counts.
- Without a plan that can read, the rules decide as before.

A reading sends nothing and presses nothing. It only closes in Dusk what the person's own words answered.

## Capabilities

### New Capabilities
- `answers-read-at-once`: what the person's own words settle on a card, who reads that, and when it comes back.

### Modified Capabilities

## Impact

- `packages/shared`: an answered item says that it was settled by words, and a card says that an answer is being read
- `server/src/answers/` (new): the question to the plan, the checks on what it says, and what becomes of the card
- `server/src/index.ts`, `sync.ts`, `db.ts` and `t3-host/`: where an answer goes out or comes in, and where a repeated ask is filed
- `web`: the card while it is read, the folded item, and the card that leaves
- `scripts/`: made-up answers with the right reading beside each, to try a real plan on
