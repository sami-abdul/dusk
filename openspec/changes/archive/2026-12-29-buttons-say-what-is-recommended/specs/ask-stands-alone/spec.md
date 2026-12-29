## ADDED Requirements

### Requirement: What Only Waits Is No Choice
A default by which the agent only waits or leaves things as they are until it has an answer SHALL have no button, whether a plan or the rules say so. The line below the question SHALL say "Until you answer:" and the agent's own words. "Approve all defaults" SHALL leave such a question out, and it SHALL stay open then. Where several questions share such a default, the line SHALL stand once above them and say which ones it is for. A default that names a time at which the agent goes on, or a step that it takes, SHALL keep its button, and so SHALL one that goes on with something, such as "keep on paying", or whose "until" or "before" names no word of the person. In doubt it keeps its button.

#### Scenario: The default is the opposite of the recommendation
- **WHEN** an agent writes "My recommendation: Move this to tomorrow and set aside an hour for the remaining photos.", "Needs operator: Approve the recommendation or override it." and "Default: Keep due today until you decide."
- **THEN** the card has no "Approve default", and says "Until you answer: Keep due today until you decide."

#### Scenario: One for two questions
- **WHEN** two questions share the default "Neither is built until you say so."
- **THEN** "Until you answer, for both:" and those words stand once, without a button

#### Scenario: All defaults together
- **WHEN** two of three questions have a default that does something, and the third one's only waits
- **THEN** "Approve all defaults" chooses those two, and the third question stays open

#### Scenario: It does something later
- **WHEN** the default says "wait until 18:00, then use the small plan", or "keep on paying for the ads until you decide"
- **THEN** "Approve default" stays

### Requirement: What the Agent Recommends Comes First
The answer that the agent recommends SHALL stand first, as the strong button, with the word "Recommended". A plan SHALL name that answer and the sentence in which the agent says so. It counts only when the agent says that sentence itself, in the message that asks or in a later one, and when it is more than the question or the default. The newest word of the agent SHALL count, and in doubt no answer is recommended. Without a plan only a mark in so many words counts: "(recommended)" behind an answer, or a sentence that itself tells the person to approve "the recommendation". That sentence is no question and names nobody else's. A sentence that a plan names SHALL recommend something in its words, or stand below a heading that does, and one with "not", "never" or "against" there recommends nothing. Where the agent recommends what its default does, "Approve default" SHALL carry the word, and there SHALL be no second button for it. Where it recommends something else, that answer SHALL come first and the default behind it. What goes out SHALL name the recommendation, never the default.

#### Scenario: A yes to the recommendation
- **WHEN** a plan has read the message about the photos
- **THEN** the first button is "Yes" with "Recommended", then "No", "Something else" and "Not now"
- **AND** a press on it tells the agent "Yes, as you recommend."

#### Scenario: Another default
- **WHEN** an agent recommends "blue" and writes "Default: I take green at 18:00."
- **THEN** "Blue" stands first with "Recommended", and "Approve default" stands behind it with those words and that time

#### Scenario: No sentence says it
- **WHEN** the plan names an answer and no sentence of the agent, or the words of a mail that the agent cites
- **THEN** no button says "Recommended"

### Requirement: A Quoted Word Is a Button
A word in quotation marks that the agent asks the person to say SHALL be a button, also before a plan has read the message and without one. The button SHALL have the word with a capital, and the agent SHALL get the word as it stands there. "Something else" and "Not now" SHALL stand beside it. A quoted word that is the name of something, somebody else's, or meant for somebody else SHALL be none, and neither SHALL the word that tells of a step the person has done: "Done" says that one. Without a plan the press SHALL ask once more unless all that stands behind the word is one piece of the agent's own work: a further clause, an amount or a receiver there makes it ask.

#### Scenario: Fix it
- **WHEN** no plan has read `Say "fix it" to have the repair built.`
- **THEN** the question has "Fix it", "Something else" and "Not now", and one press sends `fix it`

#### Scenario: Nobody knows what it sets off
- **WHEN** no plan has read `Say "go" to start the trial.`
- **THEN** a press on "Go" opens the strip, and nothing went out yet

#### Scenario: More stands behind the word
- **WHEN** no plan has read `Say "fix it" to have the repair built: the page is sent to all buyers.` or `Say "go" to have the roof repaired for 400 euros.`
- **THEN** a press asks once more

#### Scenario: No answer
- **WHEN** an agent writes 'The button "Send" is broken, say when I may look at it' or 'Reply with the text "See you at ten" to Robin'
- **THEN** no button has those words

#### Scenario: The reading comes after the press
- **WHEN** the person has chosen "Fix it" among several questions, and the reading that comes then has that word too
- **THEN** the answer stays chosen, and goes out as `fix it`

## MODIFIED Requirements

### Requirement: An Approval Names the Default It Saw
An approval of a default SHALL carry the words of that default as the card showed them, also for a step of the person, and from a page of before that still has a button for a default that says to wait. Where the agent plans something else by now, nothing SHALL go out, and the card SHALL show the new default.

#### Scenario: Another plan by now
- **WHEN** the card shows "Default: use the old list", the agent writes "Default: skip the import" at that moment, and the person presses "Approve default" on what the card still shows
- **THEN** the agent gets no approval, and the card shows "skip the import"
