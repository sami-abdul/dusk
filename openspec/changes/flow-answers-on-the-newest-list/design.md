## Context

Flow checks the file every thirty seconds. A valid list can stay visible while the next file is unreadable.

## Goals / Non-Goals

Keep the timer for display. Require a current list for delivery without holding a database lock while opening the file.

## Decisions

Wait for any earlier read, then share one new check among simultaneous callers. Limit the wait to two seconds. Keep the Mac permission guard and reuse the file identity check and Health messages.

Check before choosing a thread and again before sending. Keep the original thread and message identity once chosen. Reuse the existing retry deadline and keep the warning if T3 might already have received the message.

## Risks / Trade-offs

The writer can replace a file after the last check. The check follows the slow T3 queries to keep that gap short.
