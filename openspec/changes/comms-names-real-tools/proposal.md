## Why

Without an account, Comms says "Connect Slack, Missive, Outlook or WhatsApp". On a Linux computer WhatsApp cannot be connected, and Outlook can only where a Microsoft app is set up. A person who follows the sentence opens the list of tools and does not find them there.

## What Changes

- The sentence names the tools that can be connected on the computer Dusk runs on, as setup and Settings list them. With no Mac and no Microsoft app it reads "Connect Slack or Missive, and their messages show up here."
- Comms takes from that same list whether an account is connected. An account whose last check failed still counts as connected, as it does in setup. A WhatsApp that still waits for macOS or for the chats does not.
- A connected Gmail no longer counts, because Dusk reads no messages from it.

## Capabilities

### New Capabilities

### Modified Capabilities
- `comms-screen`: the empty screen names only what can be connected.

## Impact

- `web/src/components/comms/states.tsx`.
