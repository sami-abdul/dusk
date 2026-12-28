## Context
The reader requests one entry by name or searches a place for words. The service may refuse, ask for a pause or give only part of an answer.

## Decisions
Use fixed read operations, account generations and the existing sign-in sessions. Check the group before returning any result, including a cached entry. Take authorship from account IDs. Uncertain authors and programs count as other people. Reuse open entries for ten minutes. Leave the Inbox first in line.

## Risks
Names and numbers recur across accounts and repositories. Qualify each key by its source. Do not follow an address supplied by a search or a model.

## Search and comparison
Use the first message ID as the search key so the reader can compare later versions across tasks. GitHub searches separately quoted words and retries a miss with the strongest two. Plane matches text inside titles and project identifiers. Search up to three words separately and rank entries by how many matched. Reuse project names for ten minutes per account. With several possible clients, leave out an unknown project.
