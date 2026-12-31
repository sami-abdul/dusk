## Context

The command works before any build exists. The server and command both need T3's data folder and the desktop app's choice of interface.

## Goals / Non-Goals

Reclaim the unused default build while keeping T3 usable. Dusk has no record of custom folders, so removal never looks for them.

## Decisions

Share the Node functions for finding and reading T3's settings between the server and the scripts. Read Dusk's settings before deleting them. Reuse the interface command's lock and checks on the files it made. Deleting the entire folder could also take files the person added.

## Risks / Trade-offs

A person can change T3's choice while answering the question or while Dusk backs up the inbox. Check again before removing the interface. T3 does not take Dusk's lock, so the two programs cannot make their decisions in a single transaction.

The server checks whether one desktop app shows the current build. Removal needs a different answer. It checks all the named and usual settings locations for any directory in the tree. An unreadable choice keeps the tree. A server address needs no local files. The Settings regression test lives in `server/src/__tests__/inside-t3-settings.test.ts`.
