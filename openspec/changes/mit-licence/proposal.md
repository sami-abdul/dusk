## Why

Dusk is public and has no licence. Without one nobody may formally use its code, change it or pass it on. From now on it comes under the MIT License.

## What Changes

- `LICENSE` holds the text of the MIT License. The packages name it in the field that their tools read.
- The README says so in two sentences at its end.
- `NOTICES.md` still names every piece of work by others, which keeps its own licence. Its first lines now say what covers the rest. Settings shows the same words under About.
- Two small pieces by others get their entry there: the source of random numbers in a script that measures, and the walk over the squares in the test of the QR code.
- The guide to another product name says that the copyright line stays in every copy by somebody else.
- The file that people install from carries `LICENSE` next to `NOTICES.md`, and so does the copy of a build that an update keeps to go back to.

## Capabilities

### Modified Capabilities
- `notices`: the licence of Dusk itself, next to those of the work by others in it.

## Impact

- `LICENSE`, `README.md`, `NOTICES.md`, `docs/development.md`, every `package.json` of this project, `voice/pyproject.toml`, `scripts/lib/code.mjs`, `scripts/lib/versions.mjs`, and the tests `server/src/__tests__/notices.test.ts` and `server/src/__tests__/update-command.test.ts`. In `scripts/lib/large-inbox.mjs` only a comment changes.
- The lock files stay as they are.
