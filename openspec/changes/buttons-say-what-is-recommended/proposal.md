## Why
An agent recommends one thing and says that it leaves all as it is until it has an answer. The card then has "Approve default" as its first button, for the thing that nobody recommended. And where an agent writes `Say "fix it" to have the repair built`, the person has to type that word.

## What Changes
- A default that only waits has no button. The line below the question says "Until you answer:" and the agent's words.
- The answer that the agent recommends stands first and says "Recommended". The plan names that answer and the sentence that says so. The rules know it only where the agent marks it in so many words.
- A word in quotation marks that the agent asks for is a button before a plan has read the message, and without a plan.

## Capabilities
### Modified Capabilities
- `ask-stands-alone`: which buttons a question has, and in which order.

## Impact
The question to the plan gets one more field, so each open card is read once more after the update. What was answered stays answered: no mark of a question changes. A page or a server from before the update can still agree with a default that waits.
