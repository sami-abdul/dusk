## ADDED Requirements

### Requirement: A Card Opened Again Holds Nothing Back
When the person puts a card away and later opens it again, no other question, closing lines or failed run of its thread SHALL wait behind that card any more. What got its card meanwhile SHALL stay on the list, also after the thread's next news, after Dusk started again, and when the thread was archived in T3 and is back. What the agent asks later SHALL have a card at once. This SHALL hold for what T3 itself asks as well as for closing lines. When an approval or a form is over and T3 then waits for the same one once more, its card SHALL stand in front again.

#### Scenario: An approval is opened again
- **WHEN** a question waits behind an approval, the person puts the card of the approval away, and then opens it again
- **THEN** both cards are open, and they still are after the thread's next news and after Dusk started again, without a second alert

#### Scenario: The agent asks something newer
- **WHEN** an approval whose card was opened again still waits, and the agent ends a message with closing lines that ask something
- **THEN** that question has a card next to the approval, and it alerts

#### Scenario: The thread is archived and comes back
- **WHEN** a question stands next to closing lines or an approval whose card the person opened again, and the thread is archived in T3 and comes back
- **THEN** both cards are open again

### Requirement: A Question Knows Its Run
Dusk SHALL keep with a question in plain words which run of its thread asked it, for as long as the question stands. What the question waits behind SHALL NOT change because T3 no longer sends its message. So a question that stands next to the report of an earlier run that failed SHALL stay there.

#### Scenario: The agent goes on for long
- **WHEN** the report of a failed run and the question of a later run both have a card, the agent goes on by itself until T3 sends neither message any more, and Dusk starts again
- **THEN** both cards are still open, without a new alert
