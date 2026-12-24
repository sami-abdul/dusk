## Why

Agents often write deadlines with a city name right after the clock, such as "by 18:30 Istanbul", "10:00 London" or "09:00 New York time". `server/src/collectors/deadlines.ts` reads short abbreviations (`PKT`, `CET`, `ET`) and full IANA names (`Europe/Istanbul`), so a city name alone falls back to the person's own time zone. For someone in Karachi, "18:30 Istanbul" lands two hours wrong on the day-grouped list.

## What Changes

- Read capitalized place names taken from `Intl.supportedValuesOf('timeZone')` (the last segment of each name, with spaces in place of underscores) when they stand right after a clock, with or without "time".
- When two runtime zones share the same place name, use that offset only when both have the same offset at that moment; otherwise fall back to the person's own clock.
- Require a clear boundary after the place name (comma, full stop or clause punctuation, a day such as "tomorrow", "Tuesday" or "on 29 Dec", "time", a bracket or the end) so words like "Paris office" or a person's name like "Casey calls" are never taken as a time zone.
- Keep reading linear on long texts by looking up candidates in O(1) after each clock match instead of expanding regular expressions.

## Capabilities

### New Capabilities

### Modified Capabilities

- `command-inbox`: read runtime place names right after a clock time as time zones when bounded cleanly.

## Impact

Edited files:

- `server/src/collectors/deadlines.ts`: runtime place-zone map, bounded place matcher after clock tokens, offset resolution.
- `server/src/__tests__/deadline-reading.test.ts`: tests for city zones, boundaries, shared place names, summer time, and long texts.
- `server/src/__tests__/long-texts.test.ts`: hard-text coverage with city names after clocks.
