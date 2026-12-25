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

### Requirement: An Approval Asked For Once More Is A New One
When an agent needs an answer for its next step, T3 can ask for it under the ID of the approval or the form before it. Dusk SHALL tell the two apart by the time that T3 gives each. One with a later time SHALL count as a new one, whatever became of the one before: its card SHALL be open, SHALL stand in front of the other questions of its thread, and SHALL alert once. This SHALL hold no matter whether T3's list, a read of the thread or its live news names it first, also for a later run of the agent, and also when Dusk was off or the machine was away in between. Its card SHALL show its own words, and SHALL wait for them when it is a form. News of one that is over SHALL open nothing, and only the whole list that T3 sends when Dusk connects again says that it waits after all. News of one that is over SHALL NOT close a later one either. Each sign-in has an ID of its own, so one that is over SHALL stay over whatever time T3 gives it. A card that never left the list SHALL stay there without a second alert. While nothing told Dusk that the first one was over, a card in Later SHALL stay there until its time.

#### Scenario: The person put the first one away
- **WHEN** the person puts the card of an approval away, and T3 asks for the agent's next step under the same ID with a later time
- **THEN** the card is open again with one alert, and a question that has its card meanwhile waits behind it

#### Scenario: The first one was given in T3
- **WHEN** an approval was given in T3, and a later run of the agent needs one under the same ID
- **THEN** it has a card and an alert, also when only T3's list names it

#### Scenario: Late news of the one before
- **WHEN** a row of T3's list or a read of the thread still names an approval that is over, with the time at which that one came up
- **THEN** no card opens, a question of the thread keeps its card, and a later approval under the same ID keeps its card too

#### Scenario: The machine is connected anew
- **WHEN** the person puts the card of an approval away, takes its machine out of Connections and connects it again, and T3 still waits for the same approval
- **THEN** its card stays away

#### Scenario: A form with other words
- **WHEN** T3 asks for a form under the ID of one before it
- **THEN** its card shows the words of the new form, and comes once those are there

#### Scenario: Nothing told Dusk that the first one was over
- **WHEN** the card of an approval is on the list, and after a break T3 asks for the next step under the same ID
- **THEN** the card is still on the list and does not alert again
