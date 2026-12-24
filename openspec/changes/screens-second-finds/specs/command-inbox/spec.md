## ADDED Requirements

### Requirement: Settings Follows What Happens Elsewhere
While Settings is open it SHALL show tidying as it is now: a run that began or ended, a switch set in another window, and a plan picked elsewhere, without a reload and without a notice. A change the person is making on the page SHALL NOT be undone by it, and a read that fails SHALL leave the page as it is and SHALL be tried again.

#### Scenario: Tidying runs while the page is open
- **WHEN** tidying runs on its schedule while Settings is open
- **THEN** each part shows that run and its time within a few seconds

#### Scenario: Two windows
- **WHEN** the person turns tidying off in one window while Settings is open in another
- **THEN** the other window shows it as off

### Requirement: Search Leads To Every Place
Search SHALL find each screen, each part of Settings, each machine and each tool by the words a person would type for it, and SHALL switch between dark and light mode and open the list of keys. A part of Settings SHALL open at that part, also when Settings is open already, and what the person began on that tab SHALL stay. Once the person does something, the page SHALL NOT move by itself any more. A place SHALL NOT stand before a card, a thread or a message unless the typed words begin its name. When more matches than Search shows, it SHALL say how many are left out.

#### Scenario: A part of Settings
- **WHEN** the person types "quiet hours" and presses Enter
- **THEN** Settings opens with the alerts at its top

#### Scenario: Settings is open already
- **WHEN** the person picked another plan in Settings without saving it, and opens the alerts from Search
- **THEN** Settings goes to the alerts, and that plan is still picked

#### Scenario: A row that comes late
- **WHEN** the person opens a tool from Search, and opens Search again before the row of that tool is on the page
- **THEN** Search keeps the keyboard, and the page stays where it is

#### Scenario: A word that cards say too
- **WHEN** a card is named "Update the billing docs" and the person types "update"
- **THEN** the card is the first line, and the part of Settings about updates stands below it

#### Scenario: A machine
- **WHEN** a machine named Studio is connected and the person types "studio"
- **THEN** the list has the cards and threads of Studio, and a line for the machine that opens Connections

#### Scenario: More than fits
- **WHEN** 40 cards match the typed word
- **THEN** the list ends with the number of hits that it leaves out

### Requirement: Keys As They Are On This Computer
Wherever the app names a key, it SHALL show `⌘` on a Mac, an iPhone and an iPad, and `Ctrl` elsewhere. The list of keys SHALL say in plain words what each key does.

#### Scenario: On Windows
- **WHEN** the person presses `?` in a browser on Windows
- **THEN** the list shows `Ctrl+K` for Search
