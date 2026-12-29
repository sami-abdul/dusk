## ADDED Requirements

### Requirement: Dusk's page as a part of T3's window
In the window of T3's desktop app Dusk's page SHALL have no side bar. Its pages SHALL be T3's tabs where T3 draws them, and otherwise tabs in one row with the groups, the search, "Tidy now", the maintenance agent and the small buttons. The list and the card SHALL stand side by side from 760 pixels of the page's own width on. A narrower page SHALL keep the sizes for a mouse unless a finger works it. In a browser and on a phone the page SHALL stay as it is.

#### Scenario: A small window
- **WHEN** T3's window is 1024 pixels wide with its side bar open
- **THEN** the list and the open card stand next to each other in Dusk's page

#### Scenario: T3 draws the pages
- **WHEN** T3's interface says that it draws them
- **THEN** Dusk's row has none, and a press on one of T3's tabs opens that page

#### Scenario: An older interface
- **WHEN** T3's interface says only that it is there
- **THEN** Dusk's row has the pages, and light and dark still are T3's

### Requirement: Light and dark from T3
In T3's window Dusk's page SHALL be light or dark as T3 is, SHALL follow a change at once, SHALL show no switch of its own for it, and SHALL show nothing in the other colours before.

#### Scenario: A dark window
- **WHEN** Dusk's page loads in a dark window
- **THEN** no light page shows at any moment

#### Scenario: The person changes it in T3
- **WHEN** T3 turns light or dark
- **THEN** Dusk turns too, without a reload

### Requirement: What T3's window hears
Dusk's page SHALL tell T3's window how many requests need the person by today, and which pages it has with their numbers, on every change. It SHALL say that none wait once the server has been away for half a minute. It SHALL name no page while the person is not signed in. It SHALL take messages only from the window around it at `t3code://app`, and SHALL leave unknown ones alone. Nothing that the window says SHALL open anything on the server.

#### Scenario: The number changes
- **WHEN** a request is answered on another device
- **THEN** T3's window hears the new number without a press

### Requirement: Notices in T3's window
Where nothing else on this computer tells the person, Dusk's page SHALL hand T3's window one notice for a request that newly needs them, in the words of its own notice and whatever is in view. Only while the person has the request itself before their eyes SHALL it send none. T3 decides where the notice shows. Dusk's page SHALL show its own only when T3's window gives the notice back with `yours`. It SHALL take the notice back once the request is dealt with, on whatever device. Where a browser on the same computer showed Dusk's notification, or the person works in Dusk there, T3's window SHALL show none. A browser says so to the server itself, by a word that came with the notification and that opens nothing. Where that word does not come within four seconds, T3's window SHALL tell the person: twice is better than never. Dusk knows the computer that it runs on, and another one by its address in Tailscale. Where it cannot tell, both MAY tell the person. While Dusk's page is in use in T3's window, no browser on that computer SHALL get a notification of it. Settings SHALL let the person turn the notices of this window off. They SHALL be on from the start.

#### Scenario: Another page of T3
- **WHEN** a request comes while a thread is open in T3
- **THEN** T3's window gets one notice, and "Open" leads to the request

#### Scenario: T3 behind another program
- **WHEN** a request comes while Dusk's page is open in T3 and another program is in front
- **THEN** T3's window hears of it and can have the system tell the person

#### Scenario: Dusk's page in front
- **WHEN** a request comes while the person has Dusk's page in front of them
- **THEN** T3's window gives the notice back, and the page shows its own

#### Scenario: A browser on the same computer
- **WHEN** Chrome on this computer shows Dusk's notification
- **THEN** T3's window shows no notice of the same request

#### Scenario: That browser is closed
- **WHEN** Chrome on this computer gets Dusk's notifications and is closed
- **THEN** T3's window tells the person a few seconds later

#### Scenario: Dealt with on the phone
- **WHEN** the person answers the request on their phone
- **THEN** the notice in T3's window goes

### Requirement: Keys while T3 shows something else
While T3 shows something else, no key SHALL act in Dusk's page.

#### Scenario: A letter meant for T3
- **WHEN** Dusk's page takes the keyboard out of sight while the person types in a thread
- **THEN** the letter does nothing to a card

### Requirement: Links from T3's window
In T3's window a link to a web page SHALL open in the browser, and a link to a T3 thread in T3. T3's window opens no other program, so a mail address, a phone number and a reply for WhatsApp SHALL be copied, and the page SHALL say so. Dusk's page SHALL stay where it is.

#### Scenario: A pull request
- **WHEN** the person presses the link of a pull request
- **THEN** it opens in their browser, and Dusk's page is still in T3's window

#### Scenario: A reply to a WhatsApp chat
- **WHEN** the person has written a reply to a chat from WhatsApp
- **THEN** the button copies it, and the page says to paste it into that chat in WhatsApp
