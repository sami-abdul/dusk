## Why

When an agent does not write closing lines (`NEEDS YOU` / `Needs operator:` / `Default:`), Dusk reads its last message with plain-language rules (`readPlainAsk`). Today those rules miss two common shapes of asks:

1. An agent saying it will act by itself unless the person objects ("Unless you object within 2 hours, I will archive them..." or "I will rotate the staging API keys in 30 minutes unless you object first."). Both become no card today, while non-asks like "I won't touch it unless you ask." were mistakenly treated as asks.
2. Several questions asked in one paragraph after a lead-in ("Before I finish the backup job, I need two answers: 1. ...? 2. ...?" or "I need two answers: Should ...? Which ...?"). Because the first question shares a sentence with "I need ...", `readPlainAsk` drops it and `plainLines` only ever builds one item, so the card shows only the second question and the Inbox list says there is one instead of two.

## What Changes

- Recognize default-action asks in `readPlainAsk` where the agent states it will act unless the person objects or says otherwise (`object`, `stop me`, `tell me not to`, `veto`, `say otherwise`, `hear otherwise`, `hear nothing`, `nobody objects`), in either clause order, keeping the agent's own sentence whole as `defaultAction` and the rest of its paragraph as `context`.
- Keep non-asks (`"The deploy fails unless you set the token."`, `"It retries by itself unless you turn that off."`, `"I won't touch it unless you ask."`) returning no ask.
- Support relative forward durations (`within <N> <unit>`, `in <N> <unit>`) in `deadlines.ts`, anchored to when the message finished (`finishedAt`), formatted so `when-needed.ts`, the UI chip, and `alert-days.ts` treat them as timed deadlines that alert like every time-bound ask.
- Keep `isPlainQuestion` in `@dusk/shared` returning `true` for first-person agent default-action statements (`"Unless you object ..., I will ..."`, `"I will ... unless ..."`) so the card offers `"Approve default"` (with second-press confirmation when destructive, costly, live, or reaching a person), own words, and `"Not now"`, without a misleading `"Done"` button.
- Split multi-question plain asks in one paragraph (both inline numbered `1. ...? 2. ...?` and unnumbered consecutive questions, with or without a colon lead-in like `"I need two answers:"`) into separate `PlainAskItem`s and `NeedsOperatorItem`s so every question stands on the card with its number, choices, and answer, and the Inbox list shows the full count.
- Wire `PlainAsk.items` and the message's `finishedAt` anchor through `plainLines`, `readPlainQuestion`, `linked-cards.ts`, `passing-asks.ts`, `collectors/t3.ts`, and `asks/compare.ts`.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: plain-word ask rules detect default-action unless-you-object asks with their defaults and relative deadlines anchored to message completion, keep non-ask conditional statements quiet, and split multi-question plain paragraphs into separate decision items.

## Impact

- `packages/shared/src/decision-policy.ts`: exclude first-person future agent commitments (`unless ..., I will ...` / `I will ...`) from `"Done"` in `isPlainQuestion`
- `server/src/collectors/deadlines.ts`: parse relative forward durations (`within`/`in` minutes, hours, days) anchored to `anchorIso`
- `server/src/collectors/plain-ask.ts` and `closing-lines.ts`: detect default-action unless-you-object asks (keeping the whole sentence as `defaultAction` and the rest of its paragraph as `context`), narrow `WAITS` against `"unless you ask"`, collect all inline questions in one paragraph (numbered and unnumbered), and expose structured `items` on `PlainAsk`
- `server/src/collectors/closing-card.ts`, `t3.ts`, `services/decisions.ts`, `asks/compare.ts`, `web/src/components/decision/logic.ts`, and `t3-host/linked-cards.ts`, `asks.ts`, `passing-asks.ts`: judge whole-sentence + paragraph reversibility consistently without clearing `!reversible` via `onceMore: false`, and pass `PlainAsk.items` and `finishedAt` through `plainLines` and `readPlainQuestion`
- `server/src/__tests__/`: unit and card tests for every sentence and edge case, plus 184-endings regression check
