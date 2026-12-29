## Why
In the chat with the maintenance agent nothing scrolls. The list is always as tall as its window, so a long answer sticks out at the top, where no browser scrolls to. And the task for an agent in T3 is pressed into one line and cut at 1,000 letters. The person says yes to half a task, and the agent gets the same half.

## What Changes
- The list grows with what is said, so its first and its last line can be reached. The view keeps the end in sight while the person is there, and stays where it is when they read further up.
- The task for an agent keeps its lines and its letters, and nothing cuts it. It stands in a quiet box of its own under the sentence that asks, as plain words. What stands there is what the agent gets.
- An answer carries the task in a field of its own, so that nothing the plan writes before it can hide it. A yes counts only from a page that had this task on it. A page from before the update is told to reload.
- The plan is asked for a short task, and gets the one it had proposed along with the talk so far, so that "yes, but only the first two" works.
- A state in the middle of a page, such as "Pick a plan first", can be scrolled to its first line in a low window.

## Capabilities
### Modified Capabilities
- `maintenance-chat`: the talk can be read from its first to its last line, and the task for an agent stands there whole.

## Impact
The conversation and the answer in the web app, the question to the plan and what the server keeps of its answer. `MaintenanceAnswer` has one more field, and so has `MaintenanceSay`. There is no new screen and no new setting. A question that waits for its yes since before the update goes on as it stands there.
