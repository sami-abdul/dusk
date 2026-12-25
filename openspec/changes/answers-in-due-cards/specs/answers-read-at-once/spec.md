## MODIFIED Requirements

### Requirement: A Reading Does Nothing Else
A reading SHALL send nothing and press nothing. The plan SHALL get no tools, only the words of this one ask, of the answer and of what the person wrote about the same ask before. Links, keys, codes and what the person names as a password SHALL stay out of it, and a word that may be a password SHALL settle nothing. Neither SHALL what hangs on that word in the same sentence, nor a bare yes or no beside it. An answer in a part of the sentence that says nothing of the password SHALL count. It SHALL happen only while the person has agreed that the plan they picked reads what comes in for them. The words that anybody agrees to from now on SHALL name their answers. Nobody who agreed before SHALL be asked again: these are their own words, and they go to the plan they picked.

What the agent wrote SHALL NOT decide what the person's words settle, and what the agent only quotes SHALL NOT go to the plan.

#### Scenario: The agreement is taken back
- **WHEN** the person turns tidying off while an answer is being read
- **THEN** the reading stops, and nothing closes because of it

#### Scenario: Agreed before
- **WHEN** the person agreed to tidying before its words named their answers
- **THEN** the plan reads their answers too, and the card about tidying does not come up again

#### Scenario: A password in the answer
- **WHEN** a card has several items, and the person writes "the password is" and a word
- **THEN** the plan does not get that word, and the item that asks for it stays open until the person or the agent says more

#### Scenario: Without the password
- **WHEN** the agent asks for a password, and the person writes "go on without the old orders, the password is lost"
- **THEN** the plan does not get the last word, and the item is settled with "go on without the old orders"

#### Scenario: A yes beside a password
- **WHEN** the person writes "yes, the password is" and a word
- **THEN** the yes settles nothing, and nor would "publish it" in "publish it when the password is gone"

## ADDED Requirements

### Requirement: What the Agent of a Card Asks
What an agent asks in the card that it works on, such as a card of due tasks, SHALL be read, stay and go like a card of its own, including when it belongs to a hidden group or falls behind 60 newer closed cards. While the person is still busy with the card, a question that a plan has closed SHALL stay in it, and any older open question of the same thread SHALL stay visible in Open under its own card. After that it SHALL go with a notice (showing the person's words, or a neutral notice when a reading closed it without personal words), and the card SHALL stay. Undo SHALL open whichever card displays the question again.

When the agent asks something newer meanwhile, that SHALL take its place at once. Done, Snooze, Hide and Priority SHALL act on the card, whether the question stays or not.

#### Scenario: Writing on
- **WHEN** the agent of a card of due tasks asks two things, the person's words settle both, and the person already types more
- **THEN** both stay in the card with what is typed, and go once that is sent or taken back

#### Scenario: Taken back
- **WHEN** the question has gone, and the person presses Undo in the notice "Your answer settled this question"
- **THEN** it stands in the same card again, open

#### Scenario: Done with the card
- **WHEN** the person presses Done on the card while the question only stays for them
- **THEN** the card goes to Closed
