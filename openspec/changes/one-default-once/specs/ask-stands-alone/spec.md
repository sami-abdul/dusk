## ADDED Requirements

### Requirement: One Default for Several Questions Stands Once
When several open questions of a card have the same default, it SHALL stand once, whole, below the last question that it is for, and those questions SHALL show no default and no button for it. In front of it SHALL stand which questions it is for: "both", "all" with their number, or the numbers that the questions show, and the first words of a question that no number names. One press on "Approve default" there SHALL take it for each of these questions that has no answer yet, no other answer chosen and no words typed for it. A question that the person opened again to change its answer SHALL count as one without an answer. That press SHALL send where "Approve all defaults" would, and else choose. A default that asks for a second press SHALL ask once for all of them. A question that the person moved to another day SHALL not be taken along: it SHALL keep a button of its own and name the question that has the same default. "Approve all defaults" SHALL NOT stand beside a line that does the same. Two different defaults, and the default of a single question, SHALL stand with their questions.

When a plan has read the message, a question for which it named no default SHALL show none, and a press on the default of others SHALL NOT answer it. The default of the message SHALL come back to the questions only where the plan named it for none of them. Where it named a part of it, the whole SHALL stand with the questions that it named the part for. A default that the agent wrote for each question SHALL stay with each. An answer SHALL stay with its question when that no longer shows a default.

The reply SHALL hold the words of a default that several answers take once. Every other question that takes it SHALL have a line of its own, behind that one, which names the question as any answer does and says that it takes this default too.

#### Scenario: Two dates and a text
- **WHEN** an agent writes "1. New dates for the poster and for the flyer. 2. Send Dana the questions." and "Default: both dates stay as they are, and I review the page next.", and the plan makes two questions of the first point and names that default for these two
- **THEN** the card says "Default for question 1:" with the whole sentence and one "Approve default" below the second date
- **AND** the question about Dana shows no default, and stays open after that press

#### Scenario: The plan names it for none
- **WHEN** the plan reads the same message and names a default for no question
- **THEN** the default stands once, for all of them

#### Scenario: No plan
- **WHEN** no plan has read a message with three points and one default
- **THEN** the card says "Default for all 3:" once, and one press sends it for the three

#### Scenario: One is answered by hand
- **WHEN** the person types an answer to one of two questions and then presses "Approve default"
- **THEN** only the other one takes the default, and the typed words stay

#### Scenario: It sends something
- **WHEN** the shared default is "I send both offers to the client"
- **THEN** one strip asks once more for all of these questions, and nothing went out yet

#### Scenario: What the agent reads
- **WHEN** the person takes "I keep the blue one" for the questions 1 and 2
- **THEN** the agent reads "1. Default: I keep the blue one" and "2. Take this default too."
- **AND** another Dusk that reads the thread counts both questions as answered
