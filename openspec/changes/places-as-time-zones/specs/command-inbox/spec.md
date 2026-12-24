## ADDED Requirements

### Requirement: Place Names As Time Zones
When a deadline names a capitalized place right after a clock time, with or without "time", the server SHALL read that place as a time zone using the last segment of each name from `Intl.supportedValuesOf('timeZone')`, with underscores as spaces. When two runtime zones share the same place name, the server SHALL use that offset only when both zones have the same offset at that moment, and SHALL otherwise use the person's own time zone. A place without "time" SHALL count as a time zone only when followed by a comma, a full stop or clause punctuation, a day, a bracket or the end, so that locations and people's names are not misread as time zones. Reading deadlines with place names SHALL remain linear on long texts.

#### Scenario: A city right after the clock
- **WHEN** an agent asks "Please approve by 18:30 Istanbul" for a person in Karachi
- **THEN** the deadline is read in `Europe/Istanbul` (`15:30Z` instead of `13:30Z`)

#### Scenario: A multi-word city with "time" and a day
- **WHEN** an agent asks "Can you reply by 09:00 New York time tomorrow?"
- **THEN** the deadline is read in `America/New_York` on the following day

#### Scenario: A place that is not a time zone there
- **WHEN** an agent writes "Meet at 18:30 Paris office" or "At 18:30 Casey calls"
- **THEN** neither "Paris" nor "Casey" is taken as a time zone, and the clock stays in the person's own zone

#### Scenario: Two zones share a place name
- **WHEN** two zones share the same place name and have different offsets at that moment
- **THEN** the server falls back to the person's own time zone, and when both have the same offset at that moment it uses that offset
