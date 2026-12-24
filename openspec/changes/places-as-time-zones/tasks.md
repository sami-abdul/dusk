## 1. Place names as time zones

- [ ] 1.1 Build the place-to-zone map from `Intl.supportedValuesOf('timeZone')` (last segment, underscores as spaces, capitalized) and resolve shared place names only when every matching zone has the same offset at that moment
- [ ] 1.2 Recognize a place name right after a clock (with or without "time") only when followed by a comma, full stop or clause punctuation, a day, "time", a bracket or the end, without any pattern that walks a text twice

## 2. Tests

- [ ] 2.1 Tests in `server/src/__tests__/deadline-reading.test.ts` for city zones, "time", multi-word places, summer time, shared names, and rejected non-zone words
- [ ] 2.2 Long-text speed test covering repeated clocks with city names
