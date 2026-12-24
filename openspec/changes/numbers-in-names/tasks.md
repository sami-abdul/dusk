## 1. The names

- [x] 1.1 Count a number in a name, but not as a name of its own
- [x] 1.2 Keep a number that stands in front, or alone in brackets or behind a dash, as a part of the name
- [x] 1.3 Leave out a phone number
- [x] 1.4 Count the number in the title of a call only when a chat or a draft has that name
- [x] 1.5 Know "Building Site 12" in a title that writes it as "Building Site (12)", and no other site
- [x] 1.6 Take no message of "Building Site 14" for one of the person called "Building Site 12", and let no number alone speak to them

## 2. Checks

- [x] 2.1 Tests that fail on `main`: two names that differ only by a number, with chats, one address, a draft, a call, a title and the panel
- [x] 2.2 Tests for what stays one person: a phone number, a label, an address and the calls of one meeting
- [x] 2.3 Names without a number come out as before, held against `main` over 129,600 made-up ones. Only two odd kinds differ: one with WhatsApp's mark `~` that is not in front counts as no full name, and one that begins with stray signs, such as `- - Dana Reyes`, is read
