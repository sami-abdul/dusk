## Context

Today Linear, Jira, Plane and GitLab connect with a key the person makes on the tool's website. The open question was whether a session from a self-registered sign-in can read what Dusk shows today: the items assigned to the person, with title, state, due date, priority and link.

## Can each service deliver

Yes, all four. Read on 23 December 2026 from each company's own pages, public metadata and, for Plane, its published server. No app was registered, no one signed in and no tool was called. What only a real account can show is in the guide of the pull request.

| | Linear | Jira | Plane | GitLab |
|---|---|---|---|---|
| Address Dusk reads | `mcp.linear.app/mcp/readonly` | `mcp.atlassian.com/v2/mcp` | `mcp.plane.so/http/mcp` | `gitlab.com/api/v4/mcp` |
| What gives the items | `ListIssues`, or `list_issues` on older sessions | `searchJiraIssuesUsingJql` | `workitem` with `action: list` | `list_todos` |
| Access asked for | `read`. The session cannot reach anything that writes | `search:jira:agent-interface`, `read:me`, `read:account`, `offline_access` | `read` | `mcp`, the only kind it offers. Dusk also sends GitLab's own read-only header |
| Where it may send the person back | This computer. Other `https` addresses are not documented, so Dusk asks and falls back | This computer only, unless an organisation admin adds an address | This computer only | Any `https` address |
| Disconnect at the service | Yes | Yes. The app can stay on the person's list of apps | It offers no way, and no page that lists sign-ins. Dusk deletes its copy. An update of Dusk may have kept another in the `backups` folder, and the person reads that | Yes |
| Who cannot use it | | People whose admin turned it off | People who host Plane themselves | People who host GitLab themselves, or who are in no group that allows it |

Pages:

- Linear: `linear.app/docs/mcp`, `mcp.linear.app/.well-known/oauth-protected-resource/mcp/readonly`, `mcp.linear.app/.well-known/oauth-authorization-server`.
- Jira: `developer.atlassian.com/cloud/rovo-mcp/guides/supported-tools/`, `support.atlassian.com/security-and-access-policies/docs/available-atlassian-mcp-server-domains/`, `support.atlassian.com/atlassian-ai-gateway/docs/how-to-upgrade-from-atlassian-mcp-v1-to-atlassian-mcp-v2/`, `mcp.atlassian.com/.well-known/oauth-protected-resource/v2/mcp`.
- Plane: `developers.plane.so/dev-tools/mcp-server`, the published package `plane-mcp-server` 0.3.7, `mcp.plane.so/.well-known/oauth-protected-resource/http/mcp`.
- GitLab: `docs.gitlab.com/user/model_context_protocol/mcp_server/` and `/mcp_server_tools/`, `gitlab.com/.well-known/oauth-protected-resource/api/v4/mcp`.

Plane publishes its server, so that one was also run in a closed container against a made-up Plane. An app registered with `read` alone signs in, lists the person's open items with title, state, due date and priority, and renews. An `https` return address is refused. A renewal ends the old renewal token at once. An app the server no longer knows gets a bare error page in the browser, so a second press registers again.

Slack offers no registration address, so it keeps its key.

## Goals / Non-Goals

**Goals:**
- One press, a normal sign-in, and the items show.
- Reading only, with the least access each service offers.
- Never a dead end, whatever device the browser is on.

**Non-Goals:**
- Changing issues through a sign-in.
- A person's own GitLab or Plane server, and Jira Data Center. They keep the key.
- Reading anything but issues, to-dos and who the person is.

## Decisions

- **Jira through v2.** Atlassian turns v1 into v2 on 1 March 2027 and registrations made for v1 then stop working.
- **Plane registers at `/http/register`.** The address `/register` belongs to another issuer on the same host.
- **Only what the metadata names.** Dusk starts from one fixed address per service, checks that the resource and the issuer name themselves exactly, and talks only to `https` addresses on the company's own domain that this metadata names. No redirect is followed. Every answer has a limit on size and time.
- **A session of its own kind.** It is stored as `remote_oauth` in the encrypted store. The readers and checks that send a key to the plain APIs do not take it, so it never goes to an address it was not made for.
- **Registration is kept in the encrypted store** and used again after a Disconnect. It is made again only when the return address is not on it, when it ran out, or when the service no longer knows it.
- **The button is a link.** The panel asks this server for a sign-in when it opens, which calls nobody outside. The link opens in a new tab, so no popup blocker stops it, and it works in an installed phone app whose browser keeps other cookies. Opening it sets the cookie, makes a fresh state and PKCE pair and goes on to the company.
- **Where the person comes back.** Dusk on `127.0.0.1` or `localhost`: straight back, for all four. Dusk opened over `https` from another device: straight back for GitLab and Linear. Otherwise the service returns to the computer Dusk runs on, which the browser on another device cannot open. The panel says so before the press, and takes the address of that last page. The same state, issuer and PKCE checks apply to it.
- **A reopened panel goes on.** A phone may drop Dusk's page while the person is on the company's page. A panel that opens again is given the sign-in that is under way for the same tool and address, so the address the person copied still fits.
- **The row says connected only when it is.** After the exchange Dusk reads the person's name and one real list. If the service refuses that, or sends items of which none can be read, the session is ended and the reason and the key are offered.
- **Quiet renewal.** One renewal at a time, ahead of the end. The new session is stored before it is used, since the service has ended the one before. When the disk is full, Dusk goes on with it from memory, writes it once a minute at most, and tries once more when it stops. A failed connection changes nothing and is tried again. Only a refusal by the service ends the session, and that files the sign-in alert Dusk already has.
- **One account per service.** A sign-in replaces a pasted key and a key replaces a sign-in, whose session is then ended. The items keep their IDs, so the cards and rows stay the same ones.
- **A new sign-in is safe from the end of an older one.** Some services end every session of a person with one of them. So a session that is just being ended ends before the new one is made, and an older session of the same person, or of one Dusk cannot name, is left to run out.
- **A sign-in is offered only where it can bring something.** A workspace can pick Linear issues by initiative and Plane issues by module, which only the key's answers name. The row then offers the key and gives the reason. When the workspaces change after a sign-in, the row and Health give the same reason and what to do.
- **What is missing is said.** An item without the parts Dusk needs is left out, its stored row stays for as long as the item comes, and the tool's row and Workstreams count it: "1 open issue could not be read." One that is whole on either list, the person's own or everyone's, is whole. Dusk knows the row by the item's ID, or by its key as long as the sign-in is the same one. What one list leaves out the other may name, so both lists count for that. The person's own row, and a row read as another person, stay only when the item is on this person's own list, because it may be somebody else's now. An item with neither can be any of them. The read is then incomplete, and for 15 minutes no row closes for being missing. When items came and none can be read, that is an answer that makes no sense, and never an empty list.
- **A list ends when the service says so.** When a page leaves out whether more follow, and it is full or names a next one, Dusk asks for that. When it cannot, what came is used and the read is incomplete, so what is missing counts as unknown and not as done. Plane also counts its items, so a page that says nothing else still shows that some are left. Health then says that the list may lack some. Workstreams keeps the last whole list for the same 15 minutes and says that it could not refresh the tool. At the most that Dusk reads, the read fails only when the service says that more follow.
- **Once a minute.** Dusk syncs every 30 seconds with a window open. A signed-in service is asked at most once a minute, and waits as long as it asks for when it is busy.
- **Disconnect deletes first and then ends the session at the service** with the copy in memory, both of its tokens at the same time. A service that hangs or a restart in between can then not leave a live session on the disk. A renewal that is under way is waited for, and what it brings is ended too. The person is told when the service has no way to end it or did not say that it did. After a key or another person took the place of a sign-in, the tool's row says so for a day. Nobody waits longer than ten seconds, and a Dusk that stops waits as long.
- **An item knows how it was read.** Dusk stores with each item which account it was read with. An item from a sign-in says that it is only read, so the page shows a link to it and no button that would be refused. An item from a key keeps its buttons.
- **An open list follows the live state.** Every open page hears of each check Dusk makes and of each account whose state changed. The list of tools asks for its rows again then, once for each, and has no clock of its own. Answers can overtake each other, so one that was asked for before the last one shown is dropped.
- **A Plane key says whose it is.** Only a key pasted in Connectors asked Plane for its owner. One in `plane.env` was matched by the names in the settings alone, and a new install has none there, so its read failed for good. Now a key of a host that names nobody asks too. A host that names somebody is matched by that, as before, because its key may belong to somebody else. When that fits nobody, a guess could show another person's items as one's own, so the row says what to add.
- **Text is text.** Titles and names are stripped of control characters and cut to a length. A link is kept only when it is `https` on the service's own domain. Dusk calls a fixed list of reading tools and follows nothing a tool says.

Rejected:

- An app registered by the project with each company: it needs a secret in a public repository, or a server of ours in between.
- The plain API with the same session: `api.linear.app`, `api.plane.so` and `api.atlassian.com` offer no registration.
- Opening the company's page from a script after the press: phone browsers block it.

## Risks / Trade-offs

- Linear answers in one of two styles, depending on the session. Dusk asks in the newer one first and falls back.
- These doors are made for assistants, and a company can change them. A read that no longer makes sense is a failed read: the cards stay, Health says so, and the key still works.
- GitLab gives this kind of access no narrower form. The panel says that Dusk only reads.
- Workstreams uses the same read as Needs You, so with a sign-in it shows open issues only. Finished ones, and the colours a team gave its states in Linear, need the key.
- Linear and Plane are read up to 1,000 open issues of the person, plus the 100 open issues of everyone that changed last. With more than 1,000 the read fails and Health says so. Jira gives up to 300 issues on each of at most 10 sites and GitLab 300 to-dos, both the first ones, and then no card closes for being missing. An account shows 30 cards, and several Jira sites share them in turn.
- A session that is left to run out stays alive at the service for hours, or until its renewal token ends. Ending it could end the one the person has just made.
