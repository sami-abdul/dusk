## Why

The person can say what a workstream or a group is about, and take one out of the list. A plan that sorts the work knows nothing of either. So it goes by titles where the person has already said it better, and can offer what they threw out.

## What Changes

- The plan reads what the person wrote about a workstream or a group, beside the names. It counts more than any title: a text that says where something belongs can join two rows or move one to another client. It still puts nothing over the border of a group that is kept apart, and moves nothing that the settings file names itself.
- The plan is told what the person took out of the list: what is over, and what was no piece of work. It does not come back, and nothing else gets its name.
- A new or changed text has the plan sort again, some seconds after the last one and at most once a minute. What the text is about may change then, and all else stays as it was. Who tidies only by hand presses for it.
- All texts together take at most three tenths of a question. When there are too many long ones, each of them is cut.
- A thread that names its workstream stays there when the person gives the repository to another one, also when a plan calls the workstream otherwise.

## Capabilities

### New Capabilities

### Modified Capabilities
- `found-workstreams`: what a plan reads of the person's own words and what these can do, and what it is told of the ones that they took out of the list

## Impact

- `server/src/workstreams/found/question.ts` puts the texts and the dismissed ones into the question, and `answer.ts` lets a text go before a title
- `server/src/workstreams/found/texts.ts` knows which texts a plan has read. It keeps a short sum of each, so what the person deletes is gone. `planning.ts` asks again when one changed
- `server/src/workstreams/found/said.ts`, `last.ts` and `rules.ts` keep which workstreams a text has made, so that no later look goes by the titles again
- `server/src/workstreams/found/lay.ts` asks for every name of a workstream when its repository goes
