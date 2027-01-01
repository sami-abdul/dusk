## Context

On early Node 24 releases, importing `tsx/esm` in a worker leaves the TypeScript loader inactive.

## Goals / Non-Goals

Exercise the same reader from source and in the build. Keep the installed worker and its arguments unchanged.

## Decisions

Register the loader explicitly in a source-only entry point. Use a temporary list in the existing startup check and verify the server's response.

## Risks / Trade-offs

A successful health check alone can hide a broken reader. Check for the sample's contents and allow time for the first read.
