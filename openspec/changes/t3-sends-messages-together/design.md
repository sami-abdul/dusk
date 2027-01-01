## Context

The two clients share a transport. The contract check also runs alone against another build.

## Goals and limits

Keep the same request format, socket limits and rules for each message.

## Decisions

Unwrap only the outer list. Validate each entry when it arrives so a bad entry cannot erase an earlier answer. The contract check reads the list itself because the rig copies that file alone.

## Risks

A defect can close a connection during a list. Stop reading that socket as soon as the client drops it.
