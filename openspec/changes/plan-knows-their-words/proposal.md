## Why

The person can say what a workstream or a group is about, and take one out of the list. A plan that sorts the work knows nothing of either. So it goes by titles where the person has already said it better, and can offer what they threw out.

What they changed was also mixed into what is kept of the plan's answer. So a change that they took back after an answer could leave something behind.

## What Changes

- The plan reads what the person wrote about a workstream or a group, beside the names. It counts more than any title: a text that says where something belongs can join two rows or move one to another client. It still puts nothing over the border of a group that is kept apart, and moves nothing that the settings file names itself.
- The plan is told what the person took out of the list: what is over, and what was no piece of work. It does not come back, and nothing else gets its name.
- A new or changed text has the plan sort again, some seconds after the last one and at most once a minute. What the text is about may change then, and everything else stands as it was. Who tidies only by hand presses for it.
- All texts together take at most three tenths of a question. When there are too many long ones, each of them is cut.
- What is kept of an answer holds nothing that the person said. Their changes go over it once at every look, so each one can be taken back, also after a later answer.

## Capabilities

### New Capabilities

### Modified Capabilities
- `found-workstreams`: what a plan reads of the person's own words, what these can do, and how their changes lie over its answer

## Impact

- `server/src/workstreams/found/question.ts` puts the texts and the dismissed ones into the question, and `answer.ts` lets a text go before a title
- `server/src/workstreams/found/texts.ts` knows which texts a plan has read. It keeps a short sum of each, so what the person deletes is gone.
- `server/src/workstreams/found/last.ts` and `plan.ts` lay the last answer over the rules' list alone, and take out of a new one what only the person's word did
- `server/src/workstreams/found/kept.ts`, `lay.ts` and `finder.ts`: a row that has most of one the person changed is that one, also when more of it is another one's
