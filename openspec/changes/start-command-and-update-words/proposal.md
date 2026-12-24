## Why

Somebody who never saw Dusk before stopped it and updated it twice, and three lines were wrong or empty.

- They stopped Dusk with the command that also takes it out of the login. The open page then said "To start it, run this in a terminal: `systemctl --user restart command-inbox`", and that answered "Unit command-inbox.service not found".
- Both updates called the new version one "with changes of your own", about a copy nobody had touched. Nothing differed: their command was from before the archive left out the plans of this repository, and it took each file that is no longer in there for a change. The next update no longer said it. But the words still come for a file that was only saved again, and they never say which file they mean.
- The README promises that the update says what is new. It named two versions of the same day by a number each, and nothing else.

## What Changes

- The command on the page starts Dusk in every state: stopped, taken out of the login, or never put in, on Linux and on a Mac. It is the one that the README gives, `sh ~/dusk/scripts/keep-running.sh start`, or `sh ~/dusk/scripts/start.sh` for a Dusk that ran in a terminal. Only a service that somebody set up by hand keeps the command of its own service manager.
- About in Settings and the WhatsApp page show the update command in the same short form, `sh ~/dusk/scripts/update.sh`, which works in any folder.
- The install, the update and About speak of changes only when a file is not as it came with that version, and then they name the files. A file that was only saved again does not count.
- The update says in at most four lines what is new, in the words of the changes themselves, also for a copy that was unpacked from an archive. When there is more, or when GitHub does not answer, it gives the address of the whole list.

A copy from before the plans were left out of the archive still says "with changes of your own" once, because its own command compares the files.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: the command that starts Dusk works in every state.
- `update-command`: which files were changed, and what is new.

## Impact

- `server/src/restart.ts`, `server/src/build-info.ts`, `server/src/start-checks.ts`, `server/src/index.ts`.
- `scripts/lib/code.mjs`, `scripts/lib/update.mjs`, `scripts/lib/install.mjs`, `scripts/lib/make.mjs`, `scripts/build-stamp.mjs`.
- `packages/shared/src/about.ts`, `web/src/components/settings/AboutSection.tsx`, `web/src/components/whatsapp/WhatsAppConnectPanel.tsx`, `web/src/components/whatsapp/whatsapp-words.ts`, `web/src/components/access/SignInPage.tsx`, `web/src/hooks/useAbout.ts` (new, taken out of `AboutSection.tsx`).
- `.claude/rules/pull-requests.md`: the title of a pull request is what people read as news.
- The tests of these parts: `server/src/__tests__/about.test.ts`, `server/src/__tests__/handed-out-files.test.ts`, `server/src/__tests__/restart.test.ts`, `server/src/__tests__/update-command.test.ts`, `server/src/__tests__/fixtures/small-product.ts`, `web/src/components/access/__tests__/sign-in.test.tsx`, `web/src/components/settings/__tests__/about-section.test.tsx`, `web/src/components/whatsapp/__tests__/WhatsAppConnectPanel.test.tsx`, `web/src/components/whatsapp/__tests__/whatsapp-words.test.ts`.
- The checks with the real program: `scripts/ci/try-commands.mjs`, `scripts/e2e-smoke.mjs` and `scripts/mac-check/parts/keep-running.mjs`.
