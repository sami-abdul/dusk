## What a phone needs

An address that reaches this computer over https, and a way to say who it is. Tailscale gives the first: `tailscale serve` forwards `https://<machine>.<tailnet>.ts.net` to Dusk's port.

An https address in the settings file goes first. Then comes the one Tailscale carries, which Dusk reads from `tailscale serve status --json`. A plain http address in the settings is the last choice, because no alert reaches a phone over it.

When the settings name a Tailscale address, an answer from Tailscale counts more: that name may be old, off or open to the internet. The address in the settings counts while Tailscale does not answer, and where it is not on this computer, since another one may carry Dusk then.

Nothing about the found address is stored. Dusk asks Tailscale each time the screen with the code opens, and when a request comes for a `.ts.net` name or from a port of one that it does not know, at most once in five seconds. So the phone still gets in after a restart, and a machine that got a new name is found by it. The found address joins the hosts and origins the server answers to, and the one before it leaves them. The name has to be the one the machine has now: Tailscale keeps old names in its serve settings.

Funnel puts an address on the open internet. Such an address is never let in by itself, and never offered to a phone, also when the settings name it. The command that the screen shows then sets the same port up again without Funnel. When the port carries another program too, or leads here at some path only, it takes no more than Dusk's own place off it, and the next check goes on from there. A private address beside an open one waits until then: both have the same name, so answering to it would answer to the internet.

An alert leads to a path without a host. The address in the settings can be one that only this computer opens, while the phone came in at the one Tailscale carries.

## Who is let in

The rule of the security change stays, with one more way in front of it. `letInAs` first asks the sign-ins for the request's cookie, and then goes on as before: with an access token everybody brings it, without one this computer and the owner's Tailscale devices get in. `stillLetIn` gets the same line. The mark of a sign-in is `{ kind: 'session', value: <ID of its row> }`.

The host a request asks for decides nothing. `tailscale serve` passes on the Host a visitor writes, and the request then arrives from this computer's own address. So a request with any header of a proxy is not from this computer, whatever its Host says.

A page or an alert that a sign-in left behind carries the same mark, so there is one list to ask and nothing else to clear.

## The sign-in

- The code: 32 random bytes in the link, or 8 characters to type. One code at a time, one use, ten minutes. It lives in the server's memory and is never stored, so a restart ends it, and a screen that shows it says so as soon as Dusk answers again. A screen that opens shows the code there is while nobody used it and at least two minutes are left. So the setup and Settings, open at the same time, do not end each other's code.
- The link carries the code after `#`, which a browser does not send to any server. The page takes it out of the address bar before anything else, and spends it on a press. A camera that opens links to preview them does not spend it.
- Signing somebody out ends a code that nobody used yet. Every signed-in phone can show one, so the lost one may have seen it.
- A browser that is signed in and signs in again keeps its row and its cookie. Its other pages hold that cookie, and one that is refused in between would drop what was typed in it.
- On a copy without an access token, the computer itself gets in without a sign-in. A code used there makes none, since signing it out would change nothing. The code stays for the phone.
- The page sends a random name for its own try with the code. When the answer gets lost, the same code with the same name works once more within its ten minutes and gives a new secret to the same row. Anybody else with that code is refused.
- The answer sets a cookie with 32 random bytes. The server keeps the hash. The access token never leaves the server.
- One route answers without a sign-in, `POST /api/auth/session`, for a code and for the access token.
- A sign-in slides: after an hour of use its end moves to 90 days later, and the cookie moves with it.
- A fingerprint of the access token is part of every sign-in. A start with another token, with one where there was none, or with none where there was one ends them all.
- The name in the list is chosen from fixed words by the page. The browser's own text is not stored.
- A sign-in made with a code lasts until it is signed out here, also when its person is later left out of the Tailscale list. The owner showed them the code. Settings says so.
- The page of a link stands before the app and asks the server nothing until the press. On a phone it goes on with the steps for the Home Screen, on a computer with the app.
- A browser that got in with a code does not open setup by itself. The code comes from the last screen of setup, which is still open on the computer, and two of them would refuse each other's answers.
- The screen with a code asks what became of its own code. The newest code is another one as soon as the phone makes one for its Home Screen.

## The cookie

`HttpOnly`, `SameSite=Strict`, for the whole address. Each copy has a name of its own for it, since two copies on one computer would otherwise sign each other's browsers out. Over https it is `Secure` and its name starts with `__Host-`, so no other name on the same network can set or replace it. Behind Tailscale the server itself speaks http, so it takes the scheme from the proxy's header, and only on a connection from this computer. A proxy on another computer cannot be told from a visitor who writes the header himself. The cookie then keeps its plain name and is still marked `Secure`.

Every machine of a tailnet can set a cookie for the whole tailnet, but none whose name starts with `__Host-`. So over https the server reads that name alone. Otherwise somebody who was signed out could put their old cookie into the owner's browser, and it would be taken for the phone that was signed out.

Cookies do not know ports. Another service on the same name, such as one that Tailscale carries at port 8443, gets this cookie with every request. That is why it holds nothing but a random value: no access token, nothing of the person's, and it can be signed out.

## Wrong tries

Ten wrong tries in a minute close the typed way for the visitor who made them, and a hundred for everybody. A visitor is the address that the proxy on this computer names, or the one the connection comes from.

A proxy on another computer names its visitors too, but it cannot be told from somebody who writes such names himself. So the people behind it are told apart, one of them cannot keep the others out, and all the names from one address have a hundred tries together.

Only different ones count. The same wrong token again is no new guess, so a forgotten script with an old token keeps none of the other scripts out.

A stranger can use up the hundred. So two ways stay open. The link's own code never counts and is never closed, since nobody can guess 32 random bytes. A person at the computer itself has a count of their own, so they can always sign in there and show a new code.

A wrong token in the `Authorization` header counts per visitor too. Otherwise the limit on the sign-in route would have a way around it.

## Signing out

The row goes. `LivePages` ends every open page that the rule would not let in now, alerts stop because the same rule is asked before each one, and the next request gets 401.

Dusk asks the rule again right before a request acts: once the whole request is here, before it makes a code or has Tailscale lead an address here, before anything goes to an agent or a tracker, and before it stores something that it had to wait for, such as a file, a key or a machine. The question travels with the answer to the request (`access/asker.ts`), and the few places that send or store something ask it there. So a new route that sends something cannot forget it. One that stores something after a wait has to ask by itself. What Dusk does by itself has nobody to ask about and goes on, and so does what is left running once a request has its answer, such as a press that connects a machine. A request has five minutes to arrive.

The pages that sign Dusk in to a tool ask for no sign-in to Dusk, because a phone may open them in another browser than its Home Screen. Their link is a secret that a signed-in page was given. So signing somebody out ends all of these that are under way, also one that just came back, as it does with a code nobody used yet. Nothing is stored for it, and whoever wants to go on presses again.

On a copy without an access token the owner's Tailscale devices need no code. A signed-out phone would walk back in through that door. So signing out also keeps the Tailscale device out that used the sign-in, until it signs in with a new code. Dusk notes the device with each request. When Tailscale was silent all that time, the phone still brings the cookie of the sign-in that was ended, and that gives it away once Tailscale names it. A phone whose cookies were cleared by then gets in as any other device of the owner's. So the question in Settings says to remove a lost phone in Tailscale too. Devices that never signed in with a code are not in the list, and Settings says the same about them.

## Alerts from before the update

Before this update a browser signed up for alerts with the access token alone. Those alerts go on, so that the owner misses no question. Such a browser is in no list, so Settings has one row for all of them, with their number and a button that ends their alerts. One that signs in again gets a row of its own and leaves that one.

## Nothing stays on the phone

At the first refusal the page forgets what it holds: the storage of the tab and of the browser, every cache, and the alerts that still stand on the phone. Then it loads itself again, which is the one sure way to empty its memory, and shows the sign-in. Two choices for the device itself stay, since they say nothing of the person's: light or dark, and that this browser gets no alerts. Answers of the API are marked `no-store`, media too, so the browser keeps none either.

The page does this only when the server says so, with `x-keep-nothing` on its 401. The server says it to every stranger, and always to a browser that brings the cookie of a sign-in that the person ended. So when such a browser gets in another way, the server takes the old cookie from it. Four refusals carry no such mark, because they are no signing out, and typed text has to survive them:

- Tailscale did not answer, so nobody knows whose device it is. This 401 carries `Retry-After`. The page asks again by itself and opens as soon as it is let in. A `tailscale` command that is away counts as no answer when the request carries Tailscale's own headers, because it came through Tailscale then. That happens while Tailscale is updated.
- The browser still brings the cookie from before this update.
- The browser is on the computer that Dusk runs on, where the access token was set or changed. That ends every sign-in, and a phone keeps nothing then.
- Another proxy in front of Dusk answered in its place.

The page then asks for the sign-in and keeps the text.

A phone that is off or away from the network learns of its sign-out only when it reaches Dusk again. Until then it can still show what was open. Settings says that too, before the person signs it out.

## One press for Tailscale

When Tailscale is there and carries nothing for Dusk, the screen offers a button that runs the command shown under it, `tailscale serve --bg`. It takes the first https port that serves nothing yet, never changes an address that is in use, and never opens one to the internet.

- What Tailscale serves is in its own settings. A web server that listens on the computer without Tailscale is not, and `tailscale serve` would take its place at the Tailscale address. So Dusk asks at the port first, only at an address of the computer itself. Where Tailscale runs without a network interface, no address of it is one, and it leads what comes in to `127.0.0.1`. Dusk asks there then.
- Dusk reads Tailscale's settings again at the press. The command is made from that answer, so an address that came up since the screen opened is used and not set up twice.
- Where https has to be allowed for the tailnet first, the command prints a link and waits. It goes on by itself once that is done. Dusk lets it wait for ten minutes, shows the link on every screen that opens meanwhile, and looks every three seconds whether the address is there. One command runs at a time, and it ends with Dusk. Without a link it gets 15 seconds. `tailscale` can be a script that starts the real program, so everything it started ends with it. Where the command prints the link and does not wait, the link stays and the button comes back under it.
- On Linux only an administrator may change what Tailscale serves, unless somebody allowed a user to. The command then says so, with the words that allow it, and the screen shows them. It can say so long after the press was answered, once https is allowed. So the server keeps the last refusal, and every screen shows it until the next press, or until an address leads here.
- An address that is open to the internet gets no button. What to do about it may concern more than Dusk, so a person runs that command.

This is the second pull request of this change.

## What stays open

- An iPhone may start the home-screen copy without the cookie of Safari. That copy then asks for a code. The page in Safari makes one and shows it with the steps, so nobody has to go back to the computer. Only a real iPhone can show which of the two happens.
- Whether a Mac app of Tailscale answers `serve status` the same way as the Linux command. The words for "not found" have to be right for both.
