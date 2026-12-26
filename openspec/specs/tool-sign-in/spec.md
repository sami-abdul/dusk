# tool-sign-in Specification

## Purpose
How a person signs in to a tool through the browser with one press, and how Dusk keeps, renews and ends that sign-in.

## Requirements

### Requirement: Sign In to a Tool With One Press
Linear, Jira, Plane and GitLab SHALL each offer a sign-in that needs no key and no app registered beforehand. One press SHALL open the company's own page in a new tab. When the person has agreed there, the tab SHALL say that it can be closed, and the row in Dusk SHALL turn to connected by itself with the person's name. The row SHALL say connected only after Dusk has read who the person is and has asked for their items. The key SHALL stay available behind "Use a key instead".

#### Scenario: First sign-in
- **WHEN** the person presses "Sign in with Linear" and agrees on Linear's page
- **THEN** the tab says it can be closed, the row shows Linear as connected with their name, and their issues appear without a key

#### Scenario: Only an agent uses it
- **WHEN** Linear is in the settings of Claude Code and Dusk has no way in
- **THEN** Linear's row says that Claude Code uses it and that Dusk needs a sign-in of its own

#### Scenario: The person says no
- **WHEN** the person refuses on the company's page
- **THEN** nothing is connected, the tab and the panel say so, and the button is there again

#### Scenario: The service lets the person in but not Dusk
- **WHEN** the person agrees and the service then refuses to list their items, such as GitLab when no group of theirs allows it
- **THEN** the session is ended at the service, nothing is stored, and the panel says why and offers the key

#### Scenario: Nothing in the first answer can be read
- **WHEN** the person agrees and the company then sends issues of which none has the parts Dusk needs
- **THEN** nothing is connected, and the tab and the panel say that Dusk does not understand the answer and offer the key

#### Scenario: The company does not answer
- **WHEN** the company's page or metadata does not answer in time
- **THEN** the tab and the panel say so and offer to try again and to use a key

#### Scenario: Dusk itself was away
- **WHEN** Dusk is restarted while a panel is open, or was not running when the panel was opened
- **THEN** the button in the panel works as soon as Dusk answers, without loading the page again

### Requirement: Registration Once per Install and Service
Dusk SHALL register itself with a service on the first press and SHALL use that registration again for every later sign-in, also after a Disconnect. It SHALL register again only when the return address is not on the registration, when the registration ran out, or when the service no longer knows it. It SHALL send nothing about the person or the computer in it except the return addresses the sign-in needs, and SHALL call nobody before the press.

#### Scenario: Second sign-in
- **WHEN** the person disconnects Linear and signs in again
- **THEN** no second registration is sent

#### Scenario: The service forgot Dusk
- **WHEN** a press leads to a page that says the app is unknown, and the person presses again
- **THEN** Dusk registers again and the sign-in works

#### Scenario: Panel opened and closed
- **WHEN** the person opens the panel and does not press the button
- **THEN** no request goes to the company

### Requirement: Least Access, Reading Only
Dusk SHALL ask each service for the least access with which the person's items can be read, SHALL call only a fixed list of reading tools with fixed read actions, and SHALL never change anything with a sign-in. A card in Needs You SHALL show a link to such an item in place of the buttons that change it, and SHALL name the tool to change it in, also when the item came without a link. A change that is asked for all the same SHALL be refused in words that name the tool and say what to do.

#### Scenario: Due issue that was read with a sign-in
- **WHEN** a Linear issue read with a sign-in is due and the person opens its card
- **THEN** the card offers "Open in Linear", and neither "Close" nor "Tomorrow"

#### Scenario: Change asked for before the page knew
- **WHEN** the person closes an issue on a page that still shows the buttons from the time of a key
- **THEN** nothing is sent and the message says that Dusk only reads Linear with this sign-in

#### Scenario: More access than asked for
- **WHEN** a service's answer grants a permission that lets Dusk write although it was not asked for and the service offers a narrower one
- **THEN** the session is refused and ended

### Requirement: The Person Comes Back From Any Device
The return address SHALL be Dusk's own address as the person has it open when that is `127.0.0.1` or `localhost`, or when it is `https` and the service accepts it. In every other case it SHALL be the address on the computer Dusk runs on, the panel SHALL say before the press that the last page will not open on this device, and Dusk SHALL take the address of that page as text, with the same checks as a normal return. Wherever Dusk asks for that address, it SHALL say that the address is for Dusk alone. The return page SHALL always be a page in plain words, never raw data.

#### Scenario: On the computer Dusk runs on
- **WHEN** Dusk is open as `http://127.0.0.1` or `http://localhost`
- **THEN** every one of the four services returns straight to it

#### Scenario: GitLab from a phone over Tailscale
- **WHEN** Dusk is open on a phone at its `https` Tailscale address and the person signs in to GitLab
- **THEN** GitLab returns to that address and the row on the phone turns to connected

#### Scenario: Jira from a phone over Tailscale
- **WHEN** Dusk is open on a phone and the person signs in to Jira
- **THEN** the panel has said that the last page cannot open there, the person pastes its address into the panel, and the row turns to connected

#### Scenario: The phone threw the page away
- **WHEN** the person comes back to a Dusk that was loaded again while they were on Jira's page, and opens the panel
- **THEN** the panel goes on with the same sign-in and takes the address they copied

#### Scenario: A service refuses the https address
- **WHEN** a service does not accept Dusk's `https` address at registration
- **THEN** the tab explains the last step before it goes on to the company, and the panel shows the field for the address

#### Scenario: Another browser comes back
- **WHEN** the return page opens in a browser that did not start the sign-in
- **THEN** nothing is connected, and the page says how to finish in Dusk

#### Scenario: Pressed twice
- **WHEN** the person presses twice and agrees in either tab
- **THEN** the sign-in works from the tab they used, and only once

### Requirement: Checks Before a Session Is Taken
Dusk SHALL accept a return only with a state it issued for that service in the last minutes, used once, from the browser that started it or pasted into the panel of the same sign-in. It SHALL use PKCE with S256, SHALL check the issuer that comes back against the one in the metadata, and SHALL require it when the service says it sends one. It SHALL send requests only to addresses that the service's metadata names, over `https`, on the company's own domain, and SHALL follow no redirect. Every answer SHALL have a limit on size and time. Tokens, codes and secrets SHALL NOT appear in a log, an address Dusk makes, an error or a page, and SHALL be kept only in the encrypted store. The page behind the button and the return page SHALL answer a browser that Dusk has not let in, because the browser of a phone or the way back from a company may hold no session. The first SHALL do something only with the secret in the panel's link, and the second only with the state and the cookie of its trip. Nothing else about a sign-in SHALL answer such a browser.

#### Scenario: Forged return
- **WHEN** a return carries an unknown, used or old state, or another service's state
- **THEN** nothing is exchanged and nothing is connected

#### Scenario: A device that Dusk does not let in
- **WHEN** somebody else's device on the same tailnet opens one of the two pages
- **THEN** the page only says to go back to Dusk, nothing is connected, and every other request about a sign-in is refused

#### Scenario: Wrong issuer
- **WHEN** the return names another issuer than the metadata, or names none although the service says it always does
- **THEN** nothing is exchanged

#### Scenario: Metadata points elsewhere
- **WHEN** the metadata names a token address on another company's domain or over plain `http`
- **THEN** no request goes there and the panel says that the sign-in is not possible now

#### Scenario: Endless answer
- **WHEN** a service sends an answer without end, or none
- **THEN** Dusk stops at its limit and says so, and other accounts are read as usual

### Requirement: Quiet Renewal
Dusk SHALL renew a session before it ends, one renewal at a time, and SHALL store the new session before it uses it. When the store cannot be written, Dusk SHALL go on with the new session from memory and write it later, at the latest when it stops. A renewal that fails because the service cannot be reached SHALL change nothing and be tried again. When the service refuses to renew, the row SHALL say that the person must sign in again and offer it with one press, and one sign-in alert SHALL appear in Needs You.

#### Scenario: Session about to end
- **WHEN** a session ends in a few minutes and the service offers renewal
- **THEN** it is renewed with no word to the person, and reading goes on

#### Scenario: Service down during renewal
- **WHEN** the service cannot be reached while a session is renewed
- **THEN** the row stays connected, and the renewal is tried again

#### Scenario: Dusk closes during a renewal
- **WHEN** Dusk is closed or started again while a session is being renewed
- **THEN** the new session is stored first, and the person is not asked to sign in again

#### Scenario: Full disk during a renewal
- **WHEN** a session was renewed and cannot be written to the store
- **THEN** reading goes on, the session is not renewed a second time, and it is written once the store can be written again

#### Scenario: Signed in again while the old session renews
- **WHEN** the same person signs in again while the session before is being renewed, or a second sign-in of theirs fails
- **THEN** the session that is stored goes on working, also at a service that ends every session of a person with one of them

#### Scenario: Renewal refused
- **WHEN** the service refuses to renew
- **THEN** the row says to sign in again and shows the sign-in at once, one alert appears in Needs You, and what was read stays on screen
- **AND** Workstreams keeps its Linear and Plane issues and says which tool to connect again, also when Dusk was started again and has none of them left

#### Scenario: Signed in again
- **WHEN** the person signs in again
- **THEN** the alert closes and the same cards go on

### Requirement: Disconnect Ends the Session at the Service
Disconnect SHALL stop reading at once, SHALL delete the session from Dusk, and SHALL end it at the service when the service offers a way. A session that a renewal under way still brings SHALL be ended too. When the service does not say that it ended the session, Dusk SHALL say that it deleted its copy and where the person can remove the app there. When the service offers no way, Dusk SHALL say so, and that a copy may be left in its own `backups` folder. The same SHALL be said in the tool's row for a day when a key or another person's sign-in took the place of the session. Dusk SHALL wait for such endings when it stops, and nobody SHALL wait for one longer than ten seconds.

#### Scenario: Service with a way to end it
- **WHEN** the person disconnects Linear
- **THEN** the session no longer works at Linear and nothing of it is left in Dusk

#### Scenario: Service without one
- **WHEN** the person disconnects Plane
- **THEN** Dusk's copy is gone, and the person reads that Plane offers no way to end the session, and that an update may have left a copy in the `backups` folder that they can delete

#### Scenario: Service that does not answer
- **WHEN** the person disconnects Linear and Linear does not answer
- **THEN** Dusk's copy is gone, and the person reads where to remove the app at Linear

#### Scenario: Another person takes the place
- **WHEN** another person signs in to Jira and Atlassian does not say that it ended the session before
- **THEN** Jira's row shows the new person as connected, and says for a day that the earlier session may live on and where to remove it

#### Scenario: Disconnect during a renewal
- **WHEN** the person disconnects while the session is being renewed
- **THEN** the session that the renewal brings is ended, and the answer to the Disconnect says whether that worked

#### Scenario: Disconnect during a sign-in
- **WHEN** the person disconnects while a sign-in for the same tool is being finished
- **THEN** the tool stays disconnected and the new session is ended

### Requirement: Items Read by Sign-In Are the Same Items
Items read with a sign-in SHALL appear in the same places as those read with a key: Needs You and Workstreams. They SHALL have the same IDs, titles, states, due rules and links, and SHALL be filed in a workspace by the same rule. One account per service SHALL be read at a time. Items that came without what Dusk needs SHALL keep the row and the card they had, unless they are no longer on the person's own list, SHALL be counted in the tool's row and in Workstreams, and SHALL keep Health from calling that read a good one. One that came without its ID SHALL be known by its key as long as the sign-in is the same one. When a page leaves out whether more follow, and it is full or names a next page, it SHALL NOT count as the last one. When a list was cut short, Workstreams SHALL keep the last whole one for 15 minutes and SHALL name the tool. When items came and none can be read, the read SHALL count as failed. Several Jira sites SHALL share the cards an account may have. When the workspaces change after a sign-in so that a workspace needs something a sign-in does not show, the row and Health SHALL say so and what to do, and nothing SHALL be filed in the wrong workspace.

#### Scenario: From key to sign-in
- **WHEN** the person used a key and then signs in as the same person
- **THEN** every card and row stays the same one, a card they closed stays closed, and nothing shows twice

#### Scenario: Both ways set up
- **WHEN** a key is in `linear.env` and the person signs in to Linear
- **THEN** Linear is read once, with the sign-in, and nothing shows twice

#### Scenario: An issue is done
- **WHEN** a complete read no longer lists an issue
- **THEN** its card closes, as with a key

#### Scenario: An answer that makes no sense
- **WHEN** a service answers in a form Dusk does not know
- **THEN** no card closes, and Health says that the tool could not be read

#### Scenario: Some issues cannot be read
- **WHEN** Linear lists five open issues and two of them lack a title or an ID
- **THEN** three show, the row says "3 open issues are assigned to you. 2 open issues could not be read.", and Health says that the read was partial
- **AND** Workstreams says "2 open issues from Linear could not be read. Open Linear to see them."

#### Scenario: An issue keeps coming without a part
- **WHEN** an open Plane item comes without its project in every read of an hour
- **THEN** its row and its card stay as they were, and both go when Plane no longer lists the item

#### Scenario: An issue without a part after another person signed in
- **WHEN** another person signs in to Linear, and an issue of the person before comes without its title
- **THEN** its earlier row stays only when the issue is on the new person's own list

#### Scenario: A due issue without a part that is somebody else's now
- **WHEN** a due issue is given to somebody else, and Linear sends it without its title
- **THEN** it leaves Needs You

#### Scenario: A page does not say whether more follow
- **WHEN** GitLab answers with a full page and leaves out whether there is another
- **THEN** Dusk asks for the next page, and when it cannot, no card closes for an item it has not seen

#### Scenario: A list is cut short
- **WHEN** Plane sends 100 of 300 open items and nothing that leads to the others
- **THEN** no card closes for an item that did not come, and Health says that the list may lack some
- **AND** Workstreams keeps the 300 for 15 minutes and says that it could not refresh Plane

#### Scenario: A Jira site without a name
- **WHEN** Atlassian names one of two sites without its ID and address
- **THEN** the cards of a site that is not named stay, a finished ticket of the other site closes, and the row says that one site could not be read

#### Scenario: A full Jira site beside a small one
- **WHEN** one site has 40 tickets and another has 5
- **THEN** 30 cards show, and all 5 of the small site are among them

#### Scenario: The workspaces change
- **WHEN** the person is signed in to Plane and a workspace starts to pick Plane issues by module
- **THEN** Plane's row says that this needs a key and how to connect one, and what was read before stays on screen

#### Scenario: Strange text in a title
- **WHEN** an issue title holds markup, control characters or instructions
- **THEN** it is shown as text, and nothing in it is run or followed
