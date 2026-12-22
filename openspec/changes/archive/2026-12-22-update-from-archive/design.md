## Context

A tar archive has no record of files to remove. Dusk stores its database and connector keys in data/ inside the code folder. The standard settings files live outside it.

## Goals / Non-Goals

Keep the previous code and data together for recovery. Cover both the login service and a terminal session. Leave Git updates alone.

## Decisions

Stop Dusk before copying the whole data directory. Use a new code folder at the same path. Deleting files missing from the archive risks removing personal files.

## Risks / Trade-offs

Two copies take more space. Use a free backup name, keep both folders private and verify the inbox and settings before discarding the old copy. Going back restores only the earlier state.
