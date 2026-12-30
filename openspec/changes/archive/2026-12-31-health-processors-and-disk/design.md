## Context

Old pages already print the host summary and its memory advice.

## Goals / Non-Goals

Keep the same row, card identity and memory rules. Add no graphs or new fields.

## Decisions

Measure processor time between reads with a monotonic clock. Take one extra reading after startup so a burst during collection cannot stand for a whole second. Read available blocks beside the open database, since the working folder can be on another disk.

Linux leaves disk waits out of both the busy and idle counters. Divide working time by elapsed time there. On a Mac use the sum of the counters so sleep does not dilute the result. For free space, use the fragment size when the system reports it.

## Risks / Trade-offs

A processor count change or a counter reset makes that interval unreliable. Start again and omit that reading. A slow disk can delay Health by at most two seconds.
