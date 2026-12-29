# inside-t3-window Specification

## Purpose
What Dusk adds to T3's own window: the entry with its number, the notices, how it finds Dusk, and what it says to Dusk's page.

## Requirements

### Requirement: T3's window shows what waits in Dusk
T3's window SHALL load Dusk's page in one frame soon after T3 itself is up, and keep it for as long as the window lives. The entry in the side bar SHALL carry the number of requests that Dusk's page gives ("What T3's window hears" in `inside-t3`), also for a screen reader, and SHALL carry none at 0 and while Dusk does not answer. The pages that Dusk names SHALL stand as tabs in the head.

#### Scenario: The number changes
- **WHEN** Dusk's page gives another number
- **THEN** the entry shows it at once, whichever page of T3 is open

#### Scenario: Back to the page
- **WHEN** a person types into Dusk, opens a thread of T3 and comes back
- **THEN** what they typed is there, and the page was not loaded again

### Requirement: A notice for a new request
A request that Dusk's page names SHALL show one notice: T3's own kind when T3's window is in front, one of the system when it is behind others, and none while Dusk's page is the one on the screen in front. A press SHALL open the card, and SHALL bring T3's window to the front. Where the system allows no notices, T3's own kind SHALL take its place. T3's own kind SHALL go after 15 seconds in view, and all of them SHALL go when the person opens Dusk's page or nothing waits any more.

#### Scenario: Dusk's page is on the screen in front
- **WHEN** Dusk's page names a request while a person looks at it in T3's window
- **THEN** T3's window answers `yours` with the request's name, and the page shows the notice itself

#### Scenario: Dealt with elsewhere
- **WHEN** the request is settled on any device
- **THEN** its notice goes away

#### Scenario: The same request twice
- **WHEN** Dusk's page names a request again whose notice is still there
- **THEN** no second notice shows

#### Scenario: Many at once
- **WHEN** a further request is named while three notices stand in T3's window, or within ten seconds of three with the system
- **THEN** no notice shows for it, now or later, and the number at the entry tells of it

#### Scenario: Old ones still in the list of the system
- **WHEN** a request is named more than ten seconds after the last ones, which nobody has dealt with
- **THEN** a notice of the system shows for it, however many of the older ones are still there

#### Scenario: Dusk's page is loaded again
- **WHEN** the page at the same address is loaded again
- **THEN** that alone takes no notice away

### Requirement: The keyboard goes to Dusk by a press alone
What a person types for T3 acts on cards in Dusk's page. T3's window SHALL give the keyboard to that page only after a press for it, a press in it or the Tab key, and after a press for it only when the person did nothing else in T3 since. It SHALL take the keyboard back from a page that takes it by itself. One key can reach that page in the instant before. On Dusk's open page with the mouse on it, and no key pressed for a moment, T3's window cannot tell this from a press.

#### Scenario: Dusk comes back while a person types its address
- **WHEN** Dusk answers again while the address field has the keyboard or a word in it
- **THEN** the field stays with its text, one line says that Dusk answers again, and a button opens it

#### Scenario: Dusk comes back while a person types elsewhere in T3
- **WHEN** Dusk's page is loaded, or goes away, while a person writes in a thread, the command palette or the settings of T3
- **THEN** every letter stays where the person writes

### Requirement: Dusk is found when T3 runs
T3's window SHALL look for Dusk at the address that the person typed there. Without one it SHALL take the one in `companion.json` beside the interface, and without that `http://127.0.0.1:8470`. It SHALL NOT go on to the next one when nothing answers. It SHALL take `http` for this computer alone and `https` for any other. When nothing answers it SHALL try again by itself, with pauses that grow to one minute, and SHALL show no notice about it.

#### Scenario: Dusk starts later
- **WHEN** Dusk starts a minute after T3
- **THEN** the number appears without a press

#### Scenario: Dusk does not answer
- **WHEN** a person opens the entry and Dusk does not answer
- **THEN** the page says so, with a button to try again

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
T3's window SHALL take messages only from its frame at the address in use, and only after that page said that it is there. It SHALL leave unknown messages and fields alone, show each text as plain text cut to its length, and write none of them to a log. It SHALL tell the page of light and dark, of whether the page is on the screen, and of the versions of T3. The word in `companion.json` it SHALL tell only a page at the address that stands there.

#### Scenario: An older Dusk
- **WHEN** a Dusk that only says that it is there stands in the frame
- **THEN** it works as before, without a number, tabs or notices

### Requirement: Dusk's name on T3's interface
The interface SHALL carry Dusk's name, logo and icons where T3's stood. Settings > About SHALL say that it is unofficial and not affiliated with, endorsed by or maintained by T3 Tools, Inc., from which version of T3 Code it was built, and where its source is.

#### Scenario: A version of T3 that the pieces do not fit
- **WHEN** T3 has changed one of the places that the entry, the name or the logo needs
- **THEN** nothing is changed, and one line says which place it is

#### Scenario: The command palette has changed
- **WHEN** only the place in the command palette is gone
- **THEN** the interface is built without "Open Dusk" in it
