## Why

Rules made of words decide today what an agent asks the person for, which answers fit, and what the default does. Agents and people write in more ways than rules can know. A message that offers `reply "amend rule 9" or "no rule 9 change"` gets the buttons Override and Defer. A card says "Nora still hasn't had the text, please send it", and the text stands in an earlier message of the thread, so nobody knows which text is meant. Two matters in one sentence become one item with one default.

The person has picked a plan that tidies for them. It can read such a message as a person would.

## What Changes

- The picked plan reads each conversation in which an agent asks for something, as it stands now: what it is about, each thing to do on its own, the answers that fit, what happens without an answer, and until when. The card shows that. What a later message settled waits no more.
- Each item stands alone. What it points at, such as the text to send, the question with its options or a link, stands on the card word for word. When the thread does not hold it, the card says so, and one press asks the agent for it.
- The plan only points at words in the thread. Code checks that they are there, cuts them out, and writes what a button says and sends. So no word, number or address can change on the way.
- It says when the person is needed for each item, and when an agent will need them next although it asks nothing now. The newest word counts, so an ask that the person moved to Tuesday is for Tuesday.
- It also says what the agent has finished for the person, and how to look at it, for Workstreams.
- An answer names the reading it was given for, and the server checks it. One that reaches a person, money or an access, or that cannot be taken back, needs one more press.
- The rules stay. They serve until the plan has read the message, without a plan, and when a reading does not hold.
- A time with the name of a city is read in the zone of that city.

A reading sends nothing and presses nothing.

## Capabilities

### New Capabilities
- `asks-read-by-the-plan`: what the picked plan reads in a message with an ask, how that is checked, when it is read, and how an answer to it is taken.

### Modified Capabilities

## Impact

- `packages/shared`: the shape of a reading on a card and its items, the shape of "when needed" that all of Dusk uses, and `offered` as a kind of answer
- `server/src/asks/` (new): the question to the plan, the checks on what it says, and the store of what was read
- `server/src/collectors/`: the message that a card came from, and the city times in `deadlines.ts`
- `server/src/services/decisions.ts`: an offered answer, checked against the reading that the server holds
- `web`: the card (its own change), and the preview of what an answer sends
- `server/src/asks/compare.ts`: for a list of asks, what the rules show and what the reading shows
