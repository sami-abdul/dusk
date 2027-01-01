## Context

The command can print a relay URL even though T3 has a loopback origin. An old runtime file alone cannot identify the current listener.

## Goals / Non-Goals

Keep local calls on this computer. Keep command discovery for other hosts and older layouts.

## Decisions

Use the local environment descriptor and the ID from the configured folder. Never try the relay after a local failure. Notice a changed run before using a cached session. Leave the existing checks for the command, profile, sign-out and delivery in place.

## Risks / Trade-offs

Checking the listener costs a local request. It prevents sending a credential to an unrelated program that took the port.
