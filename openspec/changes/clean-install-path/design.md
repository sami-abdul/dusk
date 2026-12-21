## Context

The archive has no enclosing directory. The normal start command runs in the foreground.

## Goals / Non-Goals

Support an ordinary account on macOS and Linux. Leave onboarding and pairing to their own changes.

## Decisions

Use a fresh directory and a per-user package install to avoid overwriting files or requiring administrator access. The built Node server exited on a hangup under `nohup`. Use Node's detached child process support and file output to separate the server from the terminal. Wait for the child to finish listening before reporting its process number. Keep the foreground command unchanged.

## Risks / Trade-offs

An agent can stop its own processes even after a terminal disconnect. Tell users to launch from Terminal. Limit the instructions to a single login and test on Linux. Record Mac verification separately.
