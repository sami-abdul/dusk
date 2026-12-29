# inside-t3 Specification

## Purpose
How Dusk stands in the window of T3's desktop app: how it gets there and stays in step with T3, and what Dusk's own page does there.

## Requirements

### Requirement: Dusk in the window of T3's desktop app
Dusk SHALL let T3's desktop app, at `t3code://app`, show its page in a frame, and SHALL refuse a frame to every other address. The API SHALL stay out of every frame.

#### Scenario: The frame of T3
- **WHEN** T3's desktop app shows Dusk's page in a frame
- **THEN** the page loads and works, and hears of news without a reload

#### Scenario: The frame of anything else
- **WHEN** a page from `http`, `https`, `file` or another scheme puts Dusk in a frame
- **THEN** the browser shows nothing of Dusk in it

### Requirement: T3's interface with one more entry
`scripts/inside-t3.sh` SHALL put T3's own interface, with an entry in the sidebar that opens Dusk, into a folder of its own. It SHALL change nothing in T3's folders, ask for no password, replace a build only with a complete new one, and run once at a time in a folder. Where it builds on this computer, it SHALL build from the tag of the installed version in T3's public repository, say which commit that is, and give the build no more of the terminal than its folders, language, proxies and certificates.

#### Scenario: The first run
- **WHEN** a person runs the command on a computer with T3's desktop app
- **THEN** it puts the interface into its folder and says what to paste into T3

#### Scenario: After an update of T3
- **WHEN** the person runs it again
- **THEN** the new build takes the place of the old one in the same folder

#### Scenario: The build fails
- **WHEN** a build on this computer fails
- **THEN** the command says so and leaves the old build as it was

#### Scenario: Something of the person's in the folder
- **WHEN** the folder, also among the fetched builds, holds a file or a link that the command did not make, where a new build or taking it away would remove or follow it
- **THEN** the command names the first one and stops before anything is removed

#### Scenario: A run that was cut off
- **WHEN** a run ends at any point, also by a loss of power
- **THEN** a whole build, the one from before or the new one, is still on the disk, the next run first puts it and its receipt in their place, and nothing locks that run out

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
- **THEN** T3's window gets one notice

#### Scenario: T3 behind another program
- **WHEN** a request comes while Dusk's page is open in T3 and another program is in front
- **THEN** T3's window hears of it and can have the system tell the person

#### Scenario: A browser on the same computer
- **WHEN** Chrome on this computer shows Dusk's notification
- **THEN** T3's window shows no notice of the same request

#### Scenario: That browser is closed
- **WHEN** Chrome on this computer gets Dusk's notifications and is closed
- **THEN** T3's window tells the person a few seconds later

### Requirement: Keys while T3 shows something else
While T3 shows something else, no key SHALL act in Dusk's page.

#### Scenario: A letter meant for T3
- **WHEN** Dusk's page takes the keyboard out of sight while the person types in a thread
- **THEN** the letter does nothing to a card

### Requirement: Links from T3's window
In T3's window a link to a web page SHALL open in the browser, and a link to a T3 thread in T3. T3's window opens no other program, so a mail address, a phone number and a reply for WhatsApp SHALL be copied, and the page SHALL say so. Dusk's page SHALL stay where it is.

#### Scenario: A T3 thread
- **WHEN** a person presses a link to a T3 thread in that window
- **THEN** T3 opens the thread in the same window

#### Scenario: A pull request
- **WHEN** the person presses the link of a pull request
- **THEN** it opens in their browser, and Dusk's page is still in T3's window

#### Scenario: A reply to a WhatsApp chat
- **WHEN** the person has written a reply to a chat from WhatsApp
- **THEN** the button copies it, and the page says to paste it into that chat in WhatsApp

### Requirement: The sign-in in T3's window
Where Dusk asks for a sign-in, a person SHALL be able to sign in on Dusk's page in the window of T3's desktop app and stay signed in there. That sign-in SHALL have a cookie of its own, which the browser keeps for T3's window alone, and SHALL count only for requests from Dusk's own page. The cookie of every other browser, and the checks of the address and of where a request comes from, SHALL stay as they are. The list of sign-ins SHALL name T3's window. Where the window keeps no cookie, the page SHALL say so and name the browser as the way to go on. What opens in the browser from there has no sign-in in it, so after such a sign-in a file of Dusk's own SHALL be saved from the window, and a sign-in to a tool that cannot finish there SHALL name the browser. A cookie belongs to a computer and not to a port: a program that serves a page at the same address on another port, and that T3's window shows, is trusted as it is in any browser.

#### Scenario: An access token
- **WHEN** a person types the access token on Dusk's page in T3's window
- **THEN** Dusk opens there, and does so again after T3 was closed

#### Scenario: Another page in T3's window
- **WHEN** a page of anybody else in T3's window asks Dusk for something, and the browser sends the cookie along
- **THEN** Dusk refuses

#### Scenario: Signed out
- **WHEN** the person ends the sign-in called "T3's window" on another device
- **THEN** Dusk's page in T3's window asks for a sign-in again

#### Scenario: A picture, after a sign-in in T3's window
- **WHEN** the person presses "Open original" on a picture
- **THEN** T3 asks where to save it, and no browser asks for a sign-in

### Requirement: Set up from Dusk's settings
Settings SHALL have a part "Dusk in T3" that says what is true now and offers one step at a time. Only a page of Dusk's own on the computer that Dusk runs on SHALL start, change or end the set-up. The button SHALL run the same command as `scripts/inside-t3.sh`. The part SHALL say that this is unofficial. Without a set-up Dusk SHALL ask GitHub nothing about it.

#### Scenario: Set it up
- **WHEN** T3's desktop app is on this computer and the person presses "Set it up"
- **THEN** Settings shows how far the download is, and then the path to copy and the three steps in T3

#### Scenario: In use
- **WHEN** T3's window shows Dusk from that folder
- **THEN** Settings says so by itself, and for which version of T3

#### Scenario: Another device
- **WHEN** a phone or another computer asks to set it up, change it or take it away
- **THEN** Dusk refuses and changes nothing

#### Scenario: Dusk runs on another computer
- **WHEN** the person opens Settings from a computer that Dusk does not run on
- **THEN** it shows the one command for that computer and the address of this Dusk, and no button

#### Scenario: It cannot be fetched
- **WHEN** the network, GitHub or the disk fails
- **THEN** Settings says why and offers "Try again", and what was in place stays in place

#### Scenario: Take it away
- **WHEN** the person presses "Take it away"
- **THEN** Dusk removes the folder at once when T3 does not use it. While T3 uses it, or where Dusk cannot tell, Settings first asks for "View > Restore Bundled Frontend" in T3, and Dusk removes the folder once T3 no longer uses it, or on a second press where it cannot tell

### Requirement: A ready build, checked before it is used
The command SHALL take the ready build for the exact version of T3 with the highest number. It SHALL check the size and the SHA-256 checksum, and SHALL unpack plain files and folders only, none outside the folder. It SHALL write `companion.json` with the address of this Dusk and a random word before the build goes in place. It SHALL build on this computer only with `--build`, or when there is no ready build and the person agrees. Dusk SHALL never give that word to a page.

#### Scenario: A bad archive
- **WHEN** an archive has another size or checksum, a link, a path outside the folder or no plain file `index.html`
- **THEN** the command says so, and the build that was in place stays

#### Scenario: A folder of the trial
- **WHEN** the folder was made with the command of the trial
- **THEN** the ready build takes the place of the one in it, at the same path

### Requirement: In step with T3
Dusk SHALL learn from T3's window which version runs and which was downloaded, and only believe a window that names the word of Dusk's own folder. It SHALL fetch the build for the next version ahead, unpack it and wait until it is on the disk, long before T3 needs it. It SHALL put another build in place only within 30 seconds after T3's window opened, by a look at the time right before the change, or when the person presses for it. Until there is a build for a version, the one before SHALL stay and Dusk SHALL look again by itself.

#### Scenario: T3 was updated
- **WHEN** T3 starts in a new version whose build was fetched ahead
- **THEN** the build goes in place at once, and T3's window loads it by itself

#### Scenario: Somebody works in T3
- **WHEN** a build arrives after T3's window has been open for longer
- **THEN** it waits for the next start of T3 or for a press in Settings

#### Scenario: A slow disk
- **WHEN** T3's window opened a moment ago and the build is not ready before the 30 seconds are over
- **THEN** nothing changes, Settings shows no error, and the build goes in place at the next start of T3

#### Scenario: No build yet
- **WHEN** T3 is newer than the newest build
- **THEN** Settings says that T3 goes on with the one before and that the new one comes by itself

#### Scenario: Two apps
- **WHEN** the stable and the nightly app of T3 are both on this computer, which share the chosen interface
- **THEN** one folder serves both, with the build for the one that opens
