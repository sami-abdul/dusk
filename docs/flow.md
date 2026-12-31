# Give Flow a list of work

Flow shows what your program plans to do, how far each point has come and which questions need you.

## Write the file

On the computer that runs Dusk, look for [`~/.config/command-inbox/workspaces.json`](settings.md). After a fresh install the file and its folder may not exist yet. If yours is in `~/.config/dusk/`, use that one, because a new file in `command-inbox` would hide it. This makes the folder and leaves one that exists as it is.

```sh
mkdir -p ~/.config/command-inbox
```

`nano ~/.config/command-inbox/workspaces.json` opens the file in the terminal, or a new one. `Ctrl+O` and then Enter saves it, and `Ctrl+X` leaves.

If the file does not exist yet, create it with these contents.

```json
{ "flowFile": "~/plans/flow.json" }
```

If the file already exists, add `"flowFile": "~/plans/flow.json"` inside its braces, with a comma between entries.

Restart Dusk.

```sh
sh ~/dusk/scripts/keep-running.sh start
```

Use a folder that both programs can read. Anyone who can open your Dusk can read the list. Leave out passwords and other secrets.

Have your program write the whole list as UTF-8 JSON to a new file beside `flow.json`. Close it, then rename it over `flow.json`. That way Dusk never sees half a list. Dusk checks for changes every 30 seconds. It follows a link to a file and reads no other file from that folder.

## Example

Replace `thread-shop` with the ID of a thread in your T3. Leave out `threads` for a list that nobody can answer through Dusk.

```json
{
  "version": 1,
  "made": "2027-03-02T09:00:00-08:00",
  "from": "Shop planner",
  "threads": { "lead": "thread-shop" },
  "products": [
    {
      "id": "shop",
      "name": "Web shop",
      "steps": ["Planned", "Built", "Waiting for review", "Reviewed", "In the test version", "Live"],
      "parts": [
        { "id": "cart", "name": "Cart and checkout",
          "asks": [{ "id": "ask-31", "question": "May the cart forget what is in it after a day?", "answers": [{ "label": "Yes" }, { "label": "No, keep it" }], "to": "lead" }] }
      ],
      "asks": [{ "id": "ask-30", "question": "Which language does the shop open in?", "answers": [{ "label": "The language of the browser" }, { "label": "English for everybody" }] }]
    }
  ],
  "points": [
    { "id": "cart-1", "part": "cart", "title": "The cart shows the postage before the last step", "state": "proven" },
    { "id": "cart-2", "number": "3.2", "part": "cart", "title": "Two people can pay for one order", "state": "stuck", "at": "Waiting for review", "since": "2027-02-26T09:00:00-08:00",
      "why": { "reason": "Tests are red", "text": "The test with two cards failed three times." }, "link": "https://github.com/northwind/shop/pull/12",
      "ask": { "id": "ask-12", "question": "Whose address is on the bill?", "advice": "The first payer's. The tax office wants one address.", "since": "2027-02-27T10:00:00-08:00",
        "answers": [{ "label": "The first payer's", "recommended": true }, { "label": "Both" }], "to": "lead" } },
    { "id": "job-7", "product": "shop", "title": "Move the pictures to the new store", "state": "being_built" }
  ],
  "questions": [{ "reason": "Tests are red", "question": "Shall the agent repair what is red and test again?", "answers": [{ "label": "Repair and test again", "recommended": true }, { "label": "Leave it for now" }] }],
  "changesMade": "2027-03-01T17:00:00-08:00",
  "groups": [{ "id": "small", "name": "Small repair", "advice": "Fix one or two files and test again." }],
  "changes": [{ "id": "141", "group": "small", "title": "Show the last order on the first page", "since": "2027-02-20T09:00:00-08:00", "why": { "reason": "Collides in one file" }, "link": "https://github.com/northwind/shop/pull/141", "gaveUp": true }]
}
```

## Fields

Use a date like `2027-03-02` or a timestamp like the ones above. Give each point, change and question a stable ID. Dusk reads a numeric ID as text, so `12` and `"12"` are the same ID. A missing list counts as empty.

| Where | Fields | If missing or wrong |
|---|---|---|
| File | `version` must be 1. `made` says when you wrote the file. | Dusk keeps the last good list. |
| File | `from` names your program. `changesMade` dates the open changes separately. | No program name or separate date. |
| File | `threads` maps names to T3 thread IDs. | Dusk drops invalid IDs. Without a thread you can still read the list. |
| `products` | Each product has an `id`, a `name`, ordered `steps`, `parts` and `asks`. | A missing or repeated ID costs the product. The ID can stand in for the name. Repeated steps count once. |
| `parts` | Each part has an `id`, a `name` and `asks`. | IDs must be unique across all products' parts. The same rules for names and IDs apply. |
| `groups` | Each group of changes has an `id`, a `name` and `advice`. | The same rules apply. Missing advice stays blank. |
| `points` and `changes` | Each has an `id` and a `title`. They share one set of IDs. | Dusk skips an entry without either field or with an ID it already used. |
| Point | Give a `part` or `product` ID. Set `state` to `proven`, `built`, `being_built`, `waiting`, `stuck` or `not_started`. | A known part wins, then a known product. Dusk skips a point without a place or a known state. |
| Point | `at` names the step reached. | Dusk drops a step outside the product's list. |
| Change | `group` names a group by ID. Set `gaveUp` to true if your program stopped trying. | Dusk skips a change without a known group. It assumes work continues. |
| Point or change | `number` refers to your own documents. `since` dates the last move. `why` holds a short `reason` and longer `text`. `link` starts with `https://`. | Only the missing or bad field stays out. Numbers may repeat. |
| `asks` on products and parts, or one `ask` on a point or change | Give each question its own `id` and `question`. `since` dates the question. | Dusk skips a missing or repeated ID or blank question. It keeps the work. A bad date costs only the date. |
| `questions` | A standard `question` for entries with a matching `why.reason`. Give it that `reason`. | Without both fields Dusk skips the question. An entry's own question takes priority. |
| Any question | `advice` explains a suggestion. `answers` gives each choice a `label` and can mark one `recommended` as true. `to` names a thread. | Dusk drops blank or repeated labels and keeps the first recommendation. Without `to` the first thread gets the answer. |

## Questions and answers

Keep the same question ID when you shorten the wording. Change the words only when you need to. Even with the same ID, new wording brings a pending answer back so the person can read the question again.

Give a new question a fresh ID, even if it belongs to a different product. A standard question offers a shortcut. Use an `ask` when an agent waits for a decision.

An answer can include a choice, typed words or both. Dusk uses the thread name on the card. If your program gives that name a new thread ID before the first attempt, the new thread gets the answer. Once Dusk has tried to send it, a new ID brings the answer back. Dusk never writes the answer into your file. Your program can remove a question once it has the answer.

## Read the page

Dusk shows Flow in its navigation once it has read a list. A view that would be empty has no tab. The time at the top says when your program wrote the list. It stands out after an hour, so have your program write the file again even when nothing changed. For a day without an hour that takes until the day after.

A point stuck at `Reviewed` stands between that step and the next one, because `at` names the step it reached. Steps of up to 21 letters fit on every screen.

Dusk puts the choices as buttons under a question, the recommended one first. It shows every text letter by letter as your file has it. An answer waits five seconds for **Undo** and then goes out once. If your program has written a newer list, an answer first waits until Dusk has read it, and goes out only if the question, its advice, the choices, the recommendation and the thread name are still the same. While Dusk cannot read the newest list, the card says so and holds its buttons. Dusk retries a pending answer for up to two minutes, then gives you back your words and tells you what went wrong. The question counts as answered for a day. If the list still has it then, it opens again. An answer that did not get through stays on the page for seven days with what you wrote, also when your program has taken the question off the list. A line at the top then leads to it, and to words you typed for such a question in this browser. **Delete** there is final and counts for this browser alone. When the list names no thread, the page shows the question and offers no answer. Entries that Dusk left out stand at the bottom of the page. Point at one, or move to it with the keyboard, to see why.

## Questions in Needs you

With all groups selected, open questions from agents appear under **Flow** at the end of **Needs you**. Each counts towards today's badge. A row says where the question belongs, what it is about and since when it waits. A standard question stays on the Flow page.

Press a row to answer right there, on the same card as in Flow. Words you typed on one stand on the other. The card closes at your press, the next one opens, and **Closed** keeps the question with your answer. If you press **Undo** or the answer fails to reach the thread, the card comes back, to **Later** if you answered it there. After a day it comes back quietly if your program still lists the question.

**Not now** puts a question into **Later** until 09:00 on the day you pick, even if your program changes the wording. The agent hears nothing of it. The card also closes when your program takes the question off the list, unless you are typing. Then it stays with your words and says that nothing can be sent.

The first list brings no alerts. Later, new questions from one reading share an alert. An answer that fails to reach the thread also alerts you. The same settings and quiet hours apply as for other decisions.

## Check what Dusk read

Open **Health** and expand **More checks on this computer**. Flow says when your program wrote the list. If the file disappears, access fails, the JSON object or its header is invalid, or the file exceeds 20 MB, Flow explains why and keeps the last good list in memory. Until the first good read, `GET /api/flow` returns 404.

A signed-in request to `GET /api/flow` returns `list`, the first 50 omissions with their reasons in `unread`, the total `unreadCount` and a revision called `rev`. Dusk ignores fields it does not know. When only `made` changes, the revision stays the same and the current date travels in the snapshot. The list keeps the date of its first reading at that revision.
