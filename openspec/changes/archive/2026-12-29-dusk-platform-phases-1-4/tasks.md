## 1. Phase 1: specification

- [x] 1.1 Archive the finished changes from pull requests 11 and 12, and check that `openspec validate --all --strict` still passes
- [x] 1.2 Write the proposal, design, specs and tasks for Phases 1 to 4, and check that strict validation passes

## 2. Phase 1: shared package

- [x] 2.1 Create `packages/shared` as `@dusk/shared` with typed ESM exports, and check that the server and the web app both resolve it
- [x] 2.2 Build it first in the root `typecheck`, `test` and `build` scripts and on install, and check each script in a clean checkout
- [x] 2.3 Move the shared types into the package with re-exports at the old paths, and check that both packages typecheck
- [x] 2.4 Move queue ordering, badge counts, decision policy, reply context and hashing into the package, and check that the existing tests still pass
- [x] 2.5 Add schemas for the shared contracts, and test that a real dashboard snapshot passes and that unknown fields are dropped
- [x] 2.6 Add the contract files for environments, onboarding and connectors, each with tests
- [x] 2.7 Check that the built web app contains no validation library

## 3. Phase 1: brand

- [x] 3.1 Add the brand module with name, tagline, placeholder links, theme colours, settings folders and logo geometry, with unit tests
- [x] 3.2 Add `DuskLogo`, and use it in the sidebar, top bar and sign-in screen
- [x] 3.3 Fill `index.html`, the manifest, the service worker and the tab icon from the brand module, and test the built files
- [x] 3.4 Draw the 192 px and 512 px icons from the same logo, and check that the crescent fits the maskable safe area
- [x] 3.5 Replace visible product names in the web app and the server, and add a test that fails when one is written out by hand
- [x] 3.6 Look up settings in `~/.config/dusk` after `~/.config/command-inbox`, with tests for each case, and describe it in the README

## 4. Phase 1: host adapters

- [x] 4.1 Define the quota, watch, vault and dictation adapters and their registry in `server/src/adapters`
- [x] 4.2 Route the health collector, the vault reader and the dictation endpoint through the adapters, and check that the existing health tests still pass
- [x] 4.3 Use the default vault folder only when it carries the vault's sync file, and test an unrelated `vault` folder
- [x] 4.4 Add `capabilities` to `GET /api/health`, and test that the earlier fields are unchanged and that no path appears
- [x] 4.5 Test a host with none of the tools: the sync completes, and no check, card or warning mentions them

## 5. Phase 1: verification

- [x] 5.1 Run `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm test:ui` and `openspec validate --all --strict`
- [x] 5.2 Check that `web/src/components/liquid-glass/` is unchanged and that no private name, path or secret is in the diff

## 6. Phase 2: T3 environments

- [x] 6.1 Build the environment and route store in `server/src/t3-host`, and test that one server added over two routes stays one environment
- [x] 6.2 Probe routes and fail over between them, and test failure, recovery and an unstable route
- [x] 6.3 Connect by direct pairing, and test that no credential reaches a response, live event or log
- [x] 6.4 Read threads and asks through T3's own interface without the kit's `t3-history` command, and test on a host that lacks it
- [x] 6.5 Carry the environment identity on threads, cards and replies, and test two environments that share a thread identifier
- [x] 6.6 Add environment and route status to the interface in `web/src/components/environments`
- [x] 6.7 Upgrade a single-host database, and check that no card is lost or duplicated

## 7. Phase 3: onboarding

- [x] 7.1 Store onboarding progress in `server/src/onboarding`, and test that it resumes after a reload and a restart
- [x] 7.2 Build the sample inbox, and test that no action endpoint is called
- [x] 7.3 Build the connect screen on the Phase 2 environment service
- [x] 7.4 Build the import preview and cleanup choice, and test that leaving the preview changes nothing
- [x] 7.5 Build the connectors screen on the Phase 4 registry
- [x] 7.6 Build alerts and phone pairing, and test that a used or expired code is refused
- [x] 7.7 Check that an existing install does not open onboarding by itself

## 8. Phase 4: connectors

- [x] 8.1 Build the connector registry and consent records in `server/src/connectors`, and test that nothing is fetched before consent
- [x] 8.2 Reuse connections T3 already holds
- [x] 8.3 Link accounts with OAuth, and test that no credential reaches a response, live event or log
- [x] 8.4 Import one chosen MCP settings file, and test that its secret values are never kept, shown or logged
- [x] 8.5 Add Linear, Plane, GitHub, Gmail, Missive and WhatsApp with their access limits, and test that each forbidden action is refused
- [x] 8.6 Require confirmation of the exact message before a Missive or WhatsApp send, and test an edit made during confirmation
- [x] 8.7 Disconnect an account, and test that its credential, sync and open alerts are gone
- [x] ~~8.8 Finish WhatsApp replies and deferred Gmail drafts~~ Struck: Gmail was put off on 21 December. A reply on WhatsApp opens WhatsApp with the text or copies it, as it is meant to
- [x] 8.8a Send confirmed Slack and Missive replies and save confirmed Outlook drafts through the linked account behind the send guard
- [x] 8.9 Read GitHub, GitLab, Linear, Plane and Jira items through linked accounts into Needs You, keep the settings-file and GitHub CLI paths working, and raise every linked account's sign-in alert in Needs You
- [x] 8.10 Read Slack, Missive and Outlook into Needs You and Comms and raise sign-in alerts through the linked account feed
- [x] 8.11 Make linked accounts work on an install with no settings files: a linked Plane key finds its user through the key, Workstreams reads linked Linear and Plane keys, a signed-out GitHub CLI asks for a new sign-in, and an account with more than 30 waiting items still closes cards whose items are gone
- [x] 8.12 Drop what a linked account read when it was disconnected or linked again during the read, give a refused linked tracker key one sign-in card, and name the site in Jira and GitLab card ids
- [x] 8.13 Preserve unanswered Slack mentions and keep fast T3 updates running during bounded account reads
- [x] 8.14 Keep nothing from an account swapped out mid-read: Workstreams caches and returns rows only for the account read now, a key check or GitHub CLI sign-in saves only if the account is unchanged, and a settings-file tracker read takes the same check as a linked one
- [x] 8.15 Read T3 while account reads are out so asks and alerts never wait for them, close an older version's Linear or Plane alert once the linked sign-in card stands for it, keep a card closed on one site after reading another, keep GitLab path case, and skip a malformed Linear issue
- [x] 8.16 Keep completed Slack reads, catch up on history and thread mentions, and settle edited or answered asks
- [x] 8.17 Keep a stored Linear row when its issue comes back malformed, and alert a T3 ask from any T3 read made while a full pass waits on account reads
- [x] 8.18 Retry rate-limited Slack histories fairly and find mentions in replies to public posts within the existing call budget
- [x] 8.19 Treat a Linear answer with an issue that has no usable id as incomplete: keep the stored rows it cannot account for, show Health as degraded while they are kept, and settle them on the next complete read
- [x] 8.20 Reserve a Slack reply call for overdue public threads and alternate fresh and older pages when Slack limits history reads

## 9. Joining the phases

- [x] 9.1 Merge the four phase branches in order and resolve their conflicts
- [x] 9.2 Read the product name, logo and sky from the brand module in every phase
- [x] 9.3 Replace the draft contracts with the ones each phase built, and test the server's answers against them
- [x] 9.4 Feed setup's connect and connectors screens from Connections and Connectors, apply setup's choices at commit, and test a failed apply
- [x] 9.5 Suggest connecting a service an open card mentions, mark setup's account picks in Connectors, and label a local demo connection
- [x] 9.6 Keep a fresh host quiet without `t3-history` or tracker settings, and test it
- [x] 9.7 Test that a linked account's token stays out of responses, live snapshots and logs
- [x] 9.8 Run `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm test:ui` and `openspec validate --all --strict`, and check that `web/src/components/liquid-glass/` is unchanged and that no private name, path or secret is in the diff

## 10. Release

- [x] 10.1 Merge to `main` and walk through the five screens on a host that has only T3
- [x] 10.2 Upgrade the existing host, and check that its settings, drafts, cards and alerts are intact

## 11. Tracker workstreams

- [x] 11.1 Read every page of Plane and Linear into `server/src/workstreams`, group issues by the projects each workspace names, and test both trackers
- [x] 11.2 Read open pull requests through `gh`, join them to issues by key, and test each review state and a key shared by two workspaces
- [x] 11.3 Keep each reading for two minutes and the last rows of a source that fails, and test both
- [x] 11.4 Replace the thread rows of the Workstreams tab with expandable tracker rows, search and filters, and test that no thread data or link appears
- [x] 11.5 Move the tracker types into the shared package with a schema, and point the launch advice and the empty states at what the tab shows now

## 12. Contexts

- [x] 12.1 Group workspaces by `context`, with `venture` as the older name, and test a workspace that names none
- [x] 12.2 Leave hidden contexts out of the snapshot, its counts and push alerts, and test that sync and automation still run for them
- [x] 12.3 Leave them out of paired machines' threads too, and keep alerts about the host in view
- [x] 12.4 Add the Contexts section to Settings and the screen for when every context is hidden
- [x] 12.5 Save the context picked for a workstream in `server/src/contexts`, and test a restart, the default, an unknown context and an unknown workstream
- [x] 12.6 Add the context menu to each workstream row, and test a refused save and a reading that began before the move
- [x] 12.7 Hide and show workstreams with the context they belong to, moved ones included, and test that tracker readings go on
- [x] 12.8 Run `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm test:ui` and `openspec validate --all --strict` with both features in, and check that `web/src/components/liquid-glass/` is unchanged and that no private name, path or secret is in the diff
