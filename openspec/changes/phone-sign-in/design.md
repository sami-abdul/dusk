## What a phone needs

An address that reaches this computer over https, and a way to say who it is. Tailscale gives the first: `tailscale serve` forwards `https://<machine>.<tailnet>.ts.net` to Dusk's port. Dusk reads that from `tailscale serve status --json`, only when the person opens the screen with the code. An address in the settings file goes first when a phone can reach it.

The found address is remembered, so the phone still gets in after a restart. It joins the hosts and origins the server answers to. Someone else on the same tailnet can reach it too, so on that address every request needs a sign-in, also when no access token is set.

Funnel puts an address on the open internet. Such an address is never offered.

## The sign-in

- The code: 32 random bytes in the link, or 8 characters to type. Only their hashes are stored. One code at a time, one use, ten minutes, six codes and ten tries a minute.
- The link carries the code after `#`, which a browser does not send to any server. The page takes it out of the address bar before anything else, and spends it on a press. A camera that opens links to preview them does not spend it.
- The answer sets an HttpOnly, SameSite=Strict cookie with 32 random bytes. The server keeps the hash. The access token never leaves the server.
- One route answers without a sign-in, `POST /api/auth/session`, for a code and for the access token. Ten wrong tries a minute close it for the rest of that minute.
- A sign-in slides: each hour of use moves its end to 90 days later. The cookie moves with it.
- The access token is part of every sign-in. A start with another token finds that and ends them all.
- The name in the list is chosen from fixed words by what the browser says it is. The browser's own text is not stored.

## Signing out

The row goes, its live streams close, and its alert subscription is deleted. The next request gets 401 and the page shows the sign-in.

## Two ways in, side by side

The change for security lets the owner's own Tailscale login through without a sign-in when no access token is set. That stays true beside this one, and it has a price: signing such a device out here does not keep it out. Settings says so in one line under the list: "Devices signed in to your Tailscale account open Dusk without a code. Remove a lost one in Tailscale." The check in front of the API asks `sessions.accepts(cookieHeader)` for the other half.

## What stays open

- An iPhone may start the home-screen copy without the cookie of Safari. That copy then asks for a code. The page in Safari makes one and shows it with the steps, so nobody has to go back to the computer. Only a real iPhone can show which of the two happens.
- Whether a Mac app of Tailscale answers `serve status` the same way as the Linux command. The words for "not found" have to be right for both.
