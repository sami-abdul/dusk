## ADDED Requirements

### Requirement: One Default for Several Questions Stands Once
When several open questions of one list on a card have the same default, it SHALL stand once, whole, above the first of them, and those questions SHALL show no default and no button for it. In front of it SHALL stand which questions it is for: "both", "all" with their number, or the numbers that the questions show, and the first words of a question that no number names. Two defaults SHALL be the same only when the agent wrote them with the same letters, and they have the same time, the same press and the same second press. Where anything differs or cannot be known, each question SHALL keep its own default and its own button.

One press on that default SHALL do what a press on "Approve default" of each of these questions does, and the agent SHALL get the same words for each of them as without this rule. It SHALL NOT answer a question that has another answer, or for which the person has typed something, here or in the reply box. "Approve all defaults" SHALL leave out such a question too. A default that asks for a second press SHALL ask once for all of them.

When a plan has named all the words of a default for some of the questions that the message gives it to, the others SHALL NOT have it, also after these are answered and the plan reads the message again. Where it named less than all of them, every one of these questions SHALL have the whole default. A default that the agent wrote more than once SHALL stay with each of its questions. A question whose default goes SHALL keep its answer, and SHALL lose its time only when that stands in the default alone. A question that has a piece of a default SHALL keep the time of the whole.

#### Scenario: Two dates and a text
- **WHEN** an agent writes "1. New dates for the poster and for the flyer. 2. Send Dana the questions." and "Default: both dates stay as they are, and I review the page next.", and the plan makes two questions of the first point and names that default for these two
- **THEN** the card says "Default for question 1:" with the whole sentence and one "Approve default" above the first date
- **AND** the question about Dana shows no default, and stays open after that press

#### Scenario: The plan names it for none
- **WHEN** the plan reads the same message and names a default for no question
- **THEN** every question has the default

#### Scenario: No plan
- **WHEN** no plan has read a message with three points and one default
- **THEN** the card says "Default for all 3:" once, and one press chooses it for the three

#### Scenario: One is answered by hand
- **WHEN** the person types an answer to one of three questions and then presses "Approve default"
- **THEN** only the other two take the default, and the typed words stay

#### Scenario: It sends something
- **WHEN** the shared default is "I send both offers to the client"
- **THEN** one strip asks once more for all of these questions, and nothing went out yet

#### Scenario: What the agent reads
- **WHEN** the person takes "I keep the blue one" for the questions 1 and 2
- **THEN** the agent reads "1. Default: I keep the blue one" and "2. Default: I keep the blue one", as after a press on each

#### Scenario: Two files
- **WHEN** the default of question 1 is "I delete `logs/.log`" and that of question 2 is "I delete `logs/*.log`"
- **THEN** each stands with its question and has its own button

#### Scenario: A part of a default
- **WHEN** the default is "I take blue. I delete the old files." and the plan names only the first sentence, for one question or for both
- **THEN** both questions have both sentences, and a press asks once more

#### Scenario: Both dates are answered by hand
- **WHEN** the default is for the two dates, the person answers both, the agent writes once more, and the plan reads the message again and names the two dates or leaves them out
- **THEN** the question about Dana still has no default

#### Scenario: One sentence for each question
- **WHEN** the default is "Without an answer by 18:00 I take blue. I delete the old door files." and the plan names the first sentence for the colour and the second for the door
- **THEN** both questions are due at 18:00, and the door still is when the colour is answered
