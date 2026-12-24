## Context

A row of the card had fixed buttons that depended on rules about wording. The answers of an item now come from two places: a plan has read the message and names them, or no plan has and the rules know a default, a yes or something to do.

## Decisions

1. **One list of answers.** `row.presses` holds what one press can answer, the first one first, with its label, the words for the agent and what it needs before it goes out. Where a plan has read the item they come from the reading, else from the rules. The row draws the list and knows neither. Rejected: a second row for items that were read, because every rule about sending would exist twice.
2. **A rule never hides a choice.** Free words and "Not now" stand on every question that waits, whatever was read. An answer that says the same as the default has no button of its own.
3. **One press sends only when nothing else rides along.** Text, files or a lane in the reply box would go out with it, so a press only chooses then, and Send shows all of it. The same holds for a yes to a question that no plan has read.
4. **The second press is a strip, not a dialog.** It stands under the question that it is about, with the agent's own words (`quote`) and the words that go out, never with the sentence of the plan, which a text in the message can bend.
5. **Nothing changes under a hand.** A reading that comes late, a row that the person's words settled and a day that moved wait until the pointer, the focus and any open menu have left the questions. The server refuses an answer to an older reading, so the page only holds back what it shows.
6. **"Not now" uses the store of a moved day.** A day from its menu is kept like one that the person wrote: under `moved`, laid over the item by the server, undone by the same route. Rejected: a field of its own, because the list, the alerts and Undo would each have to know two.
7. **A day comes in words to the agent, and "Do not act on this yet" stays.** Another Dusk that reads the thread knows the sentence and finds the day in it. Rejected: the date as `2026-12-29`, because people read the thread too.
8. **"Not now" has a menu, and is taken back there.** A second press on it opens the menu again with a line that takes the answer back. Rejected: a second press that lets go, as other answers have it, because the menu needs the press.
9. **A numbered line counts before a button.** The server takes it that way already, so the page shows it. Deleting the line does not bring the button back, because nobody would notice that press.
10. **Only the glass button sends for all.** "Approve all defaults" sends at one press where every question in view has a default that can be undone. It is the one glass button of the card, the others are plain.
11. **The number on the question counts, not its place.** An agent that goes on counting from its last message shows 4 and 5, and "2. blue" would then answer something that nobody sees as 2. A number that two questions share is left to the plan that reads the whole message. Rejected: the place as a second way, because the two disagree without a word.
12. **What the agent settled has its own word.** "Answered" would say that the person did it. The question folds with the agent's sentence and "Settled", and can still be answered, because a sentence can be read wrongly.
13. **An approval says what it approves.** It carries the words of the default that the card showed, for every default. The server refuses it when the agent plans something else by now. An empty text from an older page is taken for a default that says to wait, as before.
