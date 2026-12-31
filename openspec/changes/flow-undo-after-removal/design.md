## Context

The list no longer supplies a question after it leaves. The snapshot can look identical before and after Undo.

## Goals / Non-Goals

Remove the withdrawn answer without changing delivery, the Undo window or alerts.

## Decisions

Use the waiting press while the server still knows which question it belongs to. Mark the card as gone in the transaction that takes back the press.

## Risks / Trade-offs

An earlier answer might appear on a different card. Match the question ID and time of the press so only its own answer changes.
