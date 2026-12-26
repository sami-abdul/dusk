## 1. The adapter

- [x] 1.1 An adapter that knows lanes where the folder of the kit is, among the optional tools of `GET /api/health`
- [x] 1.2 The state of the page says that there are lanes, and says nothing where there are none

## 2. The answer

- [x] 2.1 The reply field shows the button only where there are lanes
- [x] 2.2 Without them the server drops a lane from a reply and from a decision, and refuses to send one by itself
- [x] 2.3 A lane that was chosen before the kit went is neither shown nor sent

## 3. Checks

- [x] 3.1 Tests: with the kit, without it, installed while Dusk runs, and an empty setting
- [x] 3.2 The reply field with and without the button at three sizes and in dark, and the picture in the README taken again
- [x] 3.3 The table of optional tools in `docs/settings.md`
