## Context

`runSyncPass` read Linear, Plane and every linked account with one `Promise.all` and filed all of it in one step. The slowest account set the pace, a throw while filing one tracker failed the sync, and a read that ran past its time limit went on in the background while the next one started.

## Decisions

- One reading line per account. A line holds at most one read, also after the time limit has passed, until the read has really ended. It keeps the time before which the service does not want to be asked again.
- A sync starts the lines that are due and gives them a short moment to answer, so quick services still land in the same pass. A later answer is filed on its own, in one step that touches only that account: its items, its cards, its Health row and its alert.
- Every answer is checked against the account that is connected when it is filed. An answer for an account that was changed meanwhile is dropped and read again.
- The start of a failure and of an incomplete read is stored in the database next to the sync's other marks, so a restart does not start the 15 minutes again. A gap longer than the window with nobody reading starts it again.
- Readers check every item on its own. An item without an ID makes the read incomplete, since nothing says which card it belongs to. Any other bad item is named by its ID, so its stored card stays.
- Workstreams keeps its own read of Linear and Plane, as it needs everybody's items and the Inbox only the person's. Both take the same answers for odd, from `server/src/collectors/tracker-answers.ts`.
- Workstreams keeps one line per tool as well, in `server/src/workstreams/service.ts`, and one for the GitHub CLI. The list of the page is put together from what each line brought last. Linear counts what a query costs: 3,000,000 points an hour for a person, and a page of the Workstreams query about 1,700. So one request stands for six seconds of rest, and one of Plane for three.
- Limits come from each company's public documentation: Linear 2,500 requests an hour, Plane 60 a minute, GitHub search 30 a minute, Slack by method and workspace, Missive 5 at once and 900 in 15 minutes, Outlook 4 at once. `Retry-After` and the reset headers set the wait.
- One read by ID checks all due alerts at once. It stays under the reader's argument limit like the other lists of IDs.

## Risks

- Items of a slow account appear a moment after the rest instead of with them. The Health row says when each account was last read.
- A sync that a person starts returns before slow accounts have answered. The screen gets their items through the live stream.
