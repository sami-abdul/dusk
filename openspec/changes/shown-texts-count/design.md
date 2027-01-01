## Context

T3 keeps a successful send_to_user result in a turn item. The conversation view leaves these items out.

## Goals / Non-Goals

Give the plan the text under the existing limits. Never treat the step as a card, a reply or the last message of a turn.

## Decisions

Read completed results with T3's name, error and length checks. Use private lookup keys for steps and keep them out of message links. Read local inline outputs separately so older databases still work. Over a link, ask once for the newest part with a five-second timeout after the conversation queue releases the messages. Background checks use the same rules and leave the last message in place. A look requests deferred work for the newest four parts, then uses the conversation view with the same cursor.

## Risks / Trade-offs

Over a link the first reading sees only the texts shown in T3's newest part, which ends after ten of the person's turns, 500 steps or 1 MB.

A rig thread had 600 runs, 3,000 messages and 12,000 commands. Each command returned 1,500 characters. All three views returned the same 3,000 messages exactly once in 17 parts. The conversation view needed 5,864,472 bytes and a median 350 ms of server CPU time. Deferred work needed 21,838,291 bytes and 950 ms. Switching to messages after four parts needed 8,990,457 bytes and 500 ms.
