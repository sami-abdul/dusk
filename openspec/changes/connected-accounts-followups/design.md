## Context

`runSyncPass` read Linear, Plane and every linked account with one `Promise.all` and filed all of it in one step. The slowest account set the pace, a throw while filing one tracker failed the sync, and a read that ran past its time limit went on in the background while the next one started.

## Decisions

- One reading line per account. A line holds at most one read, also after the time limit has passed, until the read has really ended. It keeps the time before which the service does not want to be asked again.
- A sync starts the lines that are due and gives them a short moment to answer, so quick services still land in the same pass. A later answer is filed on its own, in one step that touches only that account: its items, its cards, its Health row and its alert.
- Every answer is checked against the account that is connected when it is filed. An answer for an account that was changed meanwhile is dropped and read again.
- The start of a failure and of an incomplete read is stored in the database next to the sync's other marks, so a restart does not start the 15 minutes again. A gap longer than the window with nobody reading starts it again.
- Readers check every item on its own. An item without an ID makes the read incomplete, since nothing says which card it belongs to. Any other bad item is named by its ID, so its stored card stays.
- Limits come from each company's public documentation: Linear 2,500 requests an hour, Plane 60 a minute, GitHub search 30 a minute, Slack by method and workspace, Missive 5 at once and 900 in 15 minutes, Outlook 4 at once. `Retry-After` and the reset headers set the wait.
- One read by ID checks all due alerts at once. It stays under the reader's argument limit like the other lists of IDs. A check that fails counts as not tried.

The readers, written on `fix/connected-accounts-readers`:

- A later page that fails keeps the pages before it. The read then counts as incomplete.
- An odd item that names itself is only noted in Health. Reads that are cut short, hold an item without a name, or fail, alert after 15 minutes, for every account.
- Nothing alerts while no account at all answers, since then this computer is offline.
- Plane is read at a third of its limit, because other tools may use the same key. It waits out a 429 up to four times. Its lists are followed for up to 100 pages.
- Plane projects the key's owner is no member of are skipped without a word. Counted as failures, one public project stopped all of Plane and asked for a new sign-in.
- A key that is refused in the middle of a read is renewed once. A renewal that got no answer asks for no new sign-in.

Closed cards, still to write there:

- A GitLab to-do without a link finds its older card only by the `todo-N` form of its ID, with the same title and no link on the card. The lower-case form of the site is never tried, since two GitLab paths may differ in letter case alone.
- Each card keeps a short hash of the account that read it. A closed card may open again only after a read of the same site and the same account, never after a Disconnect. Open and snoozed cards close as before.

Messages and alerts, still to write:

- Slack no longer needs its four-second limit or its four reply slots, since nothing waits for it. One thread is asked once in each window, a channel mention always gets its turn, and a history read goes on where it stopped.
- Group direct messages need the scope `mpim:read`. Without it Slack is read as before and Health says what is missing.
- When the saved sign-ins cannot be opened, the text names the file and the next step. An error while one account's answer is filed is that account's own failure, not this one.

## Risks

- Items of a slow account appear a moment after the rest instead of with them. The Health row says when each account was last read.
- A sync that a person starts returns before slow accounts have answered. The screen gets their items through the live stream.
