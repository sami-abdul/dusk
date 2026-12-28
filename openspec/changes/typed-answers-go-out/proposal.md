## Why
A person types an answer to one part of a question and puts another question off. Meanwhile the plan reads the card again and cuts the questions another way, and Send fails with "Question 1 changed meanwhile". Every further Send ends with "Nothing was sent. An earlier message already answers this", and nothing says why the first one failed. The words never reach the agent.

## What Changes
- A typed answer and a "Not now" go out as long as the agent's message is the same, however the plan cut it meanwhile. They name the words of the agent that the person had before them, and the server takes those words from the message itself.
- On the card they settle each question whose words lie within what was answered. A question that also asks something else stays open.
- A message that was not sent gives way to a new Send that covers it. Typed words that are only in the old one can be copied from the notice that says "sent".
- When the old message holds more, nothing goes out, and the notice says why that one failed and has a button that brings it back into the box.
- A message that may have arrived still blocks. A button that the plan offered, a default, an approval and "Done" stay refused after another reading.

## Capabilities
### New Capabilities
- `typed-answers` covers how words that a person typed for a question reach the agent when the card or an earlier Send stands in the way.

## Impact
The decide route of the server, both over a link and through T3 on this computer. The Send of a card in the web app. An answer carries one more field, the agent's words that the person saw. There is no new screen and no new setting.
