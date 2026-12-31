# @dusk/shared

Types and rules that the server and the web app have to agree on.

| Import | Holds |
|---|---|
| `@dusk/shared` | Everything below except the schemas, the reader of Markdown and the rules for Flow |
| `@dusk/shared/brand` | Product name, links, colours, logo, install manifest |
| `@dusk/shared/types` | API types, live events, host capabilities, and the contracts for access, asks, environments, onboarding, alerts in open pages, connectors, contexts, tracker workstreams, found workstreams, the maintenance agent, the people in Comms and Flow |
| `@dusk/shared/schemas` | A Zod schema for each type, and the request bodies the server accepts |
| `@dusk/shared/groups` | Under which groups of Workstreams a card, a thread or a message shows |
| `@dusk/shared/hide-target` | What a rule goes by that hides later cards like one |
| `@dusk/shared/maintenance-examples` | What an empty chat with the maintenance agent offers to say |
| `@dusk/shared/comms-people` | Which conversations in Comms are one person, and who has the next move |
| `@dusk/shared/flow` | Where each entry of a Flow list stands, who gets an answer to it, and the words for both |
| `@dusk/shared/sorting` | Queue order, deadlines and urgency |
| `@dusk/shared/when-needed` | When the person is needed next: day headings, time-zone clocks, date-only chips, Today vs No date, and midnight rollover |
| `@dusk/shared/alerts` | Which checks are alerts, what an alert says and offers, and when it closes |
| `@dusk/shared/badges` | The counts in the sidebar |
| `@dusk/shared/decisions` | Hashes that tie an answer to the exact question or draft it was given for |
| `@dusk/shared/decision-policy` | Which asks need a person |
| `@dusk/shared/words-to-say` | The words in quotation marks that an ask wants to hear, each a button |
| `@dusk/shared/drafts` | How a draft stands in an agent's message, and which drafts a card shows |
| `@dusk/shared/reply-context` | The context added to a reply |
| `@dusk/shared/state-changes` | What changed between two states of the app, and how a page applies it |
| `@dusk/shared/git-ref` | Which names a new thread may start its branch from |
| `@dusk/shared/later-activity` | The question asked before a draft is sent when something came after it |
| `@dusk/shared/long-text` | How a very long message is cut for a card and for a page |
| `@dusk/shared/markdown` | What a text in Markdown says in one line, and how marks that were left open are closed |
| `@dusk/shared/markdown-limits` | How much work a text may be for the reader of Markdown, before it shows as it was written |
| `@dusk/shared/moves` | What counts as moving an item to another day, and which texts name a day |
| `@dusk/shared/restart` | What the server says about starting itself again |
| `@dusk/shared/t3-asks` | What an agent asks with T3's own form, and what counts as an answer |
| `@dusk/shared/t3-approvals` | What an agent asks leave for, and what can be answered to it |
| `@dusk/shared/t3-sign-ins` | What T3 asks for on its card for a sign-in, a key or another machine, and what a person gives for it |
| `@dusk/shared/whatsapp` | The states of the WhatsApp connection on a Mac, and its chat list |
| `@dusk/shared/about` | What the server says about the version that runs |

## Rules

- **No Node or browser APIs.** The build has neither set of types, so using one fails to compile.
- **Zod stays behind `/schemas`.** The web app does not import that path, so its bundle holds no validation library.
- **The parser of Markdown stays behind `/markdown`.** The web app loads it with the part that draws a message.
- **A type and its schema change together.** `pnpm typecheck` fails when they differ.
- **Each feature edits its own contract files** in `src/contracts/`: `access`, `asks`, `environments`, `needed`, `onboarding`, `page-alerts`, `connectors`, `sign-in`, `contexts`, `workstreams`, `found-workstreams`, `maintenance`, `comms` or `flow`. The Flow list and answers live in `flow.ts` and `flow.schema.ts`. All but `connectors` and `sign-in` have a `.schema.ts` beside them.
- **Never give a contract a credential field.** Schemas drop fields they do not know, which keeps a token that was attached by mistake out of a response. A request may carry one, such as a pairing code or what a person types for a sign-in that T3 asks for. The server never answers with it.

`dist/` is built by `pnpm install` and by the root scripts. After an edit, run `pnpm build:shared` or keep `pnpm dev` running.
