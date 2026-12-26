## 1. Server

- [x] 1.1 `alert-days.ts`: the day or the time for which a card asks, and the moment of its alert, on the person's clock
- [x] 1.2 The push service holds the alert of an ask until its day, notes that it waits, and tells once when the day has come, also after a restart
- [x] 1.3 Several of one moment are one alert that names them, and T3 is read once more for each before it goes out
- [x] 1.4 What has to be done before 10:00 alerts on the evening before, on the person's clock and not on the server's or the agent's

## 2. The browser

- [x] 2.1 An open page hears which cards have reached their day, and its notice says so
- [x] 2.2 One sentence in Settings and in `docs/features.md`

## 3. Checks

- [x] 3.1 Tests with a set clock: nothing before the day, the named time and 09:00, once over a restart, nothing for what was answered, dismissed or moved, one alert for several, the quiet hours, a server that was off, two time zones, the first start after the update
- [x] 3.2 The notice and the notification seen in a real browser
