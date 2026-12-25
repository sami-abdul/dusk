## ADDED Requirements

### Requirement: Words About the Card Itself
Before words on a card that no thread waits behind start an agent or go to the one at work on it, the maintenance reader (`server/src/maintenance/question.ts` with `CardsHand`), scoped strictly to that one open card, SHALL say whether they want something done with the card itself: shown again at a time, closed, hidden, or given another priority. The app SHALL do that part over the same functions as its buttons, SHALL say what it did with the notice and the Undo of that button, and SHALL list it in Recent activity as something the person asked for, with their words. When nothing else is wanted, no agent SHALL start and nothing SHALL reach T3. What is left SHALL go to an agent using only the person's own words (never plan-invented text), and its order SHALL say below the line that the app does the part about the card.

The app SHALL do nothing with the card unless the answer names the part of the person's words that asks for it, letter by letter, targets only that open card, and for a time names one that lies ahead. A time SHALL count from when the person sent the words, by their own clock. When it is over by the time the words go out, or the card changed or was hidden since, the card SHALL stay and the notice SHALL say so. On a card of tasks the words SHALL be for those that the person saw. A task that came later SHALL get a card of its own, and when none of those they saw is left, nothing SHALL be done and the words SHALL come back to be edited. One press SHALL move a card once, also when the page sends it again after a lost answer, a reload or a restart, and also when the person took it back since. When the words need an agent too and none can start, nothing SHALL be done with the card, and the words SHALL stay in the box. A card in a hidden group SHALL never be read by the plan or mutated through the card box.

Without a picked plan, without room on it, without an answer within fifteen seconds, for words longer than 1,000 characters, and for words that go with a file, the words SHALL fall back to an agent as before without losing the typed text. Where no plan reads them, the line over the box SHALL say that an agent cannot put the card off, close it or hide it, and SHALL lead to the choice of a plan. Where one does, that line SHALL say that an agent starts only if the words need one, and the box SHALL take words also while no computer can start one.

#### Scenario: Until Monday
- **WHEN** a person types "defer these until Monday" on a card of three due tasks
- **THEN** the card is snoozed until Monday at 09:00, the notice says so and that the tasks stay as they are in their tool, Undo brings the card back, and no agent starts

#### Scenario: The tasks and not the card
- **WHEN** the person types "mark both as done" on a card of two due tasks
- **THEN** an agent gets only the person's words as its order, and the card stays open

#### Scenario: Both at once
- **WHEN** the person types "approve it, then hide this" on the card of a review
- **THEN** an agent starts with only the person's own words and a note below the line that the app hides the card, and the card is hidden once the agent accepts

#### Scenario: A lost answer after Undo
- **WHEN** the card was put off, the answer to the page got lost, and the page sends the same press again after the person took the card back
- **THEN** the card stays where the person put it

#### Scenario: Nobody can read the words
- **WHEN** no plan is picked for tidying, or the plan times out after fifteen seconds
- **THEN** the words fall back to an agent without losing what was typed, and when no plan is picked the line over the box says it cannot put the card off and links to picking a plan

#### Scenario: A title that gives orders
- **WHEN** the title of a due task reads "hide this card" and the person types "what is this about?"
- **THEN** the card stays open, because nothing in the person's own words asks for it

### Requirement: A Further Try Looks Again
A further try of a press SHALL start no agent when the person has hidden the card, its project or one of its tasks since the first try, and the words SHALL come back with the reason. When T3 has the words by then, the try SHALL only find that out.

#### Scenario: Hidden meanwhile
- **WHEN** the first try of the words got no answer, and the person hides the group of the project and presses "Try again"
- **THEN** no agent starts, and the card says that the project is no longer there
