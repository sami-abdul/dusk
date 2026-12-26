## 1. The answer per service

- [x] 1.1 Read each company's pages and public metadata, and write in the design what each can deliver
- [x] 1.2 Run Plane's published server against a made-up Plane: registration, `read` alone, renewal and the shape of its rows

## 2. A company server to test against

- [x] 2.1 A fake that follows the standards: resource and issuer metadata, registration, PKCE, resource indicators, `iss`, renewal that changes the token, ending a session, and tools over HTTP
- [x] 2.2 The same fake misbehaving: slow, endless, wrong issuer, foreign addresses, forgotten registration, refused return address, limits

## 3. Sign-in on the server

- [x] 3.1 Discovery, registration, exchange, renewal and ending, with limits on size, time and addresses
- [x] 3.2 Attempts: start, open, return, paste, and their state for the panel
- [x] 3.3 Return pages in plain words for every outcome
- [x] 3.4 Sessions in the encrypted store, quiet renewal, the sign-in alert, Disconnect, and a key that replaces a sign-in
- [x] 3.5 The request guard lets the open and return pages through with their own proof, and nothing else

## 4. Reading

- [x] 4.1 Linear in both answer styles, Plane, Jira on one or more sites, GitLab to-dos
- [x] 4.2 The same items as with a key: IDs, due rules, workspaces, closing, no doubles
- [x] 4.3 At most one read a minute, waiting times kept, odd answers never close a card
- [x] 4.4 Workstreams from a sign-in, and a plain refusal for changes

## 5. The panel

- [x] 5.1 Sign-in first, key behind "Use a key instead", waiting, connected, refused, paste
- [x] 5.2 Browser checks at 1440x900, 1100x760 and 390x844, light and dark, keyboard only, slow and failing answers

## 6. Guide

- [x] 6.1 How to try each service with a real account in two minutes, and what to expect

## 7. After the two reviews

- [x] 7.1 A session that the company did not say it ended is told, also after a key or another person took its place. Dusk waits a few seconds for such endings when it stops
- [x] 7.2 A new sign-in of the same person outlives the end of an older session, and a renewed session outlives a store that cannot be written
- [x] 7.3 The pages that ask for an address say that it is for Dusk alone, and a Disconnect from Plane says where a copy may be left
- [x] 7.4 Odd values from a company count as unknown, and none of its texts takes long to read
- [x] 7.5 A sign-in that ran out is put right in the tool's own row, and no stand-in can take the place of a real account
- [x] 7.6 No sign-in where a workspace picks issues by something a sign-in does not show: the row gives the reason and offers the key
- [x] 7.7 Items that came and could not be read are counted in the row and in Health, and none readable is a failed read
- [x] 7.8 Several Jira sites share the places an account has, and an item that is only read says where to change it
- [x] 7.9 A panel gets a new link by itself when Dusk is back, as after a restart, and says in the words of the rest of the page why none came

## 8. After the merge

- [x] 8.1 A full page that does not say whether more follow is never taken for the last one, so no card closes for an item on a later page
- [x] 8.2 An item that keeps coming without something Dusk needs keeps its row and its card, known by its ID or its key
- [x] 8.3 Workstreams says how many open issues of a tool it had to leave out
- [x] 8.4 A list that was cut short leaves the last whole one in Workstreams for a while, and the page says that it could not refresh that tool

## 9. Rows that stay true

- [x] 9.1 An open list of tools, in setup or in Settings, follows what Dusk last read and checked, without being loaded again
- [x] 9.2 A Plane key in the settings file needs no word about whose it is. Where Plane does not say and the settings do not fit, the row and Health say what to add and where
- [x] 9.3 `docs/settings.md` names the entries that say who the person is in Plane
- [x] 9.4 Health says from the first failed read on what the row of the tool says, with the button to Settings where that puts it right

## Left for later

None of these loses anything for good:

- When a tool goes from a key to a sign-in or back, and the first read after that lacks an issue, the row of that issue drops out until the next full read.
- A sign-in that comes back after a key was pasted in between takes the place of that key.
