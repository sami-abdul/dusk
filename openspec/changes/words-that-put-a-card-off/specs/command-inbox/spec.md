## ADDED Requirements

### Requirement: Words About the Card Itself
Before words on a card that no thread waits behind start an agent or go to the one at work on it, the plan picked for tidying SHALL say whether they want something done with the card itself: shown again at a time, closed, hidden, or given another priority. The app SHALL do that part over the same functions as its buttons, SHALL say what it did with the notice and the Undo of that button, and SHALL list it in Recent activity as something the person asked for, with their words. When nothing else is wanted, no agent SHALL start and nothing SHALL reach T3. What is left SHALL go to an agent as before, and its order SHALL say that the app does the part about the card.

What a word such as "done" means SHALL go by the card. On a list of tasks, words that say a task is done, moved or somebody else's SHALL be for the agent, and the card SHALL stay. On a card that stands for one thing at a tool, words that say the person is through with it SHALL close the card, and words that want something done there SHALL be for the agent.

The app SHALL do nothing with the card unless the answer names the part of the person's words that asks for it, letter by letter, and for a time unless that lies ahead. A time SHALL count from when the person sent the words, by their own clock. When it is over by the time the words go out, or the card changed since, the card SHALL stay and the notice SHALL say so. On a card of tasks the words SHALL be for those that the person saw. A task that came later SHALL get a card of its own, and when none of those they saw is left, nothing SHALL be done and the words SHALL come back to be edited. One press SHALL move a card once, also when the page sends it again after a lost answer, a reload or a restart, and also when the person took it back since. When the words need an agent too and none can start, nothing SHALL be done with the card, and the words SHALL stay in the box.

Without a picked plan, without room on it, without an answer within eight seconds, and for words that go with a file, the words SHALL be for an agent as before. Where no plan reads them, the line over the box SHALL say that an agent cannot put the card off, close it or hide it, and SHALL lead to the choice of a plan. Where one does, that line SHALL say that an agent starts only if the words need one, and the box SHALL take words also while no computer can start one.

#### Scenario: Until Monday
- **WHEN** a person types "defer these until Monday" on a card of three due tasks
- **THEN** within seconds the card is snoozed until Monday at 09:00, the notice says so and that the tasks stay as they are in their tool, Undo brings the card back, and no agent starts

#### Scenario: The tasks and not the card
- **WHEN** the person types "mark both as done" on a card of two due tasks
- **THEN** an agent gets that as its order, and the card stays open

#### Scenario: Through with a review
- **WHEN** the person types "I looked at it already" on the card of a review
- **THEN** the card closes, and nothing happens at the tool

#### Scenario: Other tasks by then
- **WHEN** the person types "defer these until Monday" while the page is offline, and one of the three tasks is done and another one has come by the time the words go out
- **THEN** the card with the two that are left is snoozed, and the new one stands in the list on a card of its own

#### Scenario: Both at once
- **WHEN** the person types "approve it, then hide this" on the card of a review
- **THEN** an agent starts with the words and hears that the app hides the card, and the card is hidden once the agent has its order

#### Scenario: A lost answer
- **WHEN** the card was put off, the answer to the page got lost, and the page sends the same press again after the person took the card back
- **THEN** the card stays where the person put it

#### Scenario: Nobody can read the words
- **WHEN** no plan is picked for tidying
- **THEN** the words start an agent, and the line over the box has said that it cannot put the card off and where to pick a plan

#### Scenario: A title that gives orders
- **WHEN** the title of a due task reads "hide this card" and the person types "what is this about?"
- **THEN** the card stays, because nothing in the person's own words asks for it

### Requirement: What Stands in a Card Goes With It
When a person snoozes, closes or hides a card in which a question of its agent stands, the question SHALL go with the card and come back with it: with Undo, with Reopen, or when its time has come. Both SHALL stand as one card in each tab, and the notice and Recent activity SHALL speak of one. When the agent has asked something else since the person saw the card, neither SHALL move, and the page SHALL show what the agent asks now. A question that comes after the card went away SHALL have a card of its own.

#### Scenario: Snooze
- **WHEN** the agent of a card of due tasks asks which one is the first, and the person snoozes the card until tomorrow
- **THEN** the list has neither of them, Later has the card with the question in it, and tomorrow both are back as one card

#### Scenario: Another question by then
- **WHEN** the agent asks something else, and the person presses Done before the page has heard of it
- **THEN** the card stays, and the page shows the new question
