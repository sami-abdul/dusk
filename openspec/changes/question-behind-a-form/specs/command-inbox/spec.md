## ADDED Requirements

### Requirement: A Card Opened Again Holds Nothing Back
When the person puts a card away and later opens it again, no other question, closing lines or failed run of its thread SHALL wait behind that card any more. What got its card meanwhile SHALL stay on the list, also after the thread's next news and after Dusk started again, and what the agent asks later SHALL have a card at once. This SHALL hold for what T3 itself asks as well as for closing lines.

#### Scenario: An approval is opened again
- **WHEN** a question waits behind an approval, the person puts the card of the approval away, and then opens it again
- **THEN** both cards are open, and they still are after the thread's next news and after Dusk started again, without a second alert

#### Scenario: The agent asks something newer
- **WHEN** an approval whose card was opened again still waits, and the agent ends a message with closing lines that ask something
- **THEN** that question has a card next to the approval, and it alerts
