## ADDED Requirements

### Requirement: T3's window shows what waits in Dusk
T3's window SHALL load Dusk's page in one frame soon after T3 itself is up, and keep it for as long as the window lives. The entry in the side bar SHALL carry the number of requests that wait, also for a screen reader, and SHALL carry none at 0 and while Dusk does not answer. Dusk's places SHALL stand in the head of its page.

#### Scenario: The number changes
- **WHEN** Dusk's page says that another number of requests waits
- **THEN** the entry shows it at once, whichever page of T3 is open

#### Scenario: Back to the page
- **WHEN** a person types into Dusk, opens a thread of T3 and comes back
- **THEN** what they typed is there, and the page was not loaded again

### Requirement: A notice for a new request
A request that Dusk's page names SHALL show one notice: T3's own kind when T3's window is in front, one of the system when it is behind others, and none while Dusk's page is the one on the screen in front. A press SHALL open the card, and SHALL bring T3's window to the front. Where the system allows no notices, T3's own kind SHALL take its place.

#### Scenario: Dealt with elsewhere
- **WHEN** the request is settled on any device
- **THEN** its notice goes away

#### Scenario: The same request twice
- **WHEN** Dusk's page names a request again whose notice is still there
- **THEN** no second notice shows

### Requirement: Dusk is found when T3 runs
T3's window SHALL look for Dusk at the address that the person typed there, then at the one in `companion.json` beside the interface, then at `http://127.0.0.1:8470`. It SHALL take `http` for this computer alone and `https` for any other. When nothing answers it SHALL try again by itself, with pauses that grow to one minute, and SHALL show no notice about it.

#### Scenario: Dusk starts later
- **WHEN** Dusk starts a minute after T3
- **THEN** the number appears without a press

#### Scenario: Another address
- **WHEN** a person types an address at which Dusk answers
- **THEN** the window keeps it, also after a restart of T3

#### Scenario: Back from a typed address
- **WHEN** a person leaves the typed address in Settings > About
- **THEN** the window forgets it and opens Dusk where it finds it without

#### Scenario: An address that does not do
- **WHEN** a person types an address that is not allowed, or at which Dusk does not answer
- **THEN** the page says why, and the address before stays in use

### Requirement: What the two sides say to each other
T3's window SHALL take messages only from its frame at the address in use, and only after that page said that it is there. It SHALL leave unknown messages and fields alone, show each text as plain text cut to its length, and write none of them to a log. It SHALL tell the page of light and dark, of whether the page is on the screen, and of the versions of T3.

#### Scenario: An older Dusk
- **WHEN** a Dusk that only says that it is there stands in the frame
- **THEN** it works as before, without a number, places or notices

### Requirement: Dusk's name on T3's interface
The interface SHALL carry Dusk's name, logo and icons where T3's stood. Settings > About SHALL say that it is unofficial and not affiliated with, endorsed by or maintained by T3 Tools, Inc., from which version of T3 Code it was built, and where its source is.

#### Scenario: A version of T3 that the pieces do not fit
- **WHEN** T3 has changed one of the places that the entry, the name or the logo needs
- **THEN** nothing is changed, and one line says which place it is

#### Scenario: The command palette has changed
- **WHEN** only the place in the command palette is gone
- **THEN** the interface is built without "Open Dusk" in it
