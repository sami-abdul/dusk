## 1. Shared sides and accurate ties

- [ ] 1.1 Move `linked`, `follows`, `following`, `partsOfThing` and `sidesOf` into `question.ts` and use them in both `question.ts` and `answer.ts`
- [ ] 1.2 Pass `was` into `asking` from `plan.ts`, and name an entry or a single thing under `tied` only when every pair of sides that are `areOthers` passes `areShared`
- [ ] 1.3 Cut `tied` to `TIED` after removing unsent IDs, reserving room for at most `TIED` IDs while fitting the question

## 2. Group names at unknown hosts

- [ ] 2.1 Omit the name of a non-configured group in the question when it matches an account in `numbers`

## 3. Checks

- [ ] 3.1 Tests for several weak ties not adding up for single things, a two-owner entry and a person-merged entry not over-promising ties, `tied` keeping sent IDs when earlier tied IDs are dropped for space, and a group made from an unknown host's account not leaking its name
- [ ] 3.2 Server typecheck and sorting tests pass
