## Context

All pages on one link share a Conversation. Its reader also serves whole messages and the plan.

## Decisions

Use the connection and the thread's news before each read. A write elsewhere can make local file checks unreliable. Follow an active thread before trusting its news. Count a new dispatch receipt as news even if the stream misses it.

Keep separate clocks for the projection and the walk back. A 30 second check of the newest messages alone must not discard earlier parts. The page may stop polling when a run ends, so read its final update promptly.

Remember finished assistant messages for link restoration only. A completed search without a match leaves a complete page. A timeout or command failure leaves a partial page and tells the page to try again once the wait ends. Keep the checks on where a link can appear and on which links may show.

The command can restore sign-in query fields. The paired link can restore paths. Check eligibility before reusing either result and match the message ID, run, timestamps and exact masked text. Keep only the text safe to show. A failed command can retry after the same minimum interval even without the paired link.

Cap the wait for a new projection at 30 seconds. A new dispatch receipt skips it. A failed walk through earlier parts can restart on new thread or connection news or an explicit Retry. Only Retry sends the optional retry flag. Forget restored link text ten minutes after its last use.
