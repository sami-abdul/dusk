## Context

T3 keeps a successful send_to_user result in a turn item. The conversation view leaves these items out.

## Goals / Non-Goals

Give the plan the text under the existing limits. Never treat the step as a card, a reply or the last message of a turn.

## Decisions

Read completed results with T3's name, error and length checks. Use private lookup keys for steps and keep them out of message links. Read local inline outputs separately so older databases still work. Over a link, ask once for the newest part with a short timeout. Use deferred work only on the plan's reads.

## Risks / Trade-offs

A missing part leaves the preceding question uncertain. Apply the existing privacy rule for unknown history. On a rig with 3,000 messages and 2,997 commands, deferred work took 4 parts, 5,118,908 bytes and a median 353 ms over three reads. The conversation view took 7 parts, 5,132,975 bytes and 287 ms.
